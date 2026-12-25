/**
 * iA Financial Group portal client.
 *
 * The portal has no JSON API: it is a server-rendered site that authenticates
 * with HttpOnly cookies, so every call is a plain `GET` with no custom headers.
 * Discovery and balance parse small HTML pages; transactions come from the
 * portal's xlsx export.
 *
 * @module integrations/ia/source/api
 */

import type { HttpClient, HttpResponse } from '../../../core/httpClient';
import { debugLog, getTodayLocal } from '../../../core/utils';
import { readOnce } from '../../../core/readCache';
import type { InvalidSourceTransaction } from '../../types';
import { parseBalancePage } from './balanceParser';
import { parseContractsFromLinks, parseContractsFromOverlay, parsePid } from './contracts';
import { ALL_SUB_KEY, normalizeContractLabel, subLabelFor } from './subAccounts';
import { parseTransactionRows } from './transactionRows';
import type {
  IaAccount, IaAccountRef, IaContract, IaSubBalance, IaTransactionRow,
} from './types';
import { readXlsxRows } from './xlsx';

const PORTAL_ORIGIN = 'https://iac.secureweb.inalco.com';
const PORTAL_ROOT = `${PORTAL_ORIGIN}/RCMWPV18`;
const SESSION_MESSAGE = 'Not signed in to the iA Group Savings and Retirement portal. '
  + 'Open the portal from My Client Space, then try again.';

export interface IaApiClient {
  /** Cheap session check (one request); throws when signed out. */
  checkConnection(): Promise<void>;
  getAccountsSummary(): Promise<IaAccount[]>;
  getBalance(accountId: string): Promise<{ currentBalance: number; currency: string; raw: IaSubBalance | { total: number } }>;
  getTransactions(accountId: string, fromDate: string): Promise<{ rows: IaTransactionRow[]; invalid: InvalidSourceTransaction[] }>;
  getEarliestAvailableDate(accountId: string): Promise<string | null>;
}

/**
 * Split an account id into contract number, type code and contribution-type key.
 *
 * @param accountId - `{no}-{type}-{subKey}`
 * @returns The parts
 * @throws When the id does not have that shape
 */
export function parseAccountId(accountId: string): IaAccountRef {
  const match = String(accountId || '').match(/^(\d+)-([A-Za-z]+)-(.+)$/);
  if (!match) throw new Error(`Invalid iA account id: "${accountId}".`);
  return { no: match[1], type: match[2], subKey: match[3] };
}

/** True for `YYYY-MM-DD`. */
function isIsoDate(value: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(value);
}

/** Map an HTTP failure to a user-friendly error. */
function assertOk(response: HttpResponse, what: string): void {
  const { status } = response;
  if (status === 401 || status === 403) throw new Error(SESSION_MESSAGE);
  if (status === 404) throw new Error(`iA portal page not found (${what}).`);
  if (status >= 500) throw new Error('The iA portal is having problems. Please try again later.');
  if (status < 200 || status >= 300) throw new Error(`iA portal error: HTTP ${status} (${what}).`);
}

/**
 * Create the iA portal client.
 *
 * @param httpClient - HTTP adapter (cookies are forwarded by the browser / Tampermonkey)
 * @returns API client
 */
export function createApi(httpClient: HttpClient): IaApiClient {
  async function get(url: string, what: string, binary = false): Promise<HttpResponse> {
    const response = await httpClient.request({
      method: 'GET',
      url,
      headers: { Accept: binary ? '*/*' : 'text/html,application/xhtml+xml' },
      ...(binary ? { responseType: 'arraybuffer' } : {}),
    });
    assertOk(response, what);
    return response;
  }

  /** Resolve `{pid}` through the entry redirect; also returns the entry HTML. */
  async function openPortal(): Promise<{ pid: string; html: string }> {
    const response = await get(`${PORTAL_ROOT}/participant/acces`, 'entry');
    const pid = parsePid(response.responseText);
    if (!pid) throw new Error(SESSION_MESSAGE);
    return { pid, html: response.responseText };
  }

  async function loadContracts(pid: string, entryHtml: string): Promise<IaContract[]> {
    let contracts: IaContract[] = [];
    try {
      const overlay = await get(`${PORTAL_ROOT}/Participant/${pid}/0/TableauBord/OverlayRecuImpot`, 'contracts');
      contracts = parseContractsFromOverlay(overlay.responseText);
    } catch (error) {
      debugLog('[iA] Contract overlay unavailable, falling back to sidebar links:', (error as Error).message);
    }
    return contracts.length > 0 ? contracts : parseContractsFromLinks(entryHtml);
  }

  async function loadBalancePage(pid: string, no: string, type: string) {
    const response = await get(`${PORTAL_ROOT}/Participant/${pid}/${no}/${type}/10110/Solde`, 'balance');
    return parseBalancePage(response.responseText);
  }

  function accountsForContract(contract: IaContract, subBalances: IaSubBalance[]): IaAccount[] {
    const contractLabel = normalizeContractLabel(contract.label);
    const splits = subBalances.length > 0
      ? subBalances.map((sub) => ({ subKey: sub.subKey, subLabel: subLabelFor(sub.subKey, sub.subLabel) }))
      : [{ subKey: ALL_SUB_KEY, subLabel: '' }];

    return splits.map(({ subKey, subLabel }) => ({
      accountId: `${contract.no}-${contract.type}-${subKey}`,
      displayName: subLabel ? `iA Group ${contractLabel} – ${subLabel}` : `iA Group ${contractLabel}`,
      no: contract.no,
      type: contract.type,
      contractLabel,
      subKey,
      subLabel,
    }));
  }

  return {
    async checkConnection() {
      await openPortal();
    },

    async getAccountsSummary() {
      const { pid, html } = await openPortal();
      const contracts = await loadContracts(pid, html);
      if (contracts.length === 0) throw new Error('No retirement contracts were found in the iA portal.');

      // One request per contract, in parallel (plain GETs); results keep the contract order.
      const results = await Promise.allSettled(
        contracts.map(async (contract) => accountsForContract(
          contract,
          (await loadBalancePage(pid, contract.no, contract.type)).subBalances,
        )),
      );
      const accounts: IaAccount[] = [];
      const failures: Error[] = [];
      results.forEach((result, index) => {
        if (result.status === 'fulfilled') {
          accounts.push(...result.value);
          return;
        }
        debugLog(`[iA] Could not read the balance page for a ${contracts[index].type} contract:`, (result.reason as Error).message);
        failures.push(result.reason as Error);
      });
      if (accounts.length === 0 && failures.length > 0) throw failures[0];
      return accounts;
    },

    async getBalance(accountId) {
      const { no, type, subKey } = parseAccountId(accountId);
      const { pid } = await readOnce('ia-portal', openPortal);
      // One page and one export cover every contribution type of the contract
      const page = await readOnce(`ia-balance:${no}:${type}`, () => loadBalancePage(pid, no, type));

      if (subKey === ALL_SUB_KEY) {
        return { currentBalance: page.total, currency: 'CAD', raw: { total: page.total } };
      }
      const sub = page.subBalances.find((entry) => entry.subKey === subKey);
      if (!sub) throw new Error('This contribution type was not found on the iA balance page.');
      return { currentBalance: sub.balance, currency: 'CAD', raw: sub };
    },

    async getTransactions(accountId, fromDate) {
      if (!isIsoDate(fromDate)) throw new Error(`Invalid start date "${fromDate}" for iA transactions.`);
      const { no, type, subKey } = parseAccountId(accountId);
      const toDate = getTodayLocal();
      if (fromDate > toDate) return { rows: [], invalid: [] };

      const { pid } = await readOnce('ia-portal', openPortal);
      const url = `${PORTAL_ROOT}/Participant/${pid}/${no}/${type}/0/Transaction/TelechargerExcel`
        + `?dateDebut=${fromDate}&dateFin=${toDate}`;
      const response = await readOnce(url, () => get(url, 'transactions export', true));

      const body = response.response as ArrayBuffer | Uint8Array | null;
      const bytes = body instanceof Uint8Array ? body : body ? new Uint8Array(body) : new Uint8Array(0);
      if (bytes.length < 4 || bytes[0] !== 0x50 || bytes[1] !== 0x4b) {
        // A zip starts with "PK"; anything else is the login page or an error page.
        throw new Error(SESSION_MESSAGE);
      }

      const parsed = parseTransactionRows(await readXlsxRows(bytes));
      const rows = subKey === ALL_SUB_KEY ? parsed.rows : parsed.rows.filter((row) => row.subKey === subKey);
      debugLog(`[iA] Export returned ${parsed.rows.length} row(s), ${rows.length} for this contribution type`);
      return { rows, invalid: parsed.invalid };
    },

    async getEarliestAvailableDate(accountId) {
      const { no, type } = parseAccountId(accountId);
      const { pid } = await readOnce('ia-portal', openPortal);
      const response = await get(`${PORTAL_ROOT}/Participant/${pid}/${no}/${type}/10162/Transaction`, 'transactions page');
      const doc = new DOMParser().parseFromString(response.responseText, 'text/html');
      const years = Array.from(doc.querySelectorAll('select[id^="anneeDebut"] option'))
        .map((option) => Number((option as HTMLOptionElement).value))
        .filter((year) => Number.isInteger(year) && year > 1900);
      return years.length > 0 ? `${Math.min(...years)}-01-01` : null;
    },
  };
}

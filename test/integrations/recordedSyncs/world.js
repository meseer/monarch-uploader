/**
 * One bank, Monarch and Fistful, all made up, around the real sync.
 *
 * Monarch keeps what is uploaded, so a later sync finds the pending rows of an
 * earlier one there. The log has what each of the three was asked or told.
 */
import { createHash } from 'node:crypto';
import monarchApi, { callMonarchGraphQL } from '../../../src/api/monarch';
import { registerIntegration } from '../../../src/core/integrationRegistry';
import { storeUploadKeys } from '../../../src/services/fistfulUploads/uploadKeys';
import { createFakeFistful } from '../../helpers/fakeFistful';
import { openSent, UPLOAD_KEYS } from '../../helpers/uploadKeys';

const FISTFUL_HOST = 'fistful.app';
const MONARCH_ID = 'm-1';

/** Rows of a CSV as objects without empty cells. Cells may be quoted and hold line breaks. */
export function readCsv(csv) {
  const lines = [[]];
  for (const [cell, quoted, plain, end] of csv.trimEnd().matchAll(/(?:"((?:[^"]|"")*)"|([^,"\n]*))(,|\n|$)/g)) {
    if (cell === '') continue;
    lines.at(-1).push(quoted === undefined ? plain : quoted.replaceAll('""', '"'));
    if (end === '\n') lines.push([]);
  }
  const [header, ...rows] = lines;
  return rows.map((cells) =>
    Object.fromEntries(header.map((name, index) => [name, cells[index]]).filter(([, value]) => value)),
  );
}

/** Monarch keeps the rows it gets, and answers what a sync asks about them */
function fakeMonarch(log) {
  const rows = [];
  const holdings = [];
  const tags = (names = '') => names.split(',').filter(Boolean);
  const told = (method, answer) =>
    monarchApi[method].mockImplementation(async (...args) => {
      log.push([method, ...args]);
      return answer(...args);
    });
  const asked = (method, answer) => monarchApi[method].mockImplementation(async (...args) => answer(...args));

  monarchApi.uploadTransactions.mockImplementation(async (id, csv, { filename }) => {
    const uploaded = readCsv(csv);
    log.push(['uploadTransactions', id, filename, ...uploaded]);
    uploaded.forEach((row) =>
      rows.push({
        id: `row-${rows.length + 1}`,
        date: row.Date,
        amount: Number(row.Amount),
        notes: row.Notes ?? '',
        merchant: { name: row.Merchant },
        tags: tags(row.Tags).map((name) => ({ id: `tag-${name}`, name })),
        ownedByUser: { id: 'user-1' },
      }),
    );
    return true;
  });
  monarchApi.uploadBalance.mockImplementation(async (id, csv) => {
    log.push(['uploadBalance', id, ...readCsv(csv)]);
    return true;
  });
  told('setCreditLimit', (id, limit) => ({ id, limit }));
  told('updateTransaction', (id, change) => {
    Object.assign(rows.find((row) => row.id === id) ?? {}, change);
    return {};
  });
  told('setTransactionTags', (id, ids) => {
    const row = rows.find((one) => one.id === id);
    if (row) row.tags = row.tags.filter((tag) => ids.includes(tag.id));
    return true;
  });
  told('deleteTransaction', (id) => {
    const index = rows.findIndex((row) => row.id === id);
    if (index === -1) throw new Error(`Monarch has no transaction ${id}`);
    rows.splice(index, 1);
    return true;
  });
  told('createManualHolding', (_account, security, quantity) => {
    const id = `holding-${holdings.length + 1}`;
    holdings.push({ id, security, quantity });
    return { id };
  });
  told('updateHolding', () => ({}));
  told('deleteHolding', () => true);
  told('setAccountLogo', () => true);
  asked('getCreditLimit', () => 1);
  asked('getTagByName', (name) => ({ id: `tag-${name}`, name }));
  asked('getTransactionsList', () => {
    const results = rows.filter((row) => row.tags.some(({ name }) => name === 'Pending'));
    return { results: structuredClone(results), totalCount: results.length };
  });
  asked('getCategoriesAndGroups', () => ({ categories: [{ id: 'c1', name: 'Shopping' }], categoryGroups: [] }));
  asked('searchSecurities', (term) => [{ id: `ms-${term}`, ticker: term, name: term }]);
  asked('listAccounts', () => []);
  // What the user made of the transactions there is none of this test's business
  callMonarchGraphQL.mockImplementation(async () => ({ accounts: [] }));
  asked('getFilteredAccounts', () => [
    { id: MONARCH_ID, displayName: 'In Monarch', isManual: true, manualInvestmentsTrackingMethod: 'holdings' },
  ]);
  asked('getHoldings', () => ({
    aggregateHoldings: {
      edges: holdings.map(({ id, security }) => ({
        node: { security: { id: security }, holdings: [{ id, ticker: security, isManual: true }] },
      })),
    },
  }));
}

/** What the user's own devices would read from what was sent */
function openSync(sent) {
  const [{ envelope, account }] = sent;
  const open = (lock, place, isZipped) => openSent(envelope, lock, place, isZipped);
  const digest = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 12);
  const finish = sent.at(-1);
  return {
    account: open(account.lock, `account|${account.tag}`),
    rows: sent.flatMap(({ transactions = [] }) =>
      transactions.map(({ tag, lock, raw }) => ({
        ...open(lock, `transaction|${account.tag}|${tag}`),
        ...(raw ? { raw: digest(open(raw, `raw|${account.tag}|${tag}`, true)) } : {}),
      })),
    ),
    snapshots: sent.flatMap(({ snapshots = [] }) =>
      snapshots.map(({ tag, lock }) => open(lock, `snapshot|${account.tag}|${tag}`)),
    ),
    finish: { from: finish.from, complete: finish.complete, rows: finish.rows, open: finish.openTags.length },
  };
}

/** Set up storage, the bank, Monarch and Fistful. The account is mapped, and was never synced. */
export function setUpWorld(bank, module, { sendsToFistful = true } = {}) {
  const stored = {};
  const log = { bank: [], monarch: [] };
  const fistful = createFakeFistful();
  let day = null;
  let isSyncing = false;

  fistful.use(stored);
  const toFistful = global.GM_xmlhttpRequest;
  /** @returns what the bank answers: a body, or `{ status, text, response }` as it is */
  const ask = (request) => {
    const url = new URL(request.url);
    const asked = {
      method: request.method ?? 'GET',
      path: url.pathname,
      query: Object.fromEntries(url.searchParams),
      body: request.data ?? request.body,
    };
    const answer = bank.answer(asked, day);
    if (answer === undefined) throw new Error(`${bank.id} was asked for ${asked.method} ${request.url}`);
    log.bank.push({ ...bank.describe(asked), isSyncing });
    return answer?.as ?? { status: 200, text: JSON.stringify(answer), response: null };
  };
  global.GM_xmlhttpRequest = (request) => {
    if (new URL(request.url).hostname === FISTFUL_HOST) {
      toFistful(request);
      return;
    }
    const { status, text } = ask(request);
    request.onload({ status, responseText: text, responseHeaders: '' });
  };
  global.fetch = vi.fn(async (url, options = {}) => {
    const { status, text } = ask({ url, ...options });
    return {
      ok: status === 200,
      status,
      statusText: '',
      url,
      headers: new Headers({ 'content-type': 'application/json' }),
      text: async () => text,
    };
  });
  const httpClient = {
    request: async (request) => {
      const { status, text = '', response = null } = ask(request);
      return { status, responseText: text, responseHeaders: '', response };
    },
  };

  const { manifest } = module;
  fakeMonarch(log.monarch);
  bank.setUp?.();
  const api = bank.createApi?.(httpClient) ?? module.createApi(httpClient, null);
  registerIntegration({ ...module, api, auth: {} });
  stored[manifest.storageKeys.accountsList] = JSON.stringify([
    {
      [manifest.accountKeyName]: { id: bank.accountId, nickname: 'My account' },
      monarchAccount: {
        id: MONARCH_ID,
        displayName: 'In Monarch',
        isManual: true,
        manualInvestmentsTrackingMethod: 'holdings',
      },
      syncEnabled: true,
      ...bank.settings,
    },
  ]);
  if (sendsToFistful) storeUploadKeys(UPLOAD_KEYS);

  return {
    api,
    /** From here on it is this day, and Fistful asks for everything from this month */
    startDay(next) {
      day = next;
      isSyncing = false;
      vi.setSystemTime(new Date(next.now));
      fistful.state.fetchFrom = next.fetchFrom;
    },
    /** The user has answered what the sync had to ask first */
    startSync() {
      isSyncing = true;
    },
    /** What happened since the last call */
    take() {
      const taken = { bank: log.bank.splice(0), monarch: log.monarch.splice(0), sent: fistful.sent.splice(0) };
      return { ...taken, fistful: taken.sent.length > 0 ? openSync(taken.sent) : null };
    },
    stored: () => JSON.parse(stored[manifest.storageKeys.accountsList])[0],
  };
}

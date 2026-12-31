/**
 * What only Webull's monthly PDF statements say
 *
 * @module integrations/webull/source/statements
 */

import { debugLog } from '../../../core/utils';
import type { InvalidSourceTransaction } from '../../types';
import type { WebullApiClient } from './api';
import { extractPdfPages } from './pdfExtractor';
import { consolidateMonthlyCheckpoints, parseStatementPages } from './statementParser';
import type { BalanceBaseline, WebullParsedStatement } from './types';
import { buildStatementActivityRows, type WebullSettledRow } from './activityRows';

export interface StatementSyncData {
  rows: WebullSettledRow[];
  invalid: InvalidSourceTransaction[];
  checkpoints: BalanceBaseline[];
  /** Whether every statement of the time could be read */
  isWhole: boolean;
}

/** One statement: what it says, or why it could not be read */
interface LoadedStatement {
  /** `YYYY-MM`, or null when Webull does not say */
  month: string | null;
  parsed?: WebullParsedStatement;
  issue?: InvalidSourceTransaction;
}

export interface LoadedStatements {
  statements: LoadedStatement[];
  /** Why there is no list of them */
  issue?: InvalidSourceTransaction;
}

const isSince = (month: string | null, fromDate: string): boolean => !month || month >= fromDate.slice(0, 7);

async function loadStatement(
  client: WebullApiClient,
  accountId: string,
  { id, month, label }: { id: string; month: string | null; label: string },
): Promise<LoadedStatement> {
  const fail = (reason: string): LoadedStatement => ({
    month,
    issue: {
      date: month ? `${month}-01` : undefined,
      description: `Webull PDF statement ${label}`,
      reasons: [reason],
    },
  });
  try {
    const pages = await extractPdfPages(await client.downloadStatementPdf(accountId, id));
    const parsed = parseStatementPages(pages, accountId);
    if (parsed) return { month, parsed };
    debugLog(`[Webull] Unrecognized PDF statement format for ${label} (${pages.length} text stream(s))`);
    return fail('Unrecognized Webull PDF statement format (the statement layout may have changed).');
  } catch (error) {
    const message = (error as Error).message || 'Unknown error';
    debugLog(`[Webull] Failed to parse statement ${label}:`, message);
    return fail(`Could not parse Webull PDF statement (${message}).`);
  }
}

/**
 * Download and parse monthly PDF statements intersecting `[fromDate, today]`
 * to recover non-trade cash activities and real month-end CAD balance checkpoints.
 * Failures are logged and never abort the sync.
 */
export async function loadStatements(
  client: WebullApiClient,
  accountId: string,
  fromDate: string,
  onProgress: (message: string) => void,
): Promise<LoadedStatements> {
  try {
    onProgress('Checking Webull monthly statements...');
    const listed = (await client.listStatements(accountId))
      .map(({ id, date, showName }) => ({
        id: id && String(id),
        month: date && /^\d{4}-\d{2}$/.test(date) ? date : null,
        label: showName || date || String(id),
      }))
      .filter(({ id, month }) => id && isSince(month, fromDate));
    const statements: LoadedStatement[] = [];
    for (const [index, { id, month, label }] of listed.entries()) {
      onProgress(`Parsing Webull statement ${index + 1} of ${listed.length} (${label})...`);
      statements.push(await loadStatement(client, accountId, { id: id as string, month, label }));
    }
    return { statements };
  } catch (error) {
    const message = (error as Error).message || 'Unknown error';
    debugLog('[Webull] Monthly statements unavailable:', message);
    return {
      statements: [],
      issue: {
        description: 'Webull monthly PDF statements',
        reasons: [`Could not fetch Webull monthly statements (${message}).`],
      },
    };
  }
}

/** What the statements from this day on say */
export async function readStatements(loaded: LoadedStatements, fromDate: string): Promise<StatementSyncData> {
  const statements = loaded.statements.filter(({ month }) => isSince(month, fromDate));
  const parsed = statements.flatMap((statement) => statement.parsed ?? []);
  const issues = [...statements, loaded].flatMap(({ issue }) => issue ?? []);
  const { rows, invalid } = await buildStatementActivityRows(
    parsed.flatMap(({ activities }) => activities),
    fromDate,
  );
  return {
    rows,
    invalid: [...invalid, ...issues],
    checkpoints: consolidateMonthlyCheckpoints(parsed),
    isWhole: issues.length === 0,
  };
}

/**
 * Drop statement transfer rows that duplicate a native `/funding/transfer/list`
 * transfer on the same date, currency, and amount.
 */
export function deduplicateStatementTransfers(
  fundingRows: WebullSettledRow[],
  statementRows: WebullSettledRow[],
): WebullSettledRow[] {
  if (fundingRows.length === 0) return statementRows;
  const fundingKeys = new Set(fundingRows.map((r) => `${r.date}|${r.currency}|${r.amount.toFixed(2)}`));
  return statementRows.filter((row) => {
    if (row.kind !== 'transfer') return true;
    const key = `${row.date}|${row.currency}|${row.amount.toFixed(2)}`;
    return !fundingKeys.has(key);
  });
}

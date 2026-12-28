/**
 * What only Webull's monthly PDF statements say
 *
 * @module integrations/webull/sinks/monarch/statements
 */

import { debugLog } from '../../../../core/utils';
import type { InvalidSourceTransaction } from '../../../types';
import type { WebullApiClient } from '../../source/api';
import { extractPdfPages } from '../../source/pdfExtractor';
import { consolidateMonthlyCheckpoints, parseStatementPages } from '../../source/statementParser';
import type { WebullParsedStatement } from '../../source/types';
import type { BalanceBaseline } from './balanceHistory';
import { buildStatementActivityRows, type WebullSettledRow } from './transactions';

interface StatementSyncData {
  rows: WebullSettledRow[];
  invalid: InvalidSourceTransaction[];
  checkpoints: BalanceBaseline[];
  /** Whether every statement of the time could be read */
  isWhole: boolean;
}

/**
 * Download and parse monthly PDF statements intersecting `[fromDate, today]`
 * to recover non-trade cash activities and real month-end CAD balance checkpoints.
 * Failures are logged and never abort the sync.
 */
export async function safeFetchStatementData(
  client: WebullApiClient,
  accountId: string,
  fromDate: string,
  onProgress: (message: string) => void,
): Promise<StatementSyncData> {
  if (typeof client.listStatements !== 'function' || typeof client.downloadStatementPdf !== 'function') {
    return { rows: [], invalid: [], checkpoints: [], isWhole: true };
  }
  try {
    onProgress('Checking Webull monthly statements...');
    const allStatements = await client.listStatements(accountId);
    const fromMonth = fromDate.slice(0, 7);
    const relevant = allStatements.filter(
      (st) => st.id && (!st.date || !/^\d{4}-\d{2}$/.test(st.date) || st.date >= fromMonth),
    );
    if (relevant.length === 0) {
      return { rows: [], invalid: [], checkpoints: [], isWhole: true };
    }

    const parsed: WebullParsedStatement[] = [];
    const statementIssues: InvalidSourceTransaction[] = [];

    for (let i = 0; i < relevant.length; i += 1) {
      const st = relevant[i];
      const label = st.showName || st.date || String(st.id);
      onProgress(`Parsing Webull statement ${i + 1} of ${relevant.length} (${label})...`);
      try {
        const pdfBuffer = await client.downloadStatementPdf(accountId, String(st.id));
        const pages = await extractPdfPages(pdfBuffer);
        const result = parseStatementPages(pages, accountId);
        if (result) {
          parsed.push(result);
        } else {
          debugLog(`[Webull] Unrecognized PDF statement format for ${label} (${pages.length} text stream(s))`);
          statementIssues.push({
            date: st.date && /^\d{4}-\d{2}$/.test(st.date) ? `${st.date}-01` : undefined,
            description: `Webull PDF statement ${label}`,
            reasons: ['Unrecognized Webull PDF statement format (the statement layout may have changed).'],
          });
        }
      } catch (error) {
        const message = (error as Error).message || 'Unknown error';
        debugLog(`[Webull] Failed to parse statement ${label}:`, message);
        statementIssues.push({
          date: st.date && /^\d{4}-\d{2}$/.test(st.date) ? `${st.date}-01` : undefined,
          description: `Webull PDF statement ${label}`,
          reasons: [`Could not parse Webull PDF statement (${message}).`],
        });
      }
    }

    const allActivities = parsed.flatMap((s) => s.activities);
    const { rows, invalid } = await buildStatementActivityRows(allActivities, fromDate);
    const checkpoints = consolidateMonthlyCheckpoints(parsed);
    return {
      rows,
      invalid: [...invalid, ...statementIssues],
      checkpoints,
      isWhole: statementIssues.length === 0,
    };
  } catch (error) {
    const message = (error as Error).message || 'Unknown error';
    debugLog('[Webull] Monthly statements unavailable:', message);
    return {
      rows: [],
      invalid: [
        {
          description: 'Webull monthly PDF statements',
          reasons: [`Could not fetch Webull monthly statements (${message}).`],
        },
      ],
      checkpoints: [],
      isWhole: false,
    };
  }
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

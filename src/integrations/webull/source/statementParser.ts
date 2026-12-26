/**
 * Parser for Webull Canada monthly PDF statements (both Legacy CIIS format and
 * Redesigned unified Portfolio Statement format).
 *
 * Extracts:
 * - Statement period end date (`YYYY-MM-DD`)
 * - Month-end closing account value in CAD (direct or via printed month-end FX rate)
 * - Activity rows in their native currency (`CAD` or `USD`)
 *
 * @module integrations/webull/source/statementParser
 */

import type { PdfRow, PdfTextItem } from './pdfExtractor';
import type { WebullParsedStatement, WebullStatementActivity } from './types';

const MONTHS: Record<string, number> = {
  jan: 1,
  january: 1,
  feb: 2,
  february: 2,
  mar: 3,
  march: 3,
  apr: 4,
  april: 4,
  may: 5,
  jun: 6,
  june: 6,
  jul: 7,
  july: 7,
  aug: 8,
  august: 8,
  sep: 9,
  sept: 9,
  september: 9,
  oct: 10,
  october: 10,
  nov: 11,
  november: 11,
  dec: 12,
  december: 12,
};

const round2 = (value: number): number => Math.round(value * 100) / 100;

/** Strip all non-digit characters for fuzzy account number comparison. */
function digitsOnly(text: string): string {
  return text.replace(/\D/g, '');
}

/** Concatenate all items on a row whose X coordinate falls in `[xMin, xMax)`. */
function readColumn(items: PdfTextItem[], xMin: number, xMax = Infinity): string {
  let out = '';
  for (const item of items) {
    if (item.x >= xMin && item.x < xMax) {
      out += item.text;
    }
  }
  return out.replace(/\s+/g, ' ').trim();
}

/** Concatenate all items on a row into a single normalized line. */
function rowText(row: PdfRow): string {
  return row.items
    .map((item) => item.text)
    .join('')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Parse a currency/quantity number from statement text, treating parenthesized
 * values like `(0.70)` as negative.
 *
 * @param raw - Raw cell text
 * @returns Parsed number, or null when not numeric
 */
export function parseStatementNumber(raw: string): number | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const negParens = /^\(([^)]+)\)$/.exec(trimmed);
  const inner = (negParens ? negParens[1] : trimmed).replace(/[$,\s]/g, '');
  if (!/^[+-]?\d+(?:\.\d+)?$/.test(inner)) return null;
  const parsed = Number(inner);
  if (!Number.isFinite(parsed)) return null;
  return negParens ? -Math.abs(parsed) : parsed;
}

/**
 * Parse a long English date like `November 30, 2026` into `YYYY-MM-DD`.
 *
 * @param text - Text containing a Month DD, YYYY date
 * @returns ISO `YYYY-MM-DD` date, or null
 */
export function parseLongDate(text: string): string | null {
  const match = /\b([A-Za-z]+)\s+(\d{1,2}),\s*(\d{4})\b/.exec(text);
  if (!match) return null;
  const month = MONTHS[match[1].toLowerCase()];
  if (!month) return null;
  const day = Number(match[2]);
  const year = Number(match[3]);
  if (day < 1 || day > 31 || year < 2000) return null;
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

/**
 * Resolve a statement activity date (`MM-DD` in legacy format or `DD Mon` in
 * redesigned format) against the statement's `periodEndDate`.
 *
 * @param token - Short date cell text
 * @param periodEndDate - Statement period end `YYYY-MM-DD`
 * @returns ISO `YYYY-MM-DD` date, or null when unparseable
 */
export function resolveShortDate(token: string, periodEndDate: string): string | null {
  const endYear = Number(periodEndDate.slice(0, 4));
  const endMonth = Number(periodEndDate.slice(5, 7));
  if (!Number.isFinite(endYear) || !Number.isFinite(endMonth)) return null;

  let month: number | null = null;
  let day: number | null = null;

  const numeric = /^(\d{2})-(\d{2})$/.exec(token.trim());
  if (numeric) {
    month = Number(numeric[1]);
    day = Number(numeric[2]);
  } else {
    const named = /^(\d{1,2})\s+([A-Za-z]{3,9})$/.exec(token.trim());
    if (named) {
      day = Number(named[1]);
      month = MONTHS[named[2].toLowerCase()] ?? null;
    }
  }

  if (!month || !day || month < 1 || month > 12 || day < 1 || day > 31) return null;
  const year = month > endMonth + 1 ? endYear - 1 : endYear;
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

/** Extract `1 USD = X CAD` from a legacy footer or redesigned summary line. */
function extractFxRateUsdToCad(text: string): number | null {
  const usdToCad =
    /(?:Current (?:month end exchange rate|period):[^;]*?)?\$?1\.00\s*USD\s*=\s*\$?([\d.]+)\s*CAD/i.exec(text) ||
    /USD\s+1\.00\s*=\s*CAD\s+([\d.]+)/i.exec(text);
  if (usdToCad) {
    const rate = Number(usdToCad[1]);
    if (Number.isFinite(rate) && rate > 0) return rate;
  }
  const cadToUsd =
    /(?:Current (?:month end exchange rate|period):[^;]*?)?\$?1\.00\s*CAD\s*=\s*\$?([\d.]+)\s*USD/i.exec(text) ||
    /CAD\s+1\.00\s*=\s*USD\s+([\d.]+)/i.exec(text);
  if (cadToUsd) {
    const inv = Number(cadToUsd[1]);
    if (Number.isFinite(inv) && inv > 0) return 1 / inv;
  }
  return null;
}

/** Parse one activity row (or continuation line) inside Format A's `DETAILS OF ACCOUNT ACTIVITY`. */
function parseLegacyActivityRow(
  row: PdfRow,
  line: string,
  periodEndDate: string,
  currency: 'CAD' | 'USD',
  lastActivity: WebullStatementActivity | null,
): { created?: WebullStatementActivity } {
  const tradeDate = resolveShortDate(readColumn(row.items, 0, 70), periodEndDate);
  if (tradeDate) {
    const settlementDate = resolveShortDate(readColumn(row.items, 70, 120), periodEndDate) ?? tradeDate;
    const debited = parseStatementNumber(readColumn(row.items, 415, 485));
    const credited = parseStatementNumber(readColumn(row.items, 485));
    let amount = 0;
    if (credited !== null && credited !== 0) amount = Math.abs(credited);
    else if (debited !== null && debited !== 0) amount = -Math.abs(debited);

    return {
      created: {
        tradeDate,
        settlementDate,
        activity: readColumn(row.items, 120, 180),
        description: readColumn(row.items, 235, 370),
        quantity: parseStatementNumber(readColumn(row.items, 180, 235)) ?? 0,
        price: parseStatementNumber(readColumn(row.items, 370, 415)) ?? 0,
        amount: round2(amount),
        currency,
      },
    };
  }

  if (
    lastActivity &&
    !/Opening Balance|Closing Balance|Trade Date|Settlement|Debited|Credited|Page \d+|MEMBER:|exchange rate/i.test(line)
  ) {
    const continuation = readColumn(row.items, 235, 370);
    if (continuation && !digitsOnly(readColumn(row.items, 0, 110))) {
      lastActivity.description = `${lastActivity.description} ${continuation}`.trim();
    }
  }
  return {};
}

/** Parse Format A (Legacy CIIS single-currency CAD or USD statement). */
function parseLegacyStatement(pages: PdfRow[][], accountId?: string): WebullParsedStatement | null {
  const targetDigits = accountId ? digitsOnly(accountId) : '';
  let periodEndDate: string | null = null;
  let currency: 'CAD' | 'USD' | null = null;
  let totalValueNative: number | null = null;
  let fxRateUsdToCad: number | null = null;
  const activities: WebullStatementActivity[] = [];

  for (const rows of pages) {
    let inSummary = false;
    let inActivities = false;
    let lastActivity: WebullStatementActivity | null = null;

    for (const row of rows) {
      const line = rowText(row);
      if (
        !periodEndDate &&
        (/For the Period Ending/i.test(line) || row.items.some((it) => it.x >= 350 && it.y >= 700))
      ) {
        const candidate = parseLongDate(line);
        if (candidate) periodEndDate = candidate;
      }
      if (fxRateUsdToCad === null && /Current month end exchange rate/i.test(line)) {
        fxRateUsdToCad = extractFxRateUsdToCad(line.split(/Previous month end/i)[0] ?? line);
      }

      if (/ACCOUNT SUMMARY/i.test(line)) {
        inSummary = true;
        inActivities = false;
      } else if (/ACCOUNT HOLDINGS/i.test(line)) {
        inSummary = false;
      } else if (/DETAILS OF ACCOUNT ACTIVITY/i.test(line)) {
        inSummary = false;
        inActivities = true;
        lastActivity = null;
      } else if (inActivities && /Total Closing Balance|TRADES TO SETTLE AFTER|STATEMENT OF INCOME/i.test(line)) {
        inActivities = false;
        lastActivity = null;
      }

      if (inSummary && /Cash\s*-\s*(CAD|USD)/i.test(line)) {
        const acctCell = digitsOnly(readColumn(row.items, 0, 110));
        if (!targetDigits || !acctCell || acctCell === targetDigits) {
          const curMatch = /Cash\s*-\s*(CAD|USD)/i.exec(line);
          if (curMatch) currency = curMatch[1].toUpperCase() as 'CAD' | 'USD';
          const totalVal = parseStatementNumber(readColumn(row.items, 470));
          if (totalVal !== null) totalValueNative = totalVal;
        }
      } else if (totalValueNative === null && /Month End Portfolio Value/i.test(line)) {
        const fallback = parseStatementNumber(readColumn(row.items, 400));
        if (fallback !== null) totalValueNative = fallback;
      }

      if (inActivities && periodEndDate) {
        const { created } = parseLegacyActivityRow(row, line, periodEndDate, currency ?? 'CAD', lastActivity);
        if (created) {
          activities.push(created);
          lastActivity = created;
        }
      }
    }
  }

  if (!periodEndDate) return null;
  if (totalValueNative === null && activities.length === 0) return null;
  const resolvedCurrency = currency ?? 'CAD';
  return {
    format: 'legacy',
    periodEndDate,
    currency: resolvedCurrency,
    totalValueCad: resolvedCurrency === 'CAD' ? totalValueNative : null,
    totalValueNative,
    fxRateUsdToCad,
    activities,
  };
}

interface RedesignedSummaryState {
  fxRateUsdToCad: number | null;
  cad: number | null;
  usd: number | null;
  totalCad: number | null;
}

/** Update `Portfolio Summary` totals from one row on the summary page. */
function parseRedesignedSummaryRow(
  row: PdfRow,
  line: string,
  targetDigits: string,
  state: RedesignedSummaryState,
): void {
  if (/Current period:/i.test(line)) {
    const rate = extractFxRateUsdToCad(line.split(/Previous period:/i)[0] ?? line);
    if (rate !== null) state.fxRateUsdToCad = rate;
    return;
  }
  if (/^Total\b/i.test(readColumn(row.items, 0, 120))) {
    const val = parseStatementNumber(readColumn(row.items, 470));
    if (val !== null) state.totalCad = val;
    return;
  }
  const curCol = readColumn(row.items, 140, 240).replace(/\*/g, '').toUpperCase();
  const acctCol = digitsOnly(readColumn(row.items, 240, 360));
  if ((curCol === 'CAD' || curCol === 'USD') && acctCol && (!targetDigits || acctCol === targetDigits)) {
    const val = parseStatementNumber(readColumn(row.items, 470));
    if (val !== null) {
      if (curCol === 'CAD') state.cad = (state.cad ?? 0) + val;
      else state.usd = (state.usd ?? 0) + val;
    }
  }
}

/** Parse one activity row (or continuation line) inside Format B's `Activities - CAD/USD`. */
function parseRedesignedActivityRow(
  row: PdfRow,
  line: string,
  periodEndDate: string,
  currency: 'CAD' | 'USD',
  lastActivity: WebullStatementActivity | null,
): { created?: WebullStatementActivity } {
  const tradeDate = resolveShortDate(readColumn(row.items, 0, 92), periodEndDate);
  if (tradeDate) {
    const settlementDate = resolveShortDate(readColumn(row.items, 92, 145), periodEndDate) ?? tradeDate;
    return {
      created: {
        tradeDate,
        settlementDate,
        activity: readColumn(row.items, 145, 205),
        description: readColumn(row.items, 205, 400),
        quantity: parseStatementNumber(readColumn(row.items, 400, 458)) ?? 0,
        price: parseStatementNumber(readColumn(row.items, 458, 515)) ?? 0,
        amount: round2(parseStatementNumber(readColumn(row.items, 515)) ?? 0),
        currency,
      },
    };
  }
  if (
    lastActivity &&
    !/Opening Cash Balance|Closing Cash Balance|Trade Date|Settlement|Portfolio Statement|Page \d+/i.test(line)
  ) {
    const continuation = readColumn(row.items, 205, 400);
    if (continuation && !readColumn(row.items, 0, 92)) {
      lastActivity.description = `${lastActivity.description} ${continuation}`.trim();
    }
  }
  return {};
}

/** Resolve the consolidated CAD balance from parsed Portfolio Summary state. */
function resolveRedesignedTotalCad(summary: RedesignedSummaryState, targetDigits: string): number | null {
  if (summary.cad !== null || summary.usd !== null) {
    if (summary.usd !== null && summary.usd !== 0) {
      return summary.fxRateUsdToCad !== null ? round2((summary.cad ?? 0) + summary.usd * summary.fxRateUsdToCad) : null;
    }
    return round2(summary.cad ?? 0);
  }
  return !targetDigits && summary.totalCad !== null ? round2(summary.totalCad) : null;
}

/** Parse Format B (Redesigned unified CAD+USD Portfolio Statement). */
function parseRedesignedStatement(pages: PdfRow[][], accountId?: string): WebullParsedStatement | null {
  const targetDigits = accountId ? digitsOnly(accountId) : '';
  let periodEndDate: string | null = null;
  const summary: RedesignedSummaryState = { fxRateUsdToCad: null, cad: null, usd: null, totalCad: null };
  let activeAccountDigits = '';
  let activeCurrency: 'CAD' | 'USD' | null = null;
  let lastActivity: WebullStatementActivity | null = null;
  const activities: WebullStatementActivity[] = [];

  for (const rows of pages) {
    let inPortfolioSummary = false;

    for (const row of rows) {
      const line = rowText(row);
      if (!periodEndDate && /(?:For the period ending|As of)\s+[A-Za-z]+\s+\d{1,2},\s*\d{4}/i.test(line)) {
        periodEndDate = parseLongDate(line);
      }
      if (summary.fxRateUsdToCad === null && /Current period:/i.test(line)) {
        const rate = extractFxRateUsdToCad(line.split(/Previous period:/i)[0] ?? line);
        if (rate !== null) summary.fxRateUsdToCad = rate;
      }
      if (
        /^Portfolio Summary$/i.test(line) ||
        (row.items.some((it) => it.x >= 60 && it.y >= 600) && /Portfolio Summary/i.test(line))
      ) {
        inPortfolioSummary = true;
      } else if (inPortfolioSummary && /^Asset Allocation$/i.test(line)) {
        inPortfolioSummary = false;
      }

      if (inPortfolioSummary) {
        parseRedesignedSummaryRow(row, line, targetDigits, summary);
      }

      const acctHeader = /Summary(?:\s+cont\.)?\s*-\s*(\d{6,})/i.exec(line);
      if (acctHeader) activeAccountDigits = acctHeader[1];

      if (/Activities\s*-\s*CAD/i.test(line)) {
        activeCurrency = 'CAD';
        lastActivity = null;
      } else if (/Activities\s*-\s*USD/i.test(line)) {
        activeCurrency = 'USD';
        lastActivity = null;
      } else if (/Holdings\s*-\s*(?:CAD|USD)/i.test(line) || /Closing Cash Balance/i.test(line)) {
        activeCurrency = null;
        lastActivity = null;
      }

      if (
        activeCurrency &&
        periodEndDate &&
        (!targetDigits || !activeAccountDigits || activeAccountDigits === targetDigits)
      ) {
        const { created } = parseRedesignedActivityRow(row, line, periodEndDate, activeCurrency, lastActivity);
        if (created) {
          activities.push(created);
          lastActivity = created;
        }
      }
    }
  }

  if (!periodEndDate) return null;
  const totalValueCad = resolveRedesignedTotalCad(summary, targetDigits);
  if (totalValueCad === null && activities.length === 0) return null;
  return {
    format: 'redesigned',
    periodEndDate,
    currency: 'MULTI',
    totalValueCad,
    totalValueNative: totalValueCad,
    fxRateUsdToCad: summary.fxRateUsdToCad,
    activities,
  };
}

/**
 * Parse extracted PDF rows from a Webull Canada monthly statement, automatically
 * detecting whether it uses the Legacy CIIS layout or the Redesigned unified layout.
 *
 * @param pages - Visual rows per text-bearing PDF content stream
 * @param accountId - Optional 10-digit account number to isolate in multi-account PDFs
 * @returns Parsed statement summary and activities, or null when unrecognized
 */
export function parseStatementPages(pages: PdfRow[][], accountId?: string): WebullParsedStatement | null {
  const fullText = pages.flat().map(rowText).join('\n');
  // Check Redesigned first: its cover banner mentions "your client statement" in lowercase.
  if (/Portfolio Statement|Portfolio Summary|Activities\s*-\s*(?:CAD|USD)/i.test(fullText)) {
    return parseRedesignedStatement(pages, accountId);
  }
  if (/ACCOUNT SUMMARY|DETAILS OF ACCOUNT ACTIVITY/.test(fullText)) {
    return parseLegacyStatement(pages, accountId);
  }
  return null;
}

/**
 * Combine parsed monthly statements into consolidated month-end CAD balance
 * checkpoints sorted oldest-first.
 *
 * Legacy months produce two PDFs (CAD and USD) for the same `periodEndDate`;
 * this helper combines them using the month's printed USD/CAD exchange rate.
 *
 * @param statements - Parsed statements from one or more months
 * @returns Month-end `{ date, amount }` checkpoints in CAD
 */
export function consolidateMonthlyCheckpoints(
  statements: WebullParsedStatement[],
): Array<{ date: string; amount: number }> {
  const byDate = new Map<string, WebullParsedStatement[]>();
  for (const stmt of statements) {
    const list = byDate.get(stmt.periodEndDate);
    if (list) list.push(stmt);
    else byDate.set(stmt.periodEndDate, [stmt]);
  }

  const checkpoints: Array<{ date: string; amount: number }> = [];
  for (const [date, group] of Array.from(byDate.entries()).sort((a, b) => a[0].localeCompare(b[0]))) {
    const redesigned = group.find((s) => s.format === 'redesigned' && s.totalValueCad !== null);
    if (redesigned && redesigned.totalValueCad !== null) {
      checkpoints.push({ date, amount: round2(redesigned.totalValueCad) });
      continue;
    }

    let cadTotal = 0;
    let usdTotal = 0;
    let hasValue = false;
    let fxRate: number | null = null;

    for (const s of group) {
      if (s.fxRateUsdToCad !== null && fxRate === null) fxRate = s.fxRateUsdToCad;
      if (s.currency === 'CAD' && s.totalValueNative !== null) {
        cadTotal += s.totalValueNative;
        hasValue = true;
      } else if (s.currency === 'USD' && s.totalValueNative !== null) {
        usdTotal += s.totalValueNative;
        hasValue = true;
      }
    }

    if (!hasValue || (usdTotal !== 0 && fxRate === null)) continue;
    checkpoints.push({ date, amount: round2(cadTotal + usdTotal * (fxRate ?? 1)) });
  }

  return checkpoints;
}

export default {
  parseStatementNumber,
  parseLongDate,
  resolveShortDate,
  parseStatementPages,
  consolidateMonthlyCheckpoints,
};

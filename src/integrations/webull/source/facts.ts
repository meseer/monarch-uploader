/**
 * What the broker says about an account and its activity
 *
 * Trades and transfers come from Webull's lists. Interest, dividends and fees
 * are only in the monthly statements.
 *
 * @module integrations/webull/source/facts
 */

import { getTodayLocal } from '../../../core/utils';
import {
  balancesByMonth,
  negate,
  toDecimal,
  toWords,
  withIds,
  withoutGaps,
  type AccountFacts,
  type Position,
  type RowWithoutId,
  type Security,
  type SkippedRow,
} from '../../../services/fistfulUploads/bankFacts';
import { cashPosition, readHoldings, toPosition } from '../../../services/fistfulUploads/holdings';
import type { WebullPositionsSnapshot, WebullRawFundingTransfer, WebullRawOrderItem, WebullRawPosition } from './types';
import { normalizePosition } from './positions';
import { buildFundingRows, cutOrderRows, type WebullSettledRow } from './activityRows';
import { deduplicateStatementTransfers, type StatementSyncData } from './statements';

function readTrade(row: WebullSettledRow, order: WebullRawOrderItem | undefined): RowWithoutId {
  const { currency } = row;
  const isSale = row.action === 'SELL';
  const quantity = toDecimal(row.quantity)!;
  const price = toDecimal(row.avgPrice);
  const fee = toDecimal(row.fee)!;
  const filledAt = order?.filledTime0;
  return withoutGaps({
    id: row.referenceNumber,
    status: 'posted' as const,
    date: row.date,
    at: filledAt ? new Date(filledAt).toISOString() : undefined,
    kind: isSale ? ('sell' as const) : ('buy' as const),
    bankType: [row.action, row.orderType].filter(Boolean).join(': '),
    amount: { amount: toDecimal(row.amount)!, currency },
    fees: fee === '0' ? undefined : [{ amount: negate(fee), currency }],
    description: `${row.action} ${row.symbol}`,
    securities: [
      withoutGaps({
        security: withoutGaps({
          type: 'other' as const,
          id: toWords(order?.ticker?.tickerId),
          symbol: row.symbol,
          name: toWords(row.name),
          market: toWords(order?.ticker?.disExchangeCode),
          currency,
        }),
        quantity: isSale ? negate(quantity) : quantity,
        price: price ? { amount: price, currency } : undefined,
      }),
    ],
    raw: order,
  });
}

function readTransfer(row: WebullSettledRow, transfer: WebullRawFundingTransfer | undefined): RowWithoutId {
  return withoutGaps({
    id: row.referenceNumber,
    status: 'posted' as const,
    date: row.date,
    kind: 'transfer' as const,
    bankType: row.action,
    amount: { amount: toDecimal(row.amount)!, currency: row.currency },
    description: row.name,
    raw: transfer,
  });
}

/** A row of a monthly statement. It has no id. */
function readStatementRow({ kind, ...row }: WebullSettledRow): RowWithoutId {
  const amount = toDecimal(row.amount)!;
  const quantity = toDecimal(row.quantity);
  return withoutGaps({
    status: 'posted' as const,
    date: row.date,
    kind: kind as 'transfer' | 'interest' | 'dividend' | 'fee',
    bankType: row.action,
    amount: amount === '0' ? undefined : { amount, currency: row.currency },
    description: row.name,
    // Shares that came from another broker
    securities:
      amount === '0' && quantity
        ? [
            {
              security: {
                type: 'other' as const,
                name: row.symbol,
                currency: row.currency,
              },
              quantity,
            },
          ]
        : undefined,
  });
}

const SECURITY_TYPES: Record<string, Security['type']> = {
  CRYPTO: 'crypto',
  EQUITY: 'stock',
  ETF: 'etf',
  OPTION: 'option',
  STOCK: 'stock',
};

function readPosition(raw: WebullRawPosition): Position | null {
  const position = normalizePosition(raw);
  if (!position) return null;
  return toPosition({
    type: SECURITY_TYPES[(raw.tickerType ?? '').toUpperCase()],
    id: position.key,
    symbol: position.symbol,
    name: position.security.description,
    market: position.security.listingMarket,
    quantity: position.quantity,
    currency: position.currency,
    averageCost: position.averageCost,
    value: raw.marketValue ?? raw.items?.[0]?.marketValue,
  });
}

/** @returns null when Webull did not send all of it */
function readPositions({
  positions,
  currencyCapital,
  isWhole,
}: WebullPositionsSnapshot): Array<Position | null> | null {
  if (!isWhole) return null;
  const cash = currencyCapital.map(({ currency, totalCash }) => {
    const amount = toDecimal(totalCash);
    return currency && amount ? cashPosition(currency.trim().toUpperCase(), amount) : null;
  });
  return [...positions.map(readPosition), ...cash];
}

/** What was loaded of an account */
export interface LoadedAccount {
  orders: WebullRawOrderItem[];
  /** null when it could not be loaded: transfers that are not in it did not go away then */
  transfers: WebullRawFundingTransfer[] | null;
  statements: StatementSyncData;
  total: number;
  positions: WebullPositionsSnapshot;
}

export async function toFacts(
  { orders, transfers, statements, total, positions }: LoadedAccount,
  fromDate: string,
): Promise<AccountFacts> {
  const today = getTodayLocal();
  const trades = cutOrderRows(orders, fromDate);
  const funding = buildFundingRows(transfers ?? [], fromDate);
  // A transfer is in both, unless the list of transfers could not be loaded
  const statementRows = transfers
    ? deduplicateStatementTransfers(funding, statements.rows)
    : statements.rows.filter(({ kind }) => kind !== 'transfer');
  const orderById = new Map(orders.map((order) => [order.id, order]));
  const transferById = new Map(
    (transfers ?? []).map((transfer) => [`wb-transfer-${transfer.transferId ?? transfer.id}`, transfer]),
  );
  const skipped: SkippedRow[] = [...trades.invalid, ...statements.invalid].map(({ date, description, reasons }) =>
    withoutGaps({
      date,
      description: toWords(description),
      reason: reasons.join(' '),
    }),
  );
  return {
    from: fromDate.slice(0, 7),
    complete: transfers !== null && statements.isWhole,
    transactions: await withIds([
      ...trades.rows.map((row) => readTrade(row, orderById.get(row.referenceNumber))),
      ...funding.map((row) => readTransfer(row, transferById.get(row.referenceNumber))),
      ...statementRows.map(readStatementRow),
    ]),
    balances: balancesByMonth([
      ...statements.checkpoints
        .filter(({ date }) => date >= fromDate && date < today)
        .map(({ date, amount }) => ({ date, amount: toDecimal(amount) })),
      { date: today, amount: toDecimal(total) },
    ]),
    holdings: await readHoldings(async () => readPositions(positions)),
    skipped,
  };
}

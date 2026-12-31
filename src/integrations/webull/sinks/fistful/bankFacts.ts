/**
 * Webull → Fistful: what the broker says about an account and its activity
 *
 * Trades and transfers come from Webull's lists. Interest, dividends and fees
 * are only in the monthly statements.
 *
 * @module integrations/webull/sinks/fistful/bankFacts
 */

import { debugLog, getTodayLocal } from '../../../../core/utils';
import {
  balancesByMonth,
  negate,
  toDecimal,
  toWords,
  withIds,
  withoutGaps,
  type BankFactsReader,
  type Position,
  type RowWithoutId,
  type Security,
  type SkippedRow,
} from '../../../../services/fistfulUploads/bankFacts';
import { cashPosition, readHoldings, toPosition } from '../../../../services/fistfulUploads/holdings';
import type { WebullApiClient } from '../../source/api';
import type { WebullRawFundingTransfer, WebullRawOrderItem, WebullRawPosition } from '../../source/types';
import { normalizePosition } from '../../source/positions';
import { buildFundingRows, buildOrderRows, type WebullSettledRow } from '../../source/activityRows';
import { deduplicateStatementTransfers, safeFetchStatementData } from '../../source/statements';

/** Webull opened in Canada in 2024 */
const FIRST_MONTH = '2024-01';
const PLANS = ['tfsa', 'rrsp', 'fhsa', 'resp', 'rrif', 'lira'];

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
async function loadPositions(api: WebullApiClient, accountId: string): Promise<Array<Position | null> | null> {
  const { positions, currencyCapital, isWhole } = await api.getPositions(accountId);
  if (!isWhole) return null;
  const cash = currencyCapital.map(({ currency, totalCash }) => {
    const amount = toDecimal(totalCash);
    return currency && amount ? cashPosition(currency.trim().toUpperCase(), amount) : null;
  });
  return [...positions.map(readPosition), ...cash];
}

/** Without the list, transfers that are not in it did not go away */
async function loadTransfers(api: WebullApiClient, accountId: string): Promise<WebullRawFundingTransfer[] | null> {
  try {
    return await api.getFundingTransfers(accountId);
  } catch (error) {
    debugLog('[Webull] Funding transfers unavailable:', (error as Error).message);
    return null;
  }
}

const bankFacts: BankFactsReader<WebullApiClient> = {
  async describeAccount(api, accountId, displayName, known) {
    const account = (await api.getAccountsSummary()).find((one) => one.accountId === accountId) ?? known;
    const plan = String(account?.customerType ?? '').toLowerCase();
    return withoutGaps({
      institution: 'webull',
      number: accountId,
      name: displayName,
      type: 'investment' as const,
      bankType: toWords([account?.customerType, account?.accountType].filter(Boolean).join(', ')),
      plan: PLANS.find((one) => plan.includes(one)),
      currency: 'CAD',
      last4: /([0-9A-Za-z]{4})$/.exec(accountId)?.[1],
    });
  },

  async read(api, accountId, from) {
    const firstMonth = from ?? FIRST_MONTH;
    const fromDate = `${firstMonth}-01`;
    const today = getTodayLocal();
    const [orders, transfers, statements, balance] = await Promise.all([
      api.getOrders(accountId, fromDate),
      loadTransfers(api, accountId),
      safeFetchStatementData(api, accountId, fromDate, () => {}),
      api.getBalance(accountId),
    ]);
    // After the balance, which leaves the positions for this one
    const holdings = await readHoldings(() => loadPositions(api, accountId));
    const trades = buildOrderRows(orders, fromDate);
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
      from: firstMonth,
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
        { date: today, amount: toDecimal(balance.currentBalance) },
      ]),
      holdings,
      skipped,
    };
  },
};

export default bankFacts;

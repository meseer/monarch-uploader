/**
 * What TD says about one currency side of an account
 *
 * @module integrations/tdwebbroker/source/facts
 */

import { debugLog, getTodayLocal } from '../../../core/utils';
import {
  balancesByMonth,
  isMinus,
  negate,
  toDecimal,
  toWords,
  withIds,
  withoutGaps,
  type AccountFacts,
  type Decimal,
  type Position,
  type RowWithoutId,
} from '../../../services/fistfulUploads/bankFacts';
import { cashPosition, readHoldings, toPosition } from '../../../services/fistfulUploads/holdings';
import type { TdBalanceSnapshot, TdBalanceTrend } from './api';
import { addDays, earliestActivityDate, tdDate } from './dates';
import type { TdAccount, TdActivityRecord, TdOpenOrder, TdPositionsSnapshot } from './types';
import { buildActivityRows, isSecurityTransfer, securityOf, type TdActivityRow } from './activityRows';
import { trendPointValue } from './balanceTrend';
import { normalizePosition } from './positions';
import { normalizeOpenOrders, type TdPendingOrder } from './openOrders';

const absolute = (amount: Decimal): Decimal => (isMinus(amount) ? negate(amount) : amount);

/** What an order and the trade that comes of it have in common, best guess first */
const tradeKeys = (orderNumber: string | null | undefined, ...rest: Array<string | number>): string[] => [
  ...(orderNumber ? [`order|${orderNumber}`] : []),
  rest.join('|'),
];

function readActivity(row: TdActivityRow): RowWithoutId {
  const { kind, currency, date } = row;
  const isTrade = kind === 'buy' || kind === 'sell';
  const inKind = isSecurityTransfer(row);
  const amount = toDecimal(row.amount);
  const quantity = toDecimal(row.quantity);
  const price = toDecimal(row.price);
  const commission = toDecimal(row.commission);
  const settled = tdDate(row.settlementDate);
  const symbol = toWords(row.symbol);
  const id = toWords(row.securityNumber);
  // A dividend only names its security
  const moves = (isTrade || inKind) && quantity && quantity !== '0';
  const signed = (): Decimal | undefined => {
    if (!moves) return undefined;
    if (kind === 'sell') return negate(absolute(quantity));
    return kind === 'buy' ? absolute(quantity) : quantity;
  };
  return withoutGaps({
    // The wording and the symbol can change overnight, when the day's rows become final
    looks: JSON.stringify([date, row.actionCode, securityOf(row), quantity ?? '', amount ?? '']),
    matchKeys: isTrade
      ? tradeKeys(row.orderNumber, date, kind.toUpperCase(), securityOf(row), Math.abs(row.quantity ?? 0))
      : undefined,
    status: 'posted' as const,
    date,
    settled: settled ?? undefined,
    kind,
    bankType: row.actionCode,
    // Shares that move from another broker come with their value, and no money moves
    amount: amount && amount !== '0' && !inKind ? { amount, currency } : undefined,
    fees:
      commission && commission !== '0'
        ? [
            {
              amount: negate(absolute(commission)),
              currency,
              name: 'Commission',
            },
          ]
        : undefined,
    description: toWords(row.description) ?? ([row.actionCode, symbol ?? id].filter(Boolean).join(' ') || 'Activity'),
    securities:
      symbol || id
        ? [
            withoutGaps({
              security: withoutGaps({
                type: 'other' as const,
                id,
                symbol,
                currency,
              }),
              quantity: signed(),
              price: moves && price && price !== '0' ? { amount: price, currency } : undefined,
            }),
          ]
        : undefined,
    details:
      inKind && amount && amount !== '0' ? [{ name: 'Value', value: `${absolute(amount)} ${currency}` }] : undefined,
    raw: row,
  });
}

function readOrder(order: TdPendingOrder, raw: TdOpenOrder | undefined): RowWithoutId {
  const { currency, side, symbol } = order;
  const quantity = toDecimal(order.quantity)!;
  const limit = toDecimal(order.limitPrice);
  return withoutGaps({
    id: order.orderId,
    matchKeys: tradeKeys(order.orderNumber, order.date, side, symbol, order.quantity),
    // One that is filled waits for its row in the activity, which comes overnight
    status: /FILLED/i.test(order.status) ? ('pending' as const) : ('expected' as const),
    date: order.date,
    kind: side === 'BUY' ? ('buy' as const) : ('sell' as const),
    bankType: `Order: ${side}`,
    amount: { amount: toDecimal(order.amount)!, currency },
    estimated: true as const,
    description: [side, quantity, symbol, order.orderType].filter(Boolean).join(' '),
    securities: [
      withoutGaps({
        security: withoutGaps({
          type: 'other' as const,
          symbol,
          name: toWords(order.description),
          market: toWords(raw?.security?.market),
          currency,
        }),
        quantity: side === 'SELL' ? negate(quantity) : quantity,
        price: limit ? { amount: limit, currency } : undefined,
      }),
    ],
    details: order.status ? [{ name: 'Status', value: order.status }] : undefined,
    raw,
  });
}

/** What was loaded of an account */
export interface LoadedAccount {
  account: TdAccount;
  /** null when it could not be loaded: orders that are not in it did not go away then */
  openOrders: TdOpenOrder[] | null;
  trend: TdBalanceTrend | null;
  balance: TdBalanceSnapshot;
  loadPositions: () => Promise<TdPositionsSnapshot>;
}

function readOrders(orders: TdOpenOrder[], currency: string): RowWithoutId[] {
  const byId = new Map(orders.map((order) => [String(order.id), order]));
  return normalizeOpenOrders(orders, currency).map((order) => readOrder(order, byId.get(order.orderId)));
}

/** The points of TD's chart, which are not every day, and today's balance */
function readBalances({ account: { currency }, trend, balance }: LoadedAccount, fromDate: string) {
  const today = getTodayLocal();
  const points = trend && (!trend.currency || trend.currency === currency) ? trend.points : [];
  const days = points
    .map((point) => ({
      date: tdDate(point.date) ?? '',
      amount: toDecimal(trendPointValue(point)),
    }))
    .filter(({ date }) => date >= fromDate && date < today);
  return balancesByMonth([...days, { date: today, amount: toDecimal(balance.totalMarketValue) }], currency);
}

const VALUE_FIELDS = ['marketValue', 'totalMarketValue', 'currentMarketValue'];

/** @returns null when TD did not send all of it */
function readPositions({
  records,
  isListed,
  currency,
  cashBalance,
}: TdPositionsSnapshot): Array<Position | null> | null {
  const cash = toDecimal(cashBalance);
  if (!isListed || !cash) return null;
  const positions = records.map((record) => {
    const position = normalizePosition(record, currency);
    const value = VALUE_FIELDS.map((field) => toDecimal(record[field])).find(Boolean);
    if (!value) debugLog('[TD WebBroker] Position without a value. Keys:', Object.keys(record));
    return (
      position &&
      toPosition({
        id: position.key,
        symbol: position.symbol,
        name: position.security.description,
        market: position.security.listingMarket,
        quantity: position.quantity,
        currency,
        averageCost: position.averageCost,
        value,
      })
    );
  });
  return [...positions, cashPosition(currency, cash)];
}

/** @param activity - Both of TD's lists, from `findFirstDay` on */
export async function toFacts(
  loaded: LoadedAccount,
  activity: TdActivityRecord[][],
  fromDate: string,
): Promise<AccountFacts> {
  const { account, openOrders } = loaded;
  const month = fromDate.slice(0, 7);
  // TD's two years begin on any day, and a month that is only partly there isn't a whole one
  const firstMonth = fromDate.endsWith('-01') ? month : addDays(`${month}-01`, 31).slice(0, 7);
  const { rows, invalid } = await buildActivityRows(account.accountId, account.currency, activity, {
    authoritativeFirst: true,
  });
  const posted = rows.filter(({ date }) => date >= fromDate).map(readActivity);
  const traded = new Set(rows.flatMap((row) => readActivity(row).matchKeys ?? []));
  const waiting = readOrders(openOrders ?? [], account.currency).filter(
    ({ matchKeys = [] }) => !matchKeys.some((key) => traded.has(key)),
  );
  return {
    from: firstMonth,
    complete: openOrders !== null,
    transactions: await withIds([...posted, ...waiting]),
    balances: readBalances(loaded, `${firstMonth}-01`),
    holdings: await readHoldings(async () => readPositions(await loaded.loadPositions())),
    skipped: invalid.map(({ date, description, reasons }) =>
      withoutGaps({
        date,
        description: toWords(description),
        reason: reasons.join(' '),
      }),
    ),
  };
}

/** `from`, or the first day that TD still has */
export const findFirstDay = (from: string): string => [from, earliestActivityDate(getTodayLocal())].sort()[1];

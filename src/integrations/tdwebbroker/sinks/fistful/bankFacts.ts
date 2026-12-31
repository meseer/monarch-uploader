/**
 * TD WebBroker → Fistful: what TD says about one currency side of an account
 *
 * @module integrations/tdwebbroker/sinks/fistful/bankFacts
 */

import { debugLog, getTodayLocal } from '../../../../core/utils';
import {
  balancesByMonth,
  isMinus,
  negate,
  toDecimal,
  toWords,
  withIds,
  withoutGaps,
  type BankFactsReader,
  type Decimal,
  type Position,
  type RowWithoutId,
} from '../../../../services/fistfulUploads/bankFacts';
import { cashPosition, readHoldings, toPosition } from '../../../../services/fistfulUploads/holdings';
import { fetchActivity } from '../../source/activity';
import type { TdApiClient } from '../../source/api';
import { typeLabelFor } from '../../source/accounts';
import { addDays, earliestActivityDate, tdDate } from '../../source/dates';
import type { TdAccount, TdOpenOrder } from '../../source/types';
import { buildActivityRows, isSecurityTransfer, securityOf, type TdActivityRow } from '../../source/activityRows';
import { trendPointValue } from '../../source/balanceTrend';
import { normalizePosition } from '../../source/positions';
import { normalizeOpenOrders, type TdPendingOrder } from '../../source/openOrders';

const PLANS = ['tfsa', 'rrsp', 'resp', 'fhsa', 'rrif', 'lira'];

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

/** Without the list, orders that are not in it did not go away */
async function loadOrders(api: TdApiClient, { accountId, currency }: TdAccount): Promise<RowWithoutId[] | null> {
  try {
    const orders = await api.getOpenOrders(accountId);
    const byId = new Map(orders.map((order) => [String(order.id), order]));
    return normalizeOpenOrders(orders, currency).map((order) => readOrder(order, byId.get(order.orderId)));
  } catch (error) {
    debugLog('[TD WebBroker] Open orders unavailable:', (error as Error).message);
    return null;
  }
}

/** The points of TD's chart, which are not every day, and today's balance */
async function readBalances(api: TdApiClient, { accountId, currency }: TdAccount, fromDate: string) {
  const today = getTodayLocal();
  const chart = async () => {
    try {
      const trend = await api.getBalanceTrend(accountId);
      return !trend.currency || trend.currency === currency ? trend.points : [];
    } catch (error) {
      debugLog('[TD WebBroker] Balance trend unavailable:', (error as Error).message);
      return [];
    }
  };
  const [points, balance] = await Promise.all([chart(), api.getBalanceSnapshot(accountId)]);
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
async function loadPositions(api: TdApiClient, accountId: string): Promise<Array<Position | null> | null> {
  const { records, isListed, currency, cashBalance } = await api.getPositions(accountId);
  const cash = toDecimal(cashBalance ?? (await api.getBalanceSnapshot(accountId)).cashBalance);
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

const bankFacts: BankFactsReader<TdApiClient> = {
  async describeAccount(api, accountId, displayName) {
    const { nickname, typeCode, currency } = await api.getAccount(accountId);
    const plan = typeLabelFor(typeCode).toLowerCase();
    return withoutGaps({
      institution: 'tdwebbroker',
      number: accountId,
      // Both currency sides have the same nickname
      name: toWords(nickname) ? `${nickname.trim()} (${currency})` : displayName,
      type: 'investment' as const,
      bankType: toWords(typeCode),
      plan: PLANS.includes(plan) ? plan : undefined,
      currency,
    });
  },

  async read(api, accountId, from) {
    const today = getTodayLocal();
    const account = await api.getAccount(accountId);
    // TD has two years, and the first month of them is not whole
    const earliest = earliestActivityDate(today);
    const fromDate = [from ? `${from}-01` : earliest, earliest].sort()[1];
    const month = fromDate.slice(0, 7);
    // TD's two years begin on any day, and a month that is only partly there isn't a whole one
    const firstMonth = fromDate.endsWith('-01') ? month : addDays(`${month}-01`, 31).slice(0, 7);
    const [sources, orders, balances, holdings] = await Promise.all([
      fetchActivity(api, accountId, fromDate, today),
      loadOrders(api, account),
      readBalances(api, account, `${firstMonth}-01`),
      readHoldings(() => loadPositions(api, accountId)),
    ]);
    const { rows, invalid } = await buildActivityRows(accountId, account.currency, sources, {
      authoritativeFirst: true,
    });
    const posted = rows.filter(({ date }) => date >= fromDate).map(readActivity);
    const traded = new Set(rows.flatMap((row) => readActivity(row).matchKeys ?? []));
    const waiting = (orders ?? []).filter(({ matchKeys = [] }) => !matchKeys.some((key) => traded.has(key)));
    return {
      from: firstMonth,
      complete: orders !== null,
      transactions: await withIds([...posted, ...waiting]),
      balances,
      holdings,
      skipped: invalid.map(({ date, description, reasons }) =>
        withoutGaps({
          date,
          description: toWords(description),
          reason: reasons.join(' '),
        }),
      ),
    };
  },
};

export default bankFacts;

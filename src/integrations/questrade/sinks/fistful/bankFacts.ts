/**
 * Questrade → Fistful: what the broker says about an account and its activity
 *
 * @module integrations/questrade/sinks/fistful/bankFacts
 */

import { mapInParallel } from '../../../../core/parallel';
import { SourceNoDataError } from '../../../../core/sourceErrors';
import { debugLog, getTodayLocal } from '../../../../core/utils';
import {
  balancesByMonth,
  isMinus,
  negate,
  toDecimal,
  toWords,
  withIds,
  withoutGaps,
  type Balances,
  type BankFactsReader,
  type BankTransaction,
  type Money,
  type Position,
  type SkippedRow,
  type TransactionKind,
} from '../../../../services/fistfulUploads/bankFacts';
import { cashPosition, readHoldings, toPosition } from '../../../../services/fistfulUploads/holdings';
import { QuestradeAuthError, type QuestradeApi } from '../../source/api';
import type {
  QuestradeActivity,
  QuestradeMoney,
  QuestradeOrder,
  QuestradePosition,
  QuestradeRawAccount,
} from '../../source/types';
import { cleanString } from '../monarch/transactionRules';

/** When Questrade does not say when the account was opened. It opened in 1999. */
const FIRST_MONTH = '1999-01';
/** An order's trade is in the activity a day or two later */
const ORDER_DAYS = 7;
const DAY_MS = 24 * 60 * 60 * 1000;

const PLANS = /\b(tfsa|rrsp|fhsa|resp|rrif|lira|rdsp|lrsp|lif)\b/i;

function toMoney(money: QuestradeMoney | undefined): Money | undefined {
  const amount = toDecimal(money?.amount);
  return amount && money?.currencyCode ? { amount, currency: money.currencyCode } : undefined;
}

const absolute = (amount: string): string => (isMinus(amount) ? negate(amount) : amount);

const KINDS_BY_ACTION: Record<string, TransactionKind> = {
  'Corporate actions:CIL': 'sell',
  'Corporate actions:NAC': 'conversion',
  'Corporate actions:REV': 'conversion',
  'Dividends:DIS': 'conversion',
  'Fees and rebates:FCH': 'fee',
  'Other:BRW': 'transfer',
  'Other:GST': 'tax',
  'Trades:Buy': 'buy',
  'Trades:Sell': 'sell',
};
const KINDS_BY_TYPE: Record<string, TransactionKind> = {
  Deposits: 'transfer',
  Withdrawals: 'transfer',
  Transfers: 'transfer',
  Dividends: 'dividend',
  'Dividend reinvestment': 'buy',
  'FX conversion': 'conversion',
  Interest: 'interest',
};

const findKind = (type: string, action: string): TransactionKind =>
  KINDS_BY_ACTION[`${type}:${action}`] ?? KINDS_BY_TYPE[type] ?? 'other';

/** What an order and the trade that comes of it have in common */
const tradeKey = (symbol: unknown, date: string, action: unknown): string =>
  [cleanString(symbol), date, cleanString(action)].join('|').toLowerCase();

const dayBefore = (date: string): string => new Date(Date.parse(date) - DAY_MS).toISOString().slice(0, 10);

function readActivity(row: QuestradeActivity) {
  const date = cleanString(row.transactionDate).slice(0, 10);
  const type = cleanString(row.transactionType);
  const action = cleanString(row.action);
  const symbol = toWords(row.symbol);
  const kind = findKind(type, action);
  const isTrade = type === 'Trades';
  const net = toMoney(row.net);
  const price = toMoney(row.price);
  const quantity = toDecimal(row.quantity);
  const converted = toMoney(row.fx?.baseCurrency);
  const commission = toDecimal(row.commission);
  const settled = cleanString(row.settlementDate).slice(0, 10);
  // A dividend only names its security, and its price is what each share got
  const moves = kind !== 'dividend' && quantity && quantity !== '0';
  const sold = kind === 'sell' && moves ? negate(absolute(quantity)) : quantity;

  return withoutGaps({
    id: row.transactionUuid,
    matchKeys: isTrade ? [tradeKey(symbol, date, action)] : undefined,
    status: 'posted' as const,
    date,
    settled: settled || undefined,
    kind,
    bankType: [type, action].filter(Boolean).join(': ') || undefined,
    amount: net && net.amount !== '0' ? net : undefined,
    // The other side of a currency exchange, with the sign of the amount
    original:
      net && converted
        ? {
            ...converted,
            amount: isMinus(net.amount) ? negate(absolute(converted.amount)) : absolute(converted.amount),
          }
        : undefined,
    fees:
      commission && commission !== '0' && net
        ? [{ amount: negate(absolute(commission)), currency: net.currency, name: 'Commission' }]
        : undefined,
    description: toWords(row.description) ?? ([type, action, symbol].filter(Boolean).join(' ') || 'Activity'),
    securities: symbol
      ? [
          withoutGaps({
            security: withoutGaps({ type: 'other' as const, symbol, currency: price?.currency }),
            quantity: moves ? sold : undefined,
            price: moves ? price : undefined,
          }),
        ]
      : undefined,
    details:
      kind === 'dividend' && price ? [{ name: 'Per share', value: `${price.amount} ${price.currency}` }] : undefined,
    raw: row,
  });
}

/** An executed order whose trade is not in the activity yet. What it cost is not known until then. */
function readOrder(order: QuestradeOrder) {
  const date = cleanString(order.updatedDateTime).slice(0, 10);
  const symbol = toWords(order.security?.symbol);
  const name = toWords(order.security?.displayName);
  const currency = order.security?.currency || undefined;
  const kind: TransactionKind = order.action === 'Sell' ? 'sell' : 'buy';
  const quantity = toDecimal(order.filledQuantity);
  const price = toDecimal(order.averageFilledPrice);
  return withoutGaps({
    id: order.orderUuid,
    // Orders have the UTC day, which can be one later
    matchKeys: [date, dayBefore(date)].map((day) => tradeKey(symbol, day, order.action)),
    status: 'pending' as const,
    date,
    kind,
    bankType: toWords(`Order: ${order.action ?? ''}`),
    description: toWords(order.orderStatement) ?? name ?? symbol ?? 'Order',
    securities:
      symbol || name
        ? [
            withoutGaps({
              security: withoutGaps({ type: 'other' as const, symbol, name, currency }),
              quantity: quantity && (kind === 'sell' ? negate(quantity) : quantity),
              price: price && currency ? { amount: price, currency } : undefined,
            }),
          ]
        : undefined,
    raw: order,
  });
}

/** Questrade has nothing any more for an account that is closed. What is left is still sent. */
async function loadIfAny<T>(load: Promise<T>): Promise<T | null> {
  try {
    return await load;
  } catch (error) {
    if (error instanceof SourceNoDataError) return null;
    throw error;
  }
}

/** Whole months of daily equity, with today's from the balance because the history lacks it */
async function readBalances(api: QuestradeApi, accountId: string, fromDate: string): Promise<Balances[]> {
  const today = getTodayLocal();
  const [history, balance] = await Promise.all([
    loadIfAny(api.getEquityHistory(accountId, fromDate, today)),
    loadIfAny(api.getBalance(accountId)),
  ]);
  return balancesByMonth([
    ...(history ?? [])
      .filter(({ date }) => date && date < today && date >= fromDate)
      .map(({ date, totalEquity }) => ({ date: (date as string).slice(0, 10), amount: toDecimal(totalEquity) })),
    { date: today, amount: toDecimal(balance?.currentBalance) },
  ]);
}

function readPosition(row: QuestradePosition): Position | null {
  const { security, marketValue } = row;
  const worth = typeof marketValue === 'object' ? marketValue : { amount: marketValue };
  if (toDecimal(worth?.amount) === undefined) debugLog('[Questrade] Position without a value. Keys:', Object.keys(row));
  return toPosition({
    id: row.securityUuid,
    symbol: security?.symbol,
    name: security?.displayName,
    quantity: row.openQuantity,
    currency: worth?.currencyCode ?? security?.currency,
    averageCost: row.averagePrice,
    value: worth?.amount,
  });
}

async function loadPositions(api: QuestradeApi, accountId: string): Promise<Array<Position | null>> {
  const [positions, cash] = await Promise.all([api.getPositions(accountId), api.getCash(accountId)]);
  return [
    ...positions.map(readPosition),
    ...cash.map(({ currencyCode, amount }) => {
      const held = toDecimal(amount);
      return currencyCode && held ? cashPosition(currencyCode, held) : null;
    }),
  ];
}

async function findAccount(api: QuestradeApi, accountId: string) {
  return (await api.getAccounts()).find((account) => account.accountId === accountId);
}

const bankFacts: BankFactsReader<QuestradeApi> = {
  async describeAccount(api, accountId, displayName, known) {
    // An account that was closed is not listed any more
    const account = (await findAccount(api, accountId)) ?? (known as Partial<QuestradeRawAccount> | undefined);
    const type = [account?.accountDetailType, account?.accountType].map(cleanString).filter(Boolean).join(', ');
    const plan = PLANS.exec([type, account?.name].join(' '))?.[1].toLowerCase();
    return withoutGaps({
      institution: 'questrade',
      number: accountId,
      name: toWords(account?.nickname) ?? toWords(account?.name) ?? displayName,
      type: 'investment' as const,
      bankType: type || undefined,
      plan,
      currency: 'CAD',
      last4: /([0-9A-Za-z]{4})$/.exec(cleanString(account?.number))?.[1],
      opened: account?.createdOn?.slice(0, 10),
    });
  },

  async read(api, accountId, from) {
    const firstMonth = from ?? (await findAccount(api, accountId))?.createdOn?.slice(0, 7) ?? FIRST_MONTH;
    const fromDate = `${firstMonth}-01`;
    const recently = new Date(Date.now() - ORDER_DAYS * DAY_MS).toISOString().slice(0, 10);
    // Of the last days in any case, to know which orders are done
    const activityFrom = [fromDate, recently].sort()[0];
    const [allActivity, orders, balances, holdings] = await Promise.all([
      loadIfAny(api.getActivity(accountId, activityFrom)),
      loadIfAny(api.getOrders(accountId, recently)),
      readBalances(api, accountId, fromDate),
      readHoldings(() => loadPositions(api, accountId)),
    ]);

    const activity = (allActivity ?? []).filter(({ transactionDate }) => (transactionDate ?? '') >= fromDate);

    const skipped: SkippedRow[] = [];
    const posted = await mapInParallel(activity, async (row) => {
      if (!row.transactionUrl) return readActivity(row);
      try {
        return readActivity({ ...row, ...(await api.getActivityDetails(row.transactionUrl)) });
      } catch (error) {
        if (error instanceof QuestradeAuthError) throw error;
        // It will never have any. The row says enough without them
        if (error instanceof SourceNoDataError) return readActivity(row);
        debugLog('[Questrade] Transaction details unavailable:', (error as Error).message);
        // Without them the row would lose what an earlier sync sent. The next sync tries again
        skipped.push(
          withoutGaps({
            date: row.transactionDate?.slice(0, 10),
            description: toWords(row.description),
            reason: 'Its details could not be loaded.',
          }),
        );
        return null;
      }
    });
    const trades = new Set((allActivity ?? []).flatMap((row) => readActivity(row).matchKeys ?? []));
    const waiting = (orders ?? [])
      .filter(({ status, updatedDateTime }) => status === 'Executed' && updatedDateTime)
      .map(readOrder)
      .filter(({ date, matchKeys }) => date >= recently && !matchKeys.some((key) => trades.has(key)));

    const rows: Array<Omit<BankTransaction, 'id' | 'idFrom'> & { id?: string }> = [
      ...posted.filter((row) => row !== null),
      ...waiting,
    ];
    return {
      from: firstMonth,
      // Without one of the lists, what is missing in it did not go away
      complete: allActivity !== null && orders !== null,
      transactions: await withIds(rows),
      balances,
      holdings,
      skipped,
    };
  },
};

export default bankFacts;

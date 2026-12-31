/**
 * What Wealthsimple says of an account, in the shape that all institutions share
 *
 * Only the feed itself: details that take a request for each row, such as the
 * foreign amount of a card purchase, are not part of it.
 *
 * @module integrations/wealthsimple/source/facts
 */

import { debugLog, formatDaysBeforeDate, getTodayLocal } from '../../../core/utils';
import {
  balancesByMonth,
  balanceToday,
  isMinus,
  negate,
  toDecimal,
  toWords,
  withIds,
  withoutGaps,
  type BankAccount,
  type AccountFacts,
  type BankTransaction,
  type Decimal,
  type Position,
  type RowWithoutId,
  type Security,
  type SkippedRow,
  type TransactionKind,
} from '../../../services/fistfulUploads/bankFacts';
import { cashPosition, readHoldings, toPosition } from '../../../services/fistfulUploads/holdings';
import type { PartialPositions } from '../../types';
import { getMonarchAccountTypeMapping, isInvestmentType, needsBalanceReconstruction } from '../accountTypes';
import type { KnownAccount } from '../knownAccounts';
import { convertToLocalDate, getTransactionId, isPrepaidCardSpend, type WealthsimpleTransaction } from './transactions';
import type { BalancePoint } from './dates';
import { getCurrency, type WealthsimplePosition } from './positionRows';

const PLANS = /(TFSA|RRSP|RESP|FHSA|RRIF|LIRA|LIF|RDSP)/;

const TYPES: Record<string, BankAccount['type']> = {
  checking: 'chequing',
  savings: 'savings',
  credit_card: 'credit_card',
  line_of_credit: 'line_of_credit',
};

const KINDS: Record<string, TransactionKind> = {
  'CREDIT_CARD:CASH_WITHDRAWAL': 'cash',
  'CREDIT_CARD:INTEREST': 'interest',
  'CREDIT_CARD:PAYMENT': 'card_payment',
  'CREDIT_CARD:PURCHASE': 'purchase',
  'CREDIT_CARD:REFUND': 'refund',
  'CRYPTO_BUY:SWAP_MARKET_ORDER': 'conversion',
  'DEPOSIT:EFT': 'transfer',
  'DEPOSIT:EFT_RECURRING': 'transfer',
  'PREPAID_CARD:PURCHASE': 'purchase',
  'REIMBURSEMENT:CASHBACK': 'reward',
  'WITHDRAWAL:AFT': 'payment',
  'WITHDRAWAL:BILL_PAY': 'payment',
  'WITHDRAWAL:E_TRANSFER': 'payment',
  'DEPOSIT:AFT': 'payment',
  'DEPOSIT:E_TRANSFER': 'payment',
  CORPORATE_ACTION: 'conversion',
  CREDIT_CARD_PAYMENT: 'card_payment',
  CRYPTO_BUY: 'buy',
  CRYPTO_SELL: 'sell',
  DEPOSIT: 'transfer',
  DIVIDEND: 'dividend',
  DIY_BUY: 'buy',
  DIY_SELL: 'sell',
  FEE: 'fee',
  INSTITUTIONAL_TRANSFER_INTENT: 'transfer',
  INTEREST: 'interest',
  INTERNAL_TRANSFER: 'transfer',
  MANAGED_BUY: 'buy',
  MANAGED_SELL: 'sell',
  NON_RESIDENT_TAX: 'tax',
  OPTIONS_ASSIGN: 'conversion',
  OPTIONS_BUY: 'buy',
  OPTIONS_SELL: 'sell',
  OVERDRAFT_TRANSFER: 'transfer',
  P2P_PAYMENT: 'payment',
  PROMOTION: 'reward',
  REFUND: 'refund',
  REIMBURSEMENT: 'refund',
  RESP_GRANT: 'grant',
  SPEND: 'purchase',
  WITHDRAWAL: 'transfer',
};

const STATUSES: Record<string, BankTransaction['status']> = {
  authorized: 'pending',
  completed: 'posted',
  settled: 'posted',
  COMPLETED: 'posted',
  IN_PROGRESS: 'pending',
  PENDING: 'pending',
};

const absolute = (amount: Decimal): Decimal => (isMinus(amount) ? negate(amount) : amount);

/** "NON_RESIDENT_TAX" as "Non resident tax" */
const spellOut = (code: string): string => {
  const words = code.toLowerCase().replace(/_/g, ' ');
  return words.charAt(0).toUpperCase() + words.slice(1);
};

/** Rows of a card. Their id grows an ending when they settle, and only `status` says that they did. */
const isCardRow = (row: WealthsimpleTransaction, accountType?: string): boolean =>
  needsBalanceReconstruction(accountType) || isPrepaidCardSpend(row);

/** @returns undefined for one that was refused or cancelled */
function findStatus(row: WealthsimpleTransaction, accountType?: string): BankTransaction['status'] | undefined {
  const unified = row.unifiedStatus as string | null | undefined;
  const said = isCardRow(row, accountType) ? (row.status ?? unified) : (unified ?? row.status);
  // A returned ATM fee can come without one
  if (!said && row.type === 'REIMBURSEMENT') return 'posted';
  return STATUSES[said ?? ''];
}

const findParty = (row: WealthsimpleTransaction): string | undefined =>
  [
    row.spendMerchant,
    row.eTransferName,
    row.aftOriginatorName,
    row.billPayPayeeNickname,
    row.billPayCompanyName,
    row.p2pHandle,
    row.institutionName,
    row.counterPartyName,
  ]
    .map(toWords)
    .find(Boolean);

const DETAILS: Array<[field: string, name: string]> = [
  ['billPayCompanyName', 'Company'],
  ['aftTransactionType', 'Payment type'],
  ['strikePrice', 'Strike price'],
  ['contractType', 'Contract'],
  ['expiryDate', 'Expiry date'],
  ['grossDividendRate', 'Per share'],
  ['recordDate', 'Record date'],
  ['withholdingTaxAmount', 'Withholding tax'],
  ['fxRate', 'Exchange rate'],
  ['fees', 'Fees'],
  ['interestRate', 'Interest rate'],
  ['chequeNumber', 'Cheque number'],
  ['reference', 'Reference'],
  ['frequency', 'Frequency'],
];

/** What came in and what went out, with the signs of the account */
function readSecurities(row: WealthsimpleTransaction, kind: TransactionKind): BankTransaction['securities'] {
  const symbol = toWords(row.assetSymbol);
  if (!symbol) return undefined;
  const id = toWords(row.securityId);
  const type = row.type?.startsWith('CRYPTO') ? 'crypto' : row.type?.startsWith('OPTIONS') ? 'option' : 'other';
  const quantity = toDecimal(row.assetQuantity);
  const security = withoutGaps({
    type: type as 'crypto' | 'option' | 'other',
    id,
    symbol,
  });
  if (!quantity || quantity === '0') return [{ security }];
  const other = toWords(row.counterAssetSymbol);
  if (row.subType === 'SWAP_MARKET_ORDER' && other) {
    // The quantity is of what was bought. How much was given for it is not in the feed.
    return [
      { security },
      {
        security: { type: 'crypto', symbol: other },
        quantity: absolute(quantity),
      },
    ];
  }
  if (kind === 'sell') return [{ security, quantity: negate(absolute(quantity)) }];
  if (kind === 'buy') return [{ security, quantity: absolute(quantity) }];
  // A dividend only names its security. For the others the feed does not say which way it went.
  return [{ security }];
}

function readRow(row: WealthsimpleTransaction, accountType?: string): RowWithoutId | null {
  const status = findStatus(row, accountType);
  if (!status) return null;
  const { type, subType } = row;
  const kind = KINDS[`${type}:${subType}`] ?? KINDS[type ?? ''] ?? 'other';
  const id = getTransactionId(row);
  const listed = toDecimal(row.amount);
  // Wealthsimple lists a purchase of a security as positive
  const isOut = kind === 'buy' || (kind !== 'sell' && row.amountSign === 'negative');
  const amount = listed && (isOut ? negate(absolute(listed)) : absolute(listed));
  const currency = toWords(row.currency) ?? 'CAD';
  const swaps = subType === 'SWAP_MARKET_ORDER';
  const otherAmount = toDecimal(row.counterPartyCurrencyAmount);
  const otherCurrency = toWords(row.counterPartyCurrency);
  const party = findParty(row);
  const symbol = toWords(row.assetSymbol);
  const details = DETAILS.map(([field, name]) => ({
    name,
    value: toWords(row[field]),
  })).filter((detail): detail is { name: string; value: string } => detail.value !== undefined && detail.value !== '0');
  return withoutGaps({
    id,
    // The settled id of a card row is the pending one with another part at the end
    matchKeys: isCardRow(row, accountType)
      ? [...new Set(status === 'posted' ? [id.replace(/-[^-]+$/, ''), id] : [id])]
      : undefined,
    status,
    // A dividend is paid on its payable date
    date: (kind === 'dividend' && toWords(row.payableDate)?.slice(0, 10)) || convertToLocalDate(row.occurredAt),
    at: row.occurredAt ? new Date(row.occurredAt).toISOString() : undefined,
    kind,
    bankType: [type, subType].filter(Boolean).join(': ') || undefined,
    // One coin was changed for another, and no money moved
    amount: amount && amount !== '0' && !swaps ? { amount, currency } : undefined,
    original:
      amount && amount !== '0' && otherAmount && otherCurrency && otherCurrency !== currency
        ? {
            amount: isMinus(amount) ? negate(absolute(otherAmount)) : absolute(otherAmount),
            currency: otherCurrency,
          }
        : undefined,
    description: party ?? [spellOut(subType || type || 'Activity'), symbol].filter(Boolean).join(' '),
    party: party ? { name: party } : undefined,
    memo: toWords(row.p2pMessage),
    securities: readSecurities(row, kind),
    details: details.length > 0 ? details : undefined,
    raw: row,
  });
}

/** A dividend can be in the feed this long before the day it is paid */
const DAYS_UNTIL_PAID = 31;

/** The account as it was loaded. Each part throws what went wrong when it could not be loaded. */
export interface LoadedAccount {
  account: KnownAccount;
  /** The activity feed since a day, newest first */
  feed(from: string): Promise<WealthsimpleTransaction[]>;
  balance(): { currentBalance: number; currency: string };
  creditLimit?(): number | null;
  /** Left out for a card or a line of credit, which has none */
  balanceHistory?(from: string): Promise<BalancePoint[]>;
  positions(): Promise<Record<string, unknown>[] | PartialPositions>;
}

async function readBalances({ balance, creditLimit, balanceHistory }: LoadedAccount, from: string) {
  const { currentBalance, currency } = balance();
  const today = toDecimal(currentBalance);
  if (!balanceHistory) return balanceToday(today, toDecimal(creditLimit?.()), currency);
  try {
    const history = await balanceHistory(from);
    return balancesByMonth(
      history.map(({ date, amount }) => ({ date, amount: toDecimal(amount) })),
      currency,
    );
  } catch (error) {
    debugLog('[Wealthsimple] Balance history unavailable:', (error as Error).message);
    return balanceToday(today, undefined, currency);
  }
}

const SECURITY_TYPES: Record<string, Security['type']> = {
  BOND: 'bond',
  CRYPTOCURRENCY: 'crypto',
  EQUITY: 'stock',
  EXCHANGE_TRADED_FUND: 'etf',
  MUTUAL_FUND: 'fund',
  OPTION: 'option',
};

const isCash = ({ security }: WealthsimplePosition): boolean => security?.securityType === 'CURRENCY';

function readPosition(position: WealthsimplePosition): Position | null {
  const { security, quantity, averagePrice, totalValue } = position;
  if (security && isCash(position)) {
    const currency = getCurrency(position) ?? toWords(security.stock?.symbol) ?? 'CAD';
    const amount = toDecimal(position.cashBalance ?? quantity);
    return amount ? cashPosition(currency, amount) : null;
  }
  const count = toDecimal(quantity);
  const isShort = position.positionDirection === 'SHORT';
  const withSign = (value: unknown): Decimal | undefined => {
    const amount = toDecimal(value);
    return amount && isShort ? negate(absolute(amount)) : amount;
  };
  const currency = toWords(totalValue?.currency) ?? toWords(security?.currency);
  return toPosition({
    type: SECURITY_TYPES[security?.securityType?.toUpperCase() ?? ''],
    id: security?.id,
    symbol: security?.optionDetails?.osiSymbol ?? security?.stock?.symbol,
    name: security?.stock?.name ?? position.name,
    market: security?.stock?.primaryExchange,
    quantity: withSign(count),
    currency,
    // It can be in another currency than the value
    averageCost:
      averagePrice?.currency === undefined || averagePrice.currency === currency ? averagePrice?.amount : undefined,
    value: withSign(totalValue?.amount),
  });
}

/**
 * An empty list of securities is only believed when the cash is all there is
 * @returns null when the list is not whole. Cash is always listed, also when there is none.
 */
async function readPositions({ balance, positions }: LoadedAccount) {
  const found = await positions();
  const total = toDecimal(balance().currentBalance);
  if (Array.isArray(found)) {
    const listed = found as WealthsimplePosition[];
    return listed.some(isCash) ? listed.map(readPosition) : null;
  }
  if (found.error) return null;
  const cash = found.positions.map((position) => readPosition(position as WealthsimplePosition));
  const held = cash.filter((position) => position && position.quantity !== '0');
  if (held.length === 0) return total === '0' ? [] : null;
  return held.length === 1 && held[0]?.quantity === total ? held : null;
}

/** @param last4 - Of a card */
export function describeAccount(
  account: Partial<KnownAccount>,
  accountId: string,
  displayName: string,
  last4?: string | null,
): BankAccount {
  const bankType = account.type ?? '';
  const { subtype } = getMonarchAccountTypeMapping(bankType) ?? {};
  return withoutGaps({
    institution: 'wealthsimple',
    number: accountId,
    name: toWords(account.nickname) ?? displayName,
    type: subtype ? (TYPES[subtype] ?? ('investment' as const)) : ('other' as const),
    bankType: toWords(bankType),
    plan: PLANS.exec(bankType)?.[1].toLowerCase(),
    currency: account.currency ?? 'CAD',
    last4: toWords(last4),
    opened: /^\d{4}-\d{2}-\d{2}/.exec(account.createdAt ?? '')?.[0],
  });
}

/** @param from - The 1st of a month */
export async function toFacts(loaded: LoadedAccount, from: string): Promise<AccountFacts> {
  const { type } = loaded.account;
  const [feed, balances, holdings] = await Promise.all([
    loaded.feed(formatDaysBeforeDate(from, DAYS_UNTIL_PAID)),
    readBalances(loaded, from),
    isInvestmentType(type) ? readHoldings(async () => readPositions(loaded)) : undefined,
  ]);
  const skipped: SkippedRow[] = [];
  const rows: RowWithoutId[] = [];
  for (const row of feed) {
    const read = readRow(row, type);
    if (read?.date && read.date < from) continue;
    if (read?.date) rows.push(read);
    else if (read) skipped.push(withoutGaps({ description: read.description, reason: 'It has no date.' }));
  }
  const firstMonth = from.slice(0, 7);
  return {
    from: firstMonth,
    complete: true,
    transactions: await withIds(rows),
    // The feed goes by the day of the account, which can be earlier than the first month
    balances: balances.filter(
      ({ period }) => period >= firstMonth && period.slice(0, 7) <= getTodayLocal().slice(0, 7),
    ),
    holdings,
    skipped,
  };
}

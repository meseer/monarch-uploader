/**
 * What Wealthsimple tells of a transaction only when asked: the exact foreign
 * amount of a card purchase, the bank of a transfer, how an order was filled.
 *
 * @module integrations/wealthsimple/source/details
 */

import { mapInParallel } from '../../../core/parallel';
import { isCashLikeType } from '../accountTypes';
import type { DetailsRequest, TransactionDetails } from '../types';
import wealthsimpleApi from './api';
import type { WealthsimpleTransaction } from './transactions';

type OnProgress = DetailsRequest['onProgress'];

const ORDERS = new Set([
  'MANAGED_BUY',
  'DIY_BUY',
  'MANAGED_SELL',
  'DIY_SELL',
  'OPTIONS_BUY',
  'OPTIONS_SELL',
  'OPTIONS_ASSIGN',
  'CRYPTO_BUY',
  'CRYPTO_SELL',
]);
const EXPIRIES = new Set(['OPTIONS_SHORT_EXPIRY', 'OPTIONS_ASSIGN']);
/** Cash, which has no name to ask for */
const CASH_SECURITIES = new Set(['sec-s-cad', 'sec-s-usd']);

/** Ask for the details of each, a few at a time, and say how far it is */
async function loadEach<T>(
  items: readonly T[],
  label: string,
  onProgress: OnProgress,
  load: (item: T) => Promise<void>,
): Promise<void> {
  await mapInParallel(items, async (item, index) => {
    onProgress?.(`${label} (${index + 1}/${items.length})`);
    await load(item);
  });
}

const listIds = (
  rows: WealthsimpleTransaction[],
  matches: (row: WealthsimpleTransaction) => boolean,
  startsWith = '',
): string[] =>
  rows.flatMap((row) => {
    const id = row.externalCanonicalId;
    return id && id.startsWith(startsWith) && matches(row) ? [id] : [];
  });

const INTENT = 'funding_intent-';
const isInternalTransfer = ({ type, subType }: WealthsimpleTransaction): boolean =>
  type === 'INTERNAL_TRANSFER' && (subType === 'SOURCE' || subType === 'DESTINATION');
const isEft = ({ subType }: WealthsimpleTransaction): boolean => subType === 'EFT' || subType === 'EFT_RECURRING';

/**
 * Purchases of a credit card, pending ones too: many foreign ones have the
 * original amount before they settle. `FetchSpendTransactions` answers 403 for
 * these accounts, and does not have the amount before rounding.
 */
async function loadCardPurchases(
  rows: WealthsimpleTransaction[],
  details: TransactionDetails,
  onProgress: OnProgress,
): Promise<void> {
  const ids = listIds(rows, ({ subType }) => subType === 'PURCHASE');
  await loadEach(ids, 'Card activity details', onProgress, async (id) => {
    const activity = await wealthsimpleApi.fetchCreditCardActivity(id);
    if (activity) details.set(`spend:${id}`, activity);
  });
}

async function loadTransfers(
  rows: WealthsimpleTransaction[],
  details: TransactionDetails,
  onProgress: OnProgress,
): Promise<void> {
  await loadEach(listIds(rows, isInternalTransfer, INTENT), 'Internal transfers', onProgress, async (id) => {
    const transfer = await wealthsimpleApi.fetchInternalTransfer(id);
    if (transfer) details.set(id, transfer);
  });
  await loadEach(listIds(rows, isEft, INTENT), 'EFT transfers', onProgress, async (id) => {
    const transfer = await wealthsimpleApi.fetchFundsTransfer(id);
    if (transfer) details.set(id, transfer);
  });
}

/** Purchases with the prepaid card. It has nothing on the newer `PREPAID_CARD` ones. */
async function loadSpending(accountId: string, ids: string[], details: TransactionDetails): Promise<void> {
  if (ids.length === 0) return;
  const spending = await wealthsimpleApi.fetchSpendTransactions(accountId, ids);
  for (const [id, one] of spending) details.set(`spend:${id}`, one);
}

async function loadCash(
  accountId: string,
  rows: WealthsimpleTransaction[],
  details: TransactionDetails,
  onProgress: OnProgress,
): Promise<void> {
  const loadStatus = async (id: string): Promise<void> => {
    const status = await wealthsimpleApi.fetchFundingIntentStatusSummary(id);
    if (status) details.set(`status-summary:${id}`, status);
  };
  const eTransfers = listIds(rows, ({ subType }) => subType === 'E_TRANSFER', INTENT);
  if (eTransfers.length > 0) {
    // Since March 2026 the memo is in the status, and this is for older ones
    for (const [id, intent] of await wealthsimpleApi.fetchFundingIntents(eTransfers)) details.set(id, intent);
  }
  await loadEach(eTransfers, 'E-transfer annotations', onProgress, loadStatus);
  const isBill = ({ type, subType }: WealthsimpleTransaction) => type === 'WITHDRAWAL' && subType === 'BILL_PAY';
  await loadEach(listIds(rows, isBill, INTENT), 'Bill payment annotations', onProgress, loadStatus);
  await loadTransfers(rows, details, onProgress);
  await loadSpending(accountId, [...new Set(listIds(rows, ({ type }) => type === 'SPEND'))], details);
}

/** Each kind of order has its own request, and the marker tells the answers apart */
async function loadOrder(row: WealthsimpleTransaction, details: TransactionDetails): Promise<void> {
  const id = row.externalCanonicalId as string;
  const isOfOrdersService = id.startsWith('order-');
  if (isOfOrdersService && row.type?.startsWith('MANAGED_')) {
    const activity = await wealthsimpleApi.fetchActivityByOrdersServiceOrderId(row.accountId as string, id);
    if (activity) details.set(id, { ...(activity as object), isManagedOrderData: true });
  } else if (isOfOrdersService && row.type?.startsWith('CRYPTO_')) {
    const order = await wealthsimpleApi.fetchCryptoOrder(id);
    if (order) details.set(id, { ...(order as object), isCryptoOrderData: true });
  } else {
    const order = await wealthsimpleApi.fetchExtendedOrder(id);
    if (order) details.set(id, order);
  }
}

async function loadCorporateAction(id: string, details: TransactionDetails): Promise<void> {
  const activities = await wealthsimpleApi.fetchCorporateActionChildActivities(id);
  if (activities && activities.length > 0) details.set(id, activities);
}

/** An option that ran out, with the names of what was delivered for it */
async function loadExpiry(id: string, details: TransactionDetails): Promise<void> {
  const expiryDetail = await wealthsimpleApi.fetchShortOptionPositionExpiryDetail(id);
  if (!expiryDetail) return;
  const securityCache = new Map<string, unknown>();
  const { deliverables } = expiryDetail as { deliverables?: Array<{ securityId?: string }> };
  for (const { securityId } of Array.isArray(deliverables) ? deliverables : []) {
    if (!securityId || CASH_SECURITIES.has(securityId)) continue;
    const security = await wealthsimpleApi.fetchSecurity(securityId);
    if (security) securityCache.set(securityId, security);
  }
  details.set(id, { expiryDetail, securityCache });
}

async function loadInvestments(
  rows: WealthsimpleTransaction[],
  details: TransactionDetails,
  onProgress: OnProgress,
): Promise<void> {
  await loadTransfers(rows, details, onProgress);
  const orders = rows.filter(({ type, externalCanonicalId }) => ORDERS.has(type ?? '') && externalCanonicalId);
  await loadEach(orders, 'Order details', onProgress, (row) => loadOrder(row, details));
  const actions = rows.flatMap(({ type, canonicalId }) =>
    type === 'CORPORATE_ACTION' && canonicalId ? [canonicalId] : [],
  );
  await loadEach(actions, 'Corporate actions', onProgress, (id) => loadCorporateAction(id, details));
  const expiries = listIds(rows, ({ type }) => EXPIRIES.has(type ?? ''));
  await loadEach(expiries, 'Option expiries', onProgress, (id) => loadExpiry(id, details));
}

/** What a transaction has once it has settled. Transfers have nothing new then. */
async function loadSettled(
  row: WealthsimpleTransaction,
  accountType: string | undefined,
  details: TransactionDetails,
): Promise<void> {
  const { type, externalCanonicalId: id, canonicalId, accountId } = row;
  if (!type) return;
  if (accountType === 'CREDIT_CARD' && row.subType === 'PURCHASE') await loadCardPurchases([row], details, undefined);
  else if (type === 'SPEND' && id && accountId) await loadSpending(accountId, [id], details);

  if (id && EXPIRIES.has(type)) await loadExpiry(id, details);
  else if (id && ORDERS.has(type)) await loadOrder(row, details);
  if (type === 'CORPORATE_ACTION' && canonicalId) await loadCorporateAction(canonicalId, details);
}

export async function loadDetails(
  { id, type }: { id: string; type?: string },
  { rows, haveSettled = false, onProgress }: DetailsRequest,
): Promise<TransactionDetails> {
  const details: TransactionDetails = new Map();
  if (haveSettled) for (const row of rows) await loadSettled(row, type, details);
  else if (isCashLikeType(type)) await loadCash(id, rows, details, onProgress);
  else if (type === 'CREDIT_CARD') await loadCardPurchases(rows, details, onProgress);
  else if (type !== 'PORTFOLIO_LINE_OF_CREDIT') await loadInvestments(rows, details, onProgress);
  return details;
}

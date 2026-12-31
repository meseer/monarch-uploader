/**
 * Shapes of the TD WebBroker REST API (`/waw/brk/wb/services/rest`), as far as
 * the integration reads them. Fields not observed in discovery are optional.
 *
 * @module integrations/tdwebbroker/source/types
 */

/** An amount in one currency. */
export interface TdMoney {
  currency?: string;
  amount?: number;
}

/** An account (one currency side of an account number) from `/v2/accountsV2`. */
export interface TdRawAccount {
  /** Opaque API id (path parameter of the account endpoints) */
  id: string;
  groupId?: string;
  /** Printed account number: group number + currency suffix */
  number: string;
  groupNumber?: string;
  type?: { name?: string; acctType?: string };
  status?: string;
  nickName?: string;
  description?: string;
  currency?: string;
  accountPlatform?: string;
  [key: string]: unknown;
}

/** Live balances from `details?filter=HOLDINGS_BALANCES`. */
export interface TdHoldingsBalances {
  realTimeCashBalance?: number;
  realTimeSecurityMarketValue?: number;
  realTimeTotalMarketValue?: number;
  realTimeAsOfDate?: string;
  [key: string]: unknown;
}

/** One row of the activity search. */
export interface TdActivityRecord {
  tradeDate?: string;
  settlementDate?: string;
  effectiveDate?: string;
  description?: string;
  securityNumber?: string;
  symbol?: string;
  quantity?: number;
  price?: number;
  commission?: number;
  netAmount?: number;
  action?: string;
  [key: string]: unknown;
}

/** One order inside an `orderTerms` entry of `/v3/orders`. */
export interface TdRawOrder {
  id?: string;
  orderNumber?: string;
  quantity?: number;
  security?: { type?: string; symbol?: string; displayTicker?: string; market?: string; description?: string };
  extendedTerms?: {
    orderAction?: string;
    orderType?: string;
    limitPrice?: number;
    remainingQuantity?: number;
    averageFillPrice?: number;
  };
  orderEstimate?: { principalValue?: number; total?: number; commission?: number };
  orderStatus?: string;
  details?: { orderCurrency?: string; totalFilledQuantity?: number; lastUpdatedTimestamp?: string };
  [key: string]: unknown;
}

/** One `orderTerms` entry of `/v3/orders`. */
export interface TdOrderTerm {
  accountInfo?: { accountId?: string; accountNumber?: string; currency?: string };
  order?: TdRawOrder[];
  orderSubmissionDate?: string;
  [key: string]: unknown;
}

/** Body of `details?filter=HOLDINGS_BALANCES`. */
export interface TdDetailsResponse {
  currency?: string;
  cashBalance?: number;
  additionalDetails?: { HOLDINGS_BALANCES?: TdHoldingsBalances };
}

/** Body of the activity search. */
export interface TdActivityResponse {
  records?: TdActivityRecord[];
  pagination?: { restartToken?: string; total?: number };
}

/** Body of `/v3/orders`. */
export interface TdOrdersResponse {
  orderTerms?: TdOrderTerm[];
}

/** Body of the positions endpoint. */
export interface TdPositionsResponse {
  records?: Record<string, unknown>[];
  accountDetails?: TdDetailsResponse;
}

/** Body of the performance chart endpoint. */
export interface TdChartResponse {
  currency?: string;
  startDate?: string;
  balanceTrendChart?: { DOLLAR_PORTFOLIO?: TdBalanceTrendPoint[] };
}

/** An exchange-rate entry of `/v1/fx/rates` (grouped under a source key). */
export interface TdFxEntry {
  pair?: { from?: string; to?: string };
  from?: string;
  to?: string;
  rate?: number;
}

/** One point of the performance chart's balance trend. */
export interface TdBalanceTrendPoint {
  date?: string;
  marketChange?: number;
  [key: string]: unknown;
}

/** An account as the integration uses it. */
export interface TdAccount {
  /** Stable key: the printed account number (group number + currency suffix) */
  accountId: string;
  /** Opaque API id, held in memory for requests; never stored */
  apiId: string;
  groupNumber: string;
  currency: string;
  /** TD account type code (e.g. `SDRSP`) */
  typeCode: string;
  status: string;
  nickname: string;
  displayName: string;
}

/** An open order flattened with its account and submission date. */
export interface TdOpenOrder extends TdRawOrder {
  accountNumber: string;
  orderSubmissionDate?: string;
}

/** Positions of one account, plus its cash. */
export interface TdPositionsSnapshot {
  currency: string;
  records: Record<string, unknown>[];
  /** False when TD sent no list, which is not the same as an empty one */
  isListed: boolean;
  cashBalance: number | null;
}

/** Chart points and the rate that converts them to CAD, for balance history. */
export interface TrendMetadata {
  trendPoints: TdBalanceTrendPoint[];
  trendRate: number;
}

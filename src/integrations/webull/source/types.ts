/**
 * Type definitions for the Webull Canada integration.
 *
 * @module integrations/webull/source/types
 */

/** Raw account item from `/api/trading/v1/global/tradetab/display`. */
export interface WebullRawAccount {
  secAccountId?: string | number;
  accountId?: string;
  accountNumber?: string;
  accountType?: string;
  customerType?: string;
  brokerName?: string;
  status?: string;
}

/** Raw response from `/api/trading/v1/global/tradetab/display`. */
export interface WebullTradeTabResponse {
  display?: boolean;
  accountList?: WebullRawAccount[];
  extAccountList?: WebullRawAccount[];
}

/** Normalized Webull Canada account. */
export interface WebullAccount extends Record<string, unknown> {
  /** Printed 10-digit account number (stable key). */
  accountId: string;
  /** 18-digit numeric secAccountId kept as a string to preserve 64-bit precision. */
  secAccountId: string;
  /** Product type code, e.g. CASH, MARGIN, RRSP, TFSA. */
  customerType: string;
  /** Account type, e.g. CASH, MARGIN. */
  accountType: string;
  /** Account status, e.g. audit_success. */
  status: string;
  /** Display name shown in the uploader and suggested for Monarch. */
  displayName: string;
  /** Account balance currency (always CAD for Webull Canada totals). */
  currency: 'CAD';
}

/** Per-currency cash and market value breakdown from `assets/summary`. */
export interface WebullCurrencyCapital {
  currency?: string;
  buyingPower?: string | number;
  marketValue?: string | number;
  totalCash?: string | number;
  netLiquidationValue?: string | number;
}

/** Top-level capital summary from `assets/summary` (in CAD). */
export interface WebullCapital {
  accountType?: string;
  customerType?: string;
  currency?: string;
  netLiquidationValue?: string | number;
  totalMarketValue?: string | number;
  totalCash?: string | number;
  todayProfitLoss?: string | number;
  unrealizedProfitLoss?: string | number;
  currencyCapital?: WebullCurrencyCapital[];
}

/** Ticker metadata nested inside positions and orders. */
export interface WebullTicker {
  tickerId?: string | number;
  symbol?: string;
  disSymbol?: string;
  name?: string;
  tinyName?: string;
  currencyCode?: string;
  regionCode?: string;
  disExchangeCode?: string;
  exchangeCode?: string;
  template?: string;
}

/** Raw position entry from `assets/summary`. */
export interface WebullRawPosition {
  id?: string;
  currency?: string;
  tickerType?: string;
  quantity?: string | number;
  costPrice?: string | number;
  totalCost?: string | number;
  lastPrice?: string | number;
  marketValue?: string | number;
  symbol?: string;
  ticker?: WebullTicker;
  items?: Array<{
    id?: string;
    ticker?: WebullTicker;
    tickerId?: string | number;
    symbol?: string;
    currency?: string;
    quantity?: string | number;
    costPrice?: string | number;
    totalCost?: string | number;
    lastPrice?: string | number;
    marketValue?: string | number;
  }>;
}

/** Raw response from `/api/trading/v1/assets/summary`. */
export interface WebullAssetsSummaryResponse {
  capital?: WebullCapital;
  positions?: WebullRawPosition[];
}

/** Raw order leg item from `/api/trading/v1/order/list`. */
export interface WebullRawOrderItem {
  id?: string;
  orderType?: string;
  action?: string;
  status?: string;
  statusCode?: string;
  statusName?: string;
  ticker?: WebullTicker;
  totalQuantity?: string | number;
  filledQuantity?: string | number;
  avgFilledPrice?: string | number;
  lmtPrice?: string | number;
  filledAmount?: string | number;
  fee?: string | number;
  filledTime?: string;
  filledTime0?: number;
  createTime?: string;
  createTime0?: number;
  updateTime?: string;
  updateTime0?: number;
}

/** Top-level order group from `/api/trading/v1/order/list`. */
export interface WebullRawOrderGroup {
  id?: string;
  securityType?: string;
  items?: WebullRawOrderItem[];
}

/** Raw funding transfer entry from `/api/trading/v1/funding/transfer/list`. */
export interface WebullRawFundingTransfer {
  id?: string | number;
  transferId?: string | number;
  direction?: string;
  type?: string;
  transferType?: string;
  status?: string;
  amount?: string | number;
  currency?: string;
  fee?: string | number;
  createTime?: string | number;
  createTime0?: number;
  finishTime?: string | number;
  finishTime0?: number;
  updateTime?: string | number;
  updateTime0?: number;
}

/** Raw statement list entry from `/api/trading/v1/statement/listStatement`. */
export interface WebullRawStatementItem {
  id?: string;
  accountId?: string;
  date?: string;
  showName?: string;
  fileType?: string;
  byteSize?: number;
}

/** Response from `/api/trading/v1/statement/listStatement`. */
export interface WebullStatementListResponse {
  data?: WebullRawStatementItem[];
  pagination?: {
    pageNo?: number;
    pageSize?: number;
    totalPage?: number;
    totalRecord?: number;
  };
}

/** Response from `/api/trading/v1/statement/queryStatementFile`. */
export interface WebullStatementFileResponse {
  id?: string;
  path?: string;
}

/** One activity row extracted from a Webull Canada monthly PDF statement. */
export interface WebullStatementActivity {
  tradeDate: string;
  settlementDate: string;
  activity: string;
  description: string;
  quantity: number;
  price: number;
  /** Signed amount in the native currency of the activity (negative = debit, positive = credit). */
  amount: number;
  currency: 'CAD' | 'USD';
}

/** Parsed summary and activities from one Webull Canada monthly PDF statement. */
export interface WebullParsedStatement {
  format: 'legacy' | 'redesigned';
  /** Statement period end date (`YYYY-MM-DD`). */
  periodEndDate: string;
  /** Currency covered by this PDF (`MULTI` for redesigned unified statements). */
  currency: 'CAD' | 'USD' | 'MULTI';
  /** Consolidated account total in CAD when available directly on this PDF. */
  totalValueCad: number | null;
  /** Single-currency total in `currency` for legacy PDFs. */
  totalValueNative: number | null;
  /** Month-end exchange rate: 1 USD = X CAD. */
  fxRateUsdToCad: number | null;
  activities: WebullStatementActivity[];
}

/** A real balance as of end of `date` (previous sync baseline or monthly statement checkpoint). */
export interface BalanceBaseline {
  date: string;
  amount: number;
}

/** Positions + per-currency cash snapshot from `assets/summary`. */
export interface WebullPositionsSnapshot {
  positions: WebullRawPosition[];
  currencyCapital: WebullCurrencyCapital[];
  /** False when Webull left out one of the two lists, which is not the same as an empty one */
  isWhole: boolean;
}

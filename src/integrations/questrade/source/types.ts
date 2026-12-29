/** Raw shapes of the Questrade API, limited to the fields the uploader reads. */

export interface QuestradeMoney {
  currencyCode?: string;
  amount?: number | string | null;
}

/** An account; `key` is the UUID every other endpoint takes. */
export interface QuestradeRawAccount {
  key: string;
  name?: string;
  nickname?: string;
  number?: string;
  createdOn?: string;
  [field: string]: unknown;
}

/** An account as the uploader passes it around. */
export interface QuestradeAccount extends QuestradeRawAccount {
  accountId: string;
  displayName: string;
}

/** What an account is worth and its cash. `combined` is all of it converted to each currency. */
export interface QuestradeBalances {
  totalEquity?: { combined?: QuestradeMoney[] };
  cash?: Record<string, QuestradeMoney[] | undefined>;
}

export interface QuestradePosition extends Record<string, unknown> {
  securityUuid?: string;
  openQuantity?: number;
  averagePrice?: number;
  marketValue?: number | QuestradeMoney;
  security?: { symbol?: string; displayName?: string; currency?: string };
}

export interface QuestradeOrder {
  orderUuid: string;
  status?: string;
  action?: string;
  updatedDateTime?: string;
  filledQuantity?: number;
  averageFilledPrice?: number;
  totalFees?: number;
  orderStatement?: string;
  security?: { symbol?: string; displayName?: string; currency?: string };
}

/** An activity row. The list returns most fields; details add the rest. */
export interface QuestradeActivity {
  transactionUuid?: string;
  transactionUrl?: string;
  transactionDate?: string;
  transactionType?: string;
  action?: string;
  symbol?: string;
  description?: string;
  net?: QuestradeMoney;
  price?: QuestradeMoney;
  quantity?: number;
  /** Details only */
  settlementDate?: string;
  /** Details only */
  commission?: number;
  /** Details only: the CAD side of a currency conversion */
  fx?: { baseCurrency?: QuestradeMoney; averageRate?: number };
}

/** End-of-day equity in CAD; the current day is not in the history. */
export interface QuestradeEquityPoint {
  date?: string;
  totalEquity?: number;
}

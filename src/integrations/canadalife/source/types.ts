/**
 * Canada Life API types.
 *
 * @module integrations/canadalife/source/types
 */

/** A savings plan as the member portal returns it (`plansList[]`) */
export interface CanadaLifePlan {
  EnglishShortName: string;
  LongNameEnglish?: string;
  /** Encoded plan ID, used as the account ID */
  agreementId: string;
  EnrollmentDate?: string;
  [key: string]: unknown;
}

/** A plan with the fields the generic UI and orchestrator read */
export interface CanadaLifeAccount extends CanadaLifePlan {
  accountId: string;
  displayName: string;
}

/**
 * One activity row.
 *
 * Transaction IDs are hashes of these exact field names and values, so none of
 * them may be renamed or reformatted before hashing.
 */
export interface CanadaLifeActivity {
  InvestmentVehicleAndAccountLongName?: string;
  IsStockFund?: boolean;
  Date?: string;
  Activity?: string;
  Amount?: number;
  InterestRateOrUnitPrice?: number | null;
  Units?: number | null;
  [key: string]: unknown;
}

/** Plan value and activities over a date range */
export interface ActivityReport {
  openingBalance: number;
  closingBalance: number;
  activities: CanadaLifeActivity[];
}

/** The balance of one day */
export interface DailyBalance {
  date: string;
  amount: number;
}

/** The sponsor (employer) the login is currently on */
export interface SponsorInfo {
  /** Encoded participant ID the plan list is requested with; null without savings plans */
  adminSystemId: string | null;
  sponsorName: string;
  isMultiSponsor: boolean;
  hasSavingsPlans: boolean;
}

/** Options accepted by `makeAuraApiCall` */
export interface AuraApiCallOptions {
  /** Marks the one retry after the page refreshed its token */
  isRetry?: boolean;
  signal?: AbortSignal;
}

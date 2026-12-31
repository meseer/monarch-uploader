/** Shared shapes for the iA Financial Group integration. */

import type { InvalidSourceTransaction } from '../../types';

/** A retirement contract as listed by the portal. */
export interface IaContract {
  /** Contract number (`noParticipant` in portal URLs) */
  no: string;
  /** Contract type code (`codeTypeCotisant`, e.g. `PART`) */
  type: string;
  /** Plan label shown by the portal (localized, e.g. `RRSP` / `REER`) */
  label: string;
}

/** One contribution type (sub-account) balance from the balance page. */
export interface IaSubBalance {
  /** Language-independent key (`regular`, `employer`, …) */
  subKey: string;
  /** Label as shown by the portal (localized) */
  subLabel: string;
  balance: number;
}

/** Parsed balance page. */
export interface IaBalancePage {
  /** Contract total */
  total: number;
  /** Balance per contribution type; empty when the portal shows no split */
  subBalances: IaSubBalance[];
}

/** An account as exposed to the generic UI: one contract + contribution type. */
export interface IaAccount extends Record<string, unknown> {
  /** `{no}-{type}-{subKey}` */
  accountId: string;
  displayName: string;
  no: string;
  type: string;
  contractLabel: string;
  subKey: string;
  subLabel: string;
}

/** Parts of an `IaAccount.accountId`. */
export interface IaAccountRef {
  no: string;
  type: string;
  subKey: string;
}

/** One validated row of the transactions export. */
export interface IaTransactionRow {
  /** Transaction date, `YYYY-MM-DD` */
  date: string;
  /** Localized transaction type label */
  typeLabel: string;
  /** Amount in dollars, as reported (positive in every observed row) */
  amount: number;
  /** Localized contribution-type label */
  accountLabel: string;
  /** Language-independent contribution-type key */
  subKey: string;
  /** Unit value in dollars; 0 on cash rows */
  unitValue: number;
  /** Localized investment option (fund) name */
  option: string;
  /** Number of units; 0 on cash rows */
  units: number;
}

/** The rows of an export, and those that could not be read */
export interface IaExport {
  rows: IaTransactionRow[];
  invalid: InvalidSourceTransaction[];
}

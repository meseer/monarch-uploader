/**
 * What PC Financial says
 */

export type PcFinancialAccountType = 'credit' | 'depository';

export interface PcFinancialAccount extends Record<string, unknown> {
  accountId: string;
  accountType: PcFinancialAccountType;
  accountSubtype: 'credit_card' | 'checking';
  productType: string;
  productCode: string;
  maskedCardNumber?: string;
  endingIn?: string;
  dateOpened?: string;
  displayName: string;
}

export interface PcFinancialTransaction extends Record<string, unknown> {
  accountId: string;
  transactionId: string;
  postedDate: string;
  transactionTimestamp?: string;
  debitCredit: 'DEBIT' | 'CREDIT';
  currencyCode: string;
  merchantName?: string;
  description?: string;
  merchantCategoryCode?: string;
  merchantCategoryGroupCode?: string;
  merchantCategoryGroupLabel?: string;
  signedFinalAmount: number;
}

/**
 * A pending (authorized, not yet posted) transaction from
 * `/authorized-transactions`, normalized to the posted shape.
 *
 * `transactionId` holds the `authorizationCode`; `transactionTimestamp` and
 * `authorizedTimestamp` hold the authorization time in UTC; `postedDate` holds
 * its UTC date.
 */
export interface PcFinancialPendingTransaction extends PcFinancialTransaction {
  authorizationCode: string;
  authorizedTimestamp: string;
  isPending: true;
}

/**
 * What Neo says
 */

export type NeoAccountType = 'credit' | 'depository';

export interface NeoAccount extends Record<string, unknown> {
  accountId: string;
  accountType: NeoAccountType;
  accountSubtype: 'credit_card' | 'checking' | 'savings';
  category: string;
  productName: string;
  displayName: string;
}

export interface NeoTransaction extends Record<string, unknown> {
  id: string;
  description: string;
  type: 'CREDIT' | 'DEBIT';
  status: string;
  amountCents: number;
  authorizationProcessedAt?: string;
  completedAt?: string | null;
}

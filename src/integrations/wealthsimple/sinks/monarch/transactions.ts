/**
 * Wealthsimple Transaction Service
 * Handles transaction fetching, filtering, and processing for different account types
 *
 * This is the main entry point that re-exports all transaction functions.
 * Processing is split across files:
 * - transactionsHelpers.ts: Shared utility functions
 * - transactionsInvestment.ts: Investment account processing
 * - transactionsReconciliation.ts: Pending transaction reconciliation
 * - transactions.ts (this file): Credit card, cash, LOC processing + routing
 */

import { debugLog } from '../../../../core/utils';
import { getForeignCurrencyTag } from '../../../../core/currency';
import { isCashLikeType } from '../../accountTypes';
import { showManualTransactionCategorization } from '../../../../ui/components/categorySelector';
import toast from '../../../../ui/toast';
import {
  applyTransactionRule,
  CASH_TRANSACTION_RULES,
  formatOriginalStatement,
  getAccountNameById,
  getTransactionId,
} from './transactionRules';

// Import from sub-modules (used locally and re-exported)
import {
  processCreditCardTransaction,
  filterSyncableTransactions,
  resolveCategoriesForTransactions,
  type ProcessedTransaction,
} from './transactionsHelpers';

import { processInvestmentTransactions } from './transactionsInvestment';

import { isAlreadyUploaded } from './transactionIdMatching';

import {
  reconcilePendingTransactions,
  reconcileWealthsimpleFetchedPending,
  formatReconciliationMessage,
} from './transactionsReconciliation';

// Re-export investment processing
export { processInvestmentTransactions };

// Re-export reconciliation
export { reconcilePendingTransactions, reconcileWealthsimpleFetchedPending, formatReconciliationMessage };

import type { ConsolidatedAccountBase, ReadDetails } from '../../types';
import { convertToLocalDate, isPrepaidCardSpend, type WealthsimpleTransaction } from '../../source/transactions';

// ── Types ────────────────────────────────────────────────────────────────────

/**
 * Alias for the shared ConsolidatedAccountBase type from src/types/wealthsimple.ts.
 * Eliminates the former local duplicate of ConsolidatedAccount and WealthsimpleAccountData.
 */
type ConsolidatedAccount = ConsolidatedAccountBase;

interface ProcessOptions {
  rawTransactions: WealthsimpleTransaction[];
  uploadedTransactionIds?: Set<string>;
  onProgress?: (message: string) => void;
  readDetails: ReadDetails;
  skipCategorization?: boolean;
}

interface ManualCategorizationResult {
  merchant: string;
  category: { name: string };
}

interface LocRuleResult {
  merchant: string;
  originalStatement: string;
  category: string;
  ruleId: string;
}

// ── Helper functions ─────────────────────────────────────────────────────────

/**
 * Check if a transaction is an ATM fee reimbursement
 * These transactions may have null status fields but should always be synced
 */
function isAtmReimbursementTransaction(transaction: WealthsimpleTransaction): boolean {
  return transaction.type === 'REIMBURSEMENT' && transaction.subType === 'ATM';
}

/**
 * Filter CASH account transactions based on status
 * Different transaction types use different status fields:
 *
 * Regular CASH transactions (e-transfers, etc.):
 * - Use unifiedStatus field
 * - COMPLETED: Sync as normal
 * - IN_PROGRESS / PENDING: Sync with "Pending" tag
 * - Other: Exclude
 *
 * Prepaid card purchases (SPEND/PREPAID and PREPAID_CARD/PURCHASE):
 * - Use status field (like credit cards)
 * - 'settled': Sync as normal
 * - 'authorized': Sync with "Pending" tag
 * - Other: Exclude (rejected/cancelled)
 *
 * ATM fee reimbursements (REIMBURSEMENT/ATM):
 * - Always sync regardless of status (status may be null)
 */
function filterCashSyncableTransactions(
  transactions: WealthsimpleTransaction[],
  includePending = true,
): WealthsimpleTransaction[] {
  return transactions.filter((transaction) => {
    // ATM reimbursements always sync (status may be null)
    if (isAtmReimbursementTransaction(transaction)) {
      return true;
    }

    // SPEND/PREPAID uses 'status' field (like credit cards)
    if (isPrepaidCardSpend(transaction)) {
      const status = transaction.status;
      if (status === 'settled') return true;
      if (includePending && status === 'authorized') return true;
      return false;
    }

    // Regular CASH transactions use 'unifiedStatus' field
    const status = (transaction as Record<string, unknown>).unifiedStatus as string | null | undefined;
    if (status === 'COMPLETED') return true;
    if (includePending && (status === 'IN_PROGRESS' || status === 'PENDING')) return true;
    return false;
  });
}

/**
 * Process a CASH account transaction using the rules engine
 */
function processCashTransaction(
  transaction: WealthsimpleTransaction,
  enrichmentMap: Map<string, unknown> | null = null,
): ProcessedTransaction {
  const ruleResult = applyTransactionRule(transaction, enrichmentMap);

  const isNegative = transaction.amountSign === 'negative';
  const finalAmount = isNegative ? -Math.abs(transaction.amount ?? 0) : Math.abs(transaction.amount ?? 0);
  const transactionId = getTransactionId(transaction);
  const uStatus = (transaction as Record<string, unknown>).unifiedStatus as string | null | undefined;

  if (!ruleResult) {
    // No rule matched — return transaction needing manual categorization
    debugLog(`CASH transaction ${transactionId} needs manual categorization - no matching rule`, {
      type: transaction.type,
      subType: transaction.subType,
    });

    const isPending = uStatus === 'IN_PROGRESS' || uStatus === 'PENDING';

    return {
      id: transactionId,
      date: convertToLocalDate(transaction.occurredAt),
      merchant: '',
      originalMerchant: '',
      amount: finalAmount,
      type: transaction.type,
      subType: transaction.subType,
      status: transaction.status,
      unifiedStatus: uStatus,
      isPending,
      resolvedMonarchCategory: undefined,
      ruleId: undefined,
      notes: '',
      technicalDetails: '',
      needsManualCategorization: true,
      rawTransaction: transaction,
      needsCategoryMapping: false,
      categoryKey: '',
    };
  }

  // Determine pending status — SPEND/PREPAID uses 'status', others use 'unifiedStatus'
  let isPending: boolean;
  if (isPrepaidCardSpend(transaction)) {
    isPending = transaction.status === 'authorized';
  } else {
    isPending = uStatus === 'IN_PROGRESS' || uStatus === 'PENDING';
  }

  return {
    id: transactionId,
    date: convertToLocalDate(transaction.occurredAt),
    merchant: ruleResult.merchant,
    originalMerchant: ruleResult.originalStatement,
    amount: finalAmount,
    type: transaction.type,
    subType: transaction.subType,
    status: transaction.status,
    unifiedStatus: uStatus,
    isPending,
    resolvedMonarchCategory: ruleResult.category,
    ruleId: ruleResult.ruleId,
    notes: ruleResult.notes || '',
    technicalDetails: ruleResult.technicalDetails || '',
    needsCategoryMapping: ruleResult.needsCategoryMapping || false,
    categoryKey: ruleResult.categoryKey || ruleResult.merchant,
    // A foreign card purchase is tagged with the purchase currency; anything
    // else with the currency of the account side it moved (USD cash accounts)
    foreignCurrency: ruleResult.foreignCurrency || getForeignCurrencyTag(transaction.currency),
    aftDetails: ruleResult.aftDetails || null,
  };
}

/**
 * Apply Line of Credit transaction rules
 */
function applyLineOfCreditRule(
  transaction: WealthsimpleTransaction,
  accountName: string | undefined,
): LocRuleResult | null {
  const { type, subType } = transaction;
  const name = accountName || 'LOC';

  if (type === 'INTERNAL_TRANSFER' && subType === 'SOURCE') {
    const statementText = `Borrow from ${name}`;
    return {
      merchant: statementText,
      originalStatement: formatOriginalStatement(type, subType, statementText),
      category: 'Transfer',
      ruleId: 'loc-borrow',
    };
  }

  if (type === 'INTERNAL_TRANSFER' && subType === 'DESTINATION') {
    const statementText = `Repayment to ${name}`;
    return {
      merchant: statementText,
      originalStatement: formatOriginalStatement(type, subType, statementText),
      category: 'Loan Repayment',
      ruleId: 'loc-repay',
    };
  }

  // Overdraft protection: the LOC funds a linked Cash account that went negative
  if (type === 'OVERDRAFT_TRANSFER' && subType === 'SOURCE') {
    const statementText = `Overdraft Protection: ${name} → ${getAccountNameById(transaction.opposingAccountId)}`;
    return {
      merchant: statementText,
      originalStatement: formatOriginalStatement(type, subType, statementText),
      category: 'Transfer',
      ruleId: 'loc-overdraft-transfer',
    };
  }

  return null;
}

// ── Credit card transactions ─────────────────────────────────────────────────

/**
 * Fetch and process transactions for a credit card account
 */
export async function processCreditCardTransactions(
  consolidatedAccount: ConsolidatedAccount,
  fromDate: string,
  toDate: string,
  options: ProcessOptions,
): Promise<ProcessedTransaction[]> {
  try {
    const accountName = consolidatedAccount.wealthsimpleAccount.nickname;
    const stripStoreNumbers = consolidatedAccount.stripStoreNumbers !== false;
    const { rawTransactions, uploadedTransactionIds = new Set<string>(), readDetails } = options;

    const includePendingTransactions = consolidatedAccount.includePendingTransactions !== false;

    debugLog(`Processing credit card transactions for ${accountName} from ${fromDate} to ${toDate}`);
    debugLog(`Store number stripping: ${stripStoreNumbers ? 'enabled' : 'disabled'}`);
    debugLog(`Include pending transactions: ${includePendingTransactions ? 'enabled' : 'disabled'}`);
    debugLog(`Already uploaded transactions to skip: ${uploadedTransactionIds.size}`);

    const syncableTransactions = filterSyncableTransactions(rawTransactions, includePendingTransactions);
    debugLog(
      `Filtered to ${syncableTransactions.length} syncable transactions (includePending: ${includePendingTransactions})`,
    );

    if (syncableTransactions.length === 0) {
      return [];
    }

    // Skip any already-uploaded transaction (settled OR pending) BEFORE categorization.
    // Pending transaction IDs are stored after upload, so a previously-uploaded pending
    // transaction that is still pending must not be re-categorized. Pending → settled
    // transitions are handled separately by the reconciliation step (which operates on
    // the raw fetch, not this deduplicated list).
    // Uses variant-aware matching because Wealthsimple appends a suffix segment to the
    // transaction ID when card activity settles.
    const notYetUploadedTransactions = syncableTransactions.filter(
      (tx) => !isAlreadyUploaded(uploadedTransactionIds, getTransactionId(tx)),
    );

    const uploadedSkipCount = syncableTransactions.length - notYetUploadedTransactions.length;
    if (uploadedSkipCount > 0) {
      debugLog(`Skipped ${uploadedSkipCount} already-uploaded transactions`);
    }

    if (notYetUploadedTransactions.length === 0) {
      debugLog('No new transactions to process after filtering already-uploaded');
      return [];
    }

    const spendDetailsMap = await readDetails({ rows: notYetUploadedTransactions, onProgress: options.onProgress });

    const processedTransactions = notYetUploadedTransactions.map((transaction) =>
      processCreditCardTransaction(transaction, { stripStoreNumbers, spendDetailsMap }),
    );

    debugLog(`Processed ${processedTransactions.length} credit card transactions`);

    const skipCategorization = options.skipCategorization === true || consolidatedAccount.skipCategorization === true;
    const transactionsWithCategories = await resolveCategoriesForTransactions(processedTransactions, {
      skipCategorization,
    });

    debugLog(
      `Category resolution complete, returning ${transactionsWithCategories.length} transactions (${uploadedSkipCount} already uploaded)`,
    );
    return transactionsWithCategories;
  } catch (error: unknown) {
    debugLog('Error fetching and processing credit card transactions:', error);
    throw error;
  }
}

// ── CASH account transactions ────────────────────────────────────────────────

/**
 * Fetch and process transactions for a CASH account
 */
export async function processCashTransactions(
  consolidatedAccount: ConsolidatedAccount,
  fromDate: string,
  toDate: string,
  options: ProcessOptions,
): Promise<ProcessedTransaction[]> {
  try {
    const accountName = consolidatedAccount.wealthsimpleAccount.nickname;
    const { rawTransactions, uploadedTransactionIds = new Set<string>(), onProgress, readDetails } = options;

    const includePendingTransactions = consolidatedAccount.includePendingTransactions !== false;

    debugLog(`Processing CASH transactions for ${accountName} from ${fromDate} to ${toDate}`);
    debugLog(`Include pending transactions: ${includePendingTransactions ? 'enabled' : 'disabled'}`);
    debugLog(`Already uploaded transactions to skip: ${uploadedTransactionIds.size}`);

    const syncableTransactions = filterCashSyncableTransactions(rawTransactions, includePendingTransactions);
    debugLog(
      `Filtered to ${syncableTransactions.length} syncable transactions (includePending: ${includePendingTransactions})`,
    );

    if (syncableTransactions.length === 0) {
      return [];
    }

    // Skip any already-uploaded transaction (completed OR pending) BEFORE categorization.
    // Pending transaction IDs are stored after upload, so a previously-uploaded pending
    // transaction that is still pending must not be re-categorized. Pending → settled
    // transitions are handled separately by the reconciliation step (which operates on
    // the raw fetch, not this deduplicated list).
    // Uses variant-aware matching because Wealthsimple appends a suffix segment to the
    // transaction ID when card activity settles.
    const notYetUploadedTransactions = syncableTransactions.filter(
      (tx) => !isAlreadyUploaded(uploadedTransactionIds, getTransactionId(tx)),
    );

    const uploadedSkipCount = syncableTransactions.length - notYetUploadedTransactions.length;
    if (uploadedSkipCount > 0) {
      debugLog(`Skipped ${uploadedSkipCount} already-uploaded transactions`);
    }

    if (notYetUploadedTransactions.length === 0) {
      debugLog('No new transactions to process after filtering already-uploaded');
      return [];
    }

    const transactionsWithRules: WealthsimpleTransaction[] = [];
    const transactionsWithoutRules: WealthsimpleTransaction[] = [];

    notYetUploadedTransactions.forEach((tx) => {
      if (CASH_TRANSACTION_RULES.some((rule) => rule.match(tx))) {
        transactionsWithRules.push(tx);
      } else {
        transactionsWithoutRules.push(tx);
      }
    });

    debugLog(
      `Transactions: ${transactionsWithRules.length} with rules, ${transactionsWithoutRules.length} need manual categorization`,
    );

    if (transactionsWithRules.length === 0 && transactionsWithoutRules.length === 0) {
      debugLog('No transactions to process');
      return [];
    }

    const enrichmentMap = await readDetails({ rows: transactionsWithRules, onProgress });
    debugLog(`Combined enrichment map has ${enrichmentMap.size} entries`);

    const processedTransactions: ProcessedTransaction[] = [];

    for (const transaction of transactionsWithRules) {
      const processed = processCashTransaction(transaction, enrichmentMap);
      if (processed) {
        processedTransactions.push(processed);
      }
    }

    debugLog(`Processed ${processedTransactions.length} transactions with rules`);

    const skipCategorization = options.skipCategorization === true || consolidatedAccount.skipCategorization === true;

    // Handle transactions without rules — manual categorization UI
    if (transactionsWithoutRules.length > 0) {
      if (skipCategorization) {
        debugLog(
          `Skip categorization enabled - auto-assigning ${transactionsWithoutRules.length} transactions without rules`,
        );
        for (const rawTransaction of transactionsWithoutRules) {
          const isNegative = rawTransaction.amountSign === 'negative';
          const finalAmount = isNegative ? -Math.abs(rawTransaction.amount ?? 0) : Math.abs(rawTransaction.amount ?? 0);
          const uStatus = (rawTransaction as Record<string, unknown>).unifiedStatus as string | null | undefined;
          const isPending = uStatus === 'IN_PROGRESS' || uStatus === 'PENDING';

          const skippedTransaction: ProcessedTransaction = {
            id: rawTransaction.externalCanonicalId ?? getTransactionId(rawTransaction),
            date: convertToLocalDate(rawTransaction.occurredAt),
            merchant: formatOriginalStatement(
              rawTransaction.type,
              rawTransaction.subType,
              (rawTransaction.spendMerchant as string | null | undefined) || 'Unknown',
            ),
            originalMerchant: formatOriginalStatement(
              rawTransaction.type,
              rawTransaction.subType,
              (rawTransaction.spendMerchant as string | null | undefined) || 'Unknown',
            ),
            amount: finalAmount,
            type: rawTransaction.type,
            subType: rawTransaction.subType,
            status: rawTransaction.status,
            unifiedStatus: uStatus,
            isPending,
            resolvedMonarchCategory: 'Uncategorized',
            ruleId: 'skip-categorization',
            notes: '',
            technicalDetails: '',
            needsCategoryMapping: false,
            categoryKey: '',
            foreignCurrency: getForeignCurrencyTag(rawTransaction.currency),
          };

          processedTransactions.push(skippedTransaction);
        }
      } else {
        debugLog(`Processing ${transactionsWithoutRules.length} transactions that need manual categorization`);
        toast.show(`${transactionsWithoutRules.length} transaction(s) need manual categorization...`, 'info');

        for (let i = 0; i < transactionsWithoutRules.length; i++) {
          const rawTransaction = transactionsWithoutRules[i];
          const progressNum = i + 1;

          debugLog(`Showing manual categorization for transaction ${progressNum}/${transactionsWithoutRules.length}`, {
            id: rawTransaction.externalCanonicalId,
            type: rawTransaction.type,
            subType: rawTransaction.subType,
          });

          toast.show(`Manual categorization ${progressNum}/${transactionsWithoutRules.length}`, 'debug');

          const manualResult = await new Promise<ManualCategorizationResult | null>((resolve, reject) => {
            showManualTransactionCategorization(rawTransaction, resolve as (result: unknown) => void).catch(reject);
          });

          if (!manualResult) {
            throw new Error(
              `Manual categorization cancelled for transaction ${rawTransaction.externalCanonicalId}. Upload aborted.`,
            );
          }

          const isNegative = rawTransaction.amountSign === 'negative';
          const finalAmount = isNegative ? -Math.abs(rawTransaction.amount ?? 0) : Math.abs(rawTransaction.amount ?? 0);
          const uStatus = (rawTransaction as Record<string, unknown>).unifiedStatus as string | null | undefined;
          const isPending = uStatus === 'IN_PROGRESS' || uStatus === 'PENDING';

          const manuallyProcessed: ProcessedTransaction = {
            id: rawTransaction.externalCanonicalId ?? getTransactionId(rawTransaction),
            date: convertToLocalDate(rawTransaction.occurredAt),
            merchant: manualResult.merchant,
            originalMerchant: formatOriginalStatement(
              rawTransaction.type,
              rawTransaction.subType,
              manualResult.merchant,
            ),
            amount: finalAmount,
            type: rawTransaction.type,
            subType: rawTransaction.subType,
            status: rawTransaction.status,
            unifiedStatus: uStatus,
            isPending,
            resolvedMonarchCategory: manualResult.category.name,
            ruleId: 'manual',
            notes: '',
            technicalDetails: '',
            needsCategoryMapping: false,
            categoryKey: manualResult.merchant,
            foreignCurrency: getForeignCurrencyTag(rawTransaction.currency),
          };

          processedTransactions.push(manuallyProcessed);
          debugLog(`Manually categorized transaction: ${manualResult.merchant} -> ${manualResult.category.name}`);
        }

        toast.show(`Completed manual categorization for ${transactionsWithoutRules.length} transaction(s)`, 'info');
      }
    }

    debugLog(
      `Processed ${processedTransactions.length} total CASH transactions (${uploadedSkipCount} already uploaded)`,
    );

    const transactionsNeedingCategoryMapping = processedTransactions.filter((tx) => tx.needsCategoryMapping);
    if (transactionsNeedingCategoryMapping.length > 0) {
      debugLog(`${transactionsNeedingCategoryMapping.length} transactions need category mapping (SPEND/PREPAID)`);
      return resolveCategoriesForTransactions(processedTransactions, { skipCategorization });
    }

    return processedTransactions;
  } catch (error: unknown) {
    debugLog('Error fetching and processing CASH transactions:', error);
    throw error;
  }
}

// ── Line of Credit transactions ──────────────────────────────────────────────

/**
 * Fetch and process transactions for a Portfolio Line of Credit account
 */
export async function processLineOfCreditTransactions(
  consolidatedAccount: ConsolidatedAccount,
  fromDate: string,
  toDate: string,
  options: ProcessOptions,
): Promise<ProcessedTransaction[]> {
  try {
    const accountName = consolidatedAccount.wealthsimpleAccount.nickname;
    const { rawTransactions, uploadedTransactionIds = new Set<string>() } = options;

    const includePendingTransactions = consolidatedAccount.includePendingTransactions !== false;

    debugLog(`Processing Line of Credit transactions for ${accountName} from ${fromDate} to ${toDate}`);
    debugLog(`Include pending transactions: ${includePendingTransactions ? 'enabled' : 'disabled'}`);
    debugLog(`Already uploaded transactions to skip: ${uploadedTransactionIds.size}`);

    debugLog('Line of Credit raw transactions (before filtering):');
    rawTransactions.forEach((tx, index) => {
      debugLog(`  Transaction ${index + 1}:`, {
        externalCanonicalId: tx.externalCanonicalId,
        type: tx.type,
        subType: tx.subType,
        status: tx.status,
        unifiedStatus: (tx as Record<string, unknown>).unifiedStatus,
        amount: tx.amount,
        amountSign: tx.amountSign,
        occurredAt: tx.occurredAt,
      });
    });

    const syncableTransactions = filterSyncableTransactions(rawTransactions, includePendingTransactions);
    debugLog(
      `Filtered to ${syncableTransactions.length} syncable transactions (includePending: ${includePendingTransactions})`,
    );

    if (syncableTransactions.length === 0) return [];

    // Skip any already-uploaded transaction (completed OR pending) BEFORE categorization.
    // Pending transaction IDs are stored after upload, so a previously-uploaded pending
    // transaction that is still pending must not be re-categorized. Pending → settled
    // transitions are handled separately by the reconciliation step (which operates on
    // the raw fetch, not this deduplicated list).
    // Uses variant-aware matching because Wealthsimple appends a suffix segment to the
    // transaction ID when card activity settles.
    const notYetUploadedTransactions = syncableTransactions.filter(
      (tx) => !isAlreadyUploaded(uploadedTransactionIds, getTransactionId(tx)),
    );

    const uploadedSkipCount = syncableTransactions.length - notYetUploadedTransactions.length;
    if (uploadedSkipCount > 0) debugLog(`Skipped ${uploadedSkipCount} already-uploaded transactions`);

    if (notYetUploadedTransactions.length === 0) {
      debugLog('No new transactions to process after filtering already-uploaded');
      return [];
    }

    const transactionsWithRules: Array<{ raw: WealthsimpleTransaction; rule: LocRuleResult }> = [];
    const transactionsWithoutRules: WealthsimpleTransaction[] = [];

    notYetUploadedTransactions.forEach((tx) => {
      const ruleResult = applyLineOfCreditRule(tx, accountName);
      if (ruleResult) {
        transactionsWithRules.push({ raw: tx, rule: ruleResult });
      } else {
        transactionsWithoutRules.push(tx);
      }
    });

    debugLog(
      `Transactions: ${transactionsWithRules.length} with rules, ${transactionsWithoutRules.length} need manual categorization`,
    );

    const processedTransactions: ProcessedTransaction[] = [];

    for (const { raw: rawTransaction, rule: ruleResult } of transactionsWithRules) {
      const isNegative = rawTransaction.amountSign === 'negative';
      const finalAmount = isNegative ? -Math.abs(rawTransaction.amount ?? 0) : Math.abs(rawTransaction.amount ?? 0);
      const isPending = rawTransaction.status === 'authorized';

      const processed: ProcessedTransaction = {
        id: rawTransaction.externalCanonicalId ?? getTransactionId(rawTransaction),
        date: convertToLocalDate(rawTransaction.occurredAt),
        merchant: ruleResult.merchant,
        originalMerchant: ruleResult.originalStatement,
        amount: finalAmount,
        type: rawTransaction.type,
        subType: rawTransaction.subType,
        status: rawTransaction.status,
        isPending,
        resolvedMonarchCategory: ruleResult.category,
        ruleId: ruleResult.ruleId,
        notes: '',
        technicalDetails: '',
        needsCategoryMapping: false,
        categoryKey: ruleResult.merchant,
      };

      processedTransactions.push(processed);
      debugLog(`Auto-categorized LOC transaction: ${ruleResult.merchant} -> ${ruleResult.category}`);
    }

    const skipCategorization = options.skipCategorization === true || consolidatedAccount.skipCategorization === true;

    if (transactionsWithoutRules.length > 0) {
      if (skipCategorization) {
        debugLog(
          `Skip categorization enabled - auto-assigning ${transactionsWithoutRules.length} LOC transactions without rules`,
        );
        for (const rawTransaction of transactionsWithoutRules) {
          const isNegative = rawTransaction.amountSign === 'negative';
          const finalAmount = isNegative ? -Math.abs(rawTransaction.amount ?? 0) : Math.abs(rawTransaction.amount ?? 0);
          const isPending = rawTransaction.status === 'authorized';

          const skippedTransaction: ProcessedTransaction = {
            id: rawTransaction.externalCanonicalId ?? getTransactionId(rawTransaction),
            date: convertToLocalDate(rawTransaction.occurredAt),
            merchant: formatOriginalStatement(rawTransaction.type, rawTransaction.subType, 'Unknown'),
            originalMerchant: formatOriginalStatement(rawTransaction.type, rawTransaction.subType, 'Unknown'),
            amount: finalAmount,
            type: rawTransaction.type,
            subType: rawTransaction.subType,
            status: rawTransaction.status,
            isPending,
            resolvedMonarchCategory: 'Uncategorized',
            ruleId: 'skip-categorization',
            notes: '',
            technicalDetails: '',
            needsCategoryMapping: false,
            categoryKey: '',
          };
          processedTransactions.push(skippedTransaction);
        }
      } else {
        debugLog(`Processing ${transactionsWithoutRules.length} transactions that need manual categorization`);
        toast.show(
          `${transactionsWithoutRules.length} Line of Credit transaction(s) need manual categorization...`,
          'info',
        );

        for (let i = 0; i < transactionsWithoutRules.length; i++) {
          const rawTransaction = transactionsWithoutRules[i];
          const progressNum = i + 1;

          debugLog(`Showing manual categorization for transaction ${progressNum}/${transactionsWithoutRules.length}`, {
            id: rawTransaction.externalCanonicalId,
            type: rawTransaction.type,
            subType: rawTransaction.subType,
          });

          toast.show(`Manual categorization ${progressNum}/${transactionsWithoutRules.length}`, 'debug');

          const manualResult = await new Promise<ManualCategorizationResult | null>((resolve, reject) => {
            showManualTransactionCategorization(rawTransaction, resolve as (result: unknown) => void).catch(reject);
          });

          if (!manualResult) {
            throw new Error(
              `Manual categorization cancelled for transaction ${rawTransaction.externalCanonicalId}. Upload aborted.`,
            );
          }

          const isNegative = rawTransaction.amountSign === 'negative';
          const finalAmount = isNegative ? -Math.abs(rawTransaction.amount ?? 0) : Math.abs(rawTransaction.amount ?? 0);
          const isPending = rawTransaction.status === 'authorized';

          const manuallyProcessed: ProcessedTransaction = {
            id: rawTransaction.externalCanonicalId ?? getTransactionId(rawTransaction),
            date: convertToLocalDate(rawTransaction.occurredAt),
            merchant: manualResult.merchant,
            originalMerchant: formatOriginalStatement(
              rawTransaction.type,
              rawTransaction.subType,
              manualResult.merchant,
            ),
            amount: finalAmount,
            type: rawTransaction.type,
            subType: rawTransaction.subType,
            status: rawTransaction.status,
            isPending,
            resolvedMonarchCategory: manualResult.category.name,
            ruleId: 'manual',
            notes: '',
            technicalDetails: '',
            needsCategoryMapping: false,
            categoryKey: manualResult.merchant,
          };

          processedTransactions.push(manuallyProcessed);
          debugLog(`Manually categorized transaction: ${manualResult.merchant} -> ${manualResult.category.name}`);
        }

        toast.show(`Completed manual categorization for ${transactionsWithoutRules.length} transaction(s)`, 'info');
      }
    }

    debugLog(
      `Processed ${processedTransactions.length} total Line of Credit transactions (${uploadedSkipCount} already uploaded)`,
    );
    return processedTransactions;
  } catch (error: unknown) {
    debugLog('Error fetching and processing Line of Credit transactions:', error);
    throw error;
  }
}

// ── Main router ──────────────────────────────────────────────────────────────

export async function processTransactions(
  consolidatedAccount: ConsolidatedAccount,
  fromDate: string,
  toDate: string,
  options: ProcessOptions,
): Promise<ProcessedTransaction[]> {
  const accountType = consolidatedAccount.wealthsimpleAccount.type;
  debugLog(`Processing transactions for account type: ${accountType}`);

  // Cash-like accounts (CASH, CASH_USD, HISA portfolios) share the same
  // activity-feed shape and status semantics.
  if (isCashLikeType(accountType)) {
    return processCashTransactions(consolidatedAccount, fromDate, toDate, options);
  }
  if (accountType === 'CREDIT_CARD') {
    return processCreditCardTransactions(consolidatedAccount, fromDate, toDate, options);
  }
  if (accountType === 'PORTFOLIO_LINE_OF_CREDIT') {
    return processLineOfCreditTransactions(consolidatedAccount, fromDate, toDate, options);
  }
  return processInvestmentTransactions(consolidatedAccount, fromDate, toDate, options);
}

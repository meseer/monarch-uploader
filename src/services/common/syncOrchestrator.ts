/**
 * Sync Orchestrator
 *
 * Generic sync workflow engine that drives account synchronization
 * using integration-provided SyncHooks and common services.
 *
 * The orchestrator owns all generic logic:
 * - Progress dialog management
 * - CSV generation from normalized transactions
 * - Filename construction
 * - Deduplication via common dedup service
 * - Transaction upload via common upload service
 * - Balance upload via common balance service
 * - Credit limit sync via common credit limit service
 * - Pending reconciliation via common reconciliation service
 *
 * Institution-specific logic is injected via SyncHooks:
 * - fetchTransactions, processTransactions, resolveCategories
 * - getSettledRefId, getPendingRefId, buildTransactionNotes
 * - getPendingIdFields, buildBalanceHistory (optional)
 *
 * @module services/common/syncOrchestrator
 */

import { createStepTimer } from '../../core/stepTimer';
import {
  debugLog,
  getTodayLocal,
  getLastUpdateDate,
  calculateFromDateWithLookback,
  formatDaysAgoLocal,
  computeExtendedFromDate,
} from '../../core/utils';
import { ACCOUNT_SETTINGS } from '../../core/integrationCapabilities';
import { TRANSACTION_RETENTION_DEFAULTS, CARDHOLDER } from '../../core/config';
import stateManager from '../../core/state';
import accountService from './accountService';
import { resolveAccountMapping } from './accountMappingResolver';
import { syncCreditLimit } from './creditLimitSync';
import { fistfulSink } from '../../sinks/fistful/accountSink';
import { readFromInstitution, readHeld } from './accountReads';
import { CLOSE_STEP } from './accountClosure';
import { executeBalanceStep } from './balanceStep';
import type { BalanceUploadResult } from './balanceUpload';
import { acquireSyncLock, type SyncLock } from './syncLock';
import { startAccountTurn, type AccountTurn } from '../setup/accountTurn';
import { executeHoldingsStep, HOLDINGS_STEP_KEY, isHoldingsStepEnabled } from './holdingsStep';
import {
  uploadTransactionsAndSaveRefs,
  formatTransactionUploadMessage,
  formatMonarchProcessingMessage,
} from './transactionUpload';
import { filterDuplicateSettledTransactions, filterDuplicatePendingTransactions } from './deduplication';
import {
  collectMonarchPendingIds,
  fetchMonarchPendingTransactions,
  reconcileFetchedPendingTransactions,
  separateAndDeduplicateTransactions,
  formatReconciliationMessage,
} from './pendingReconciliation';
import {
  mergeAndRetainTransactions,
  mergeNewestFirstRuns,
  getRetentionSettingsFromAccount,
  type StoredTransaction,
} from '../../utils/transactionStorage';
import { convertToCSV, MONARCH_CSV_COLUMNS, MONARCH_CSV_COLUMNS_WITHOUT_ID, buildMonarchTags } from '../../utils/csv';
import { SourceNoDataError } from '../../core/sourceErrors';
import { resolveNotesTransactionId } from '../../core/markerTags';
import { resolveMonarchTransactionId } from '../../core/transactionIds';
import { showProgressDialog } from '../../ui/components/progressDialog';
import { showDatePickerWithOptionsPromise } from '../../ui/components/datePicker';
import { showBusyOverlay } from '../../ui/components/busyOverlay';
import { syncCardholders, applyCardholderFields, collectOwnerAssignments, getOwnerMode } from './cardholders';
import { showCardholderSelector } from '../../ui/components/cardholderSelector';
import { syncTransactionOwners, buildOwnerResolver, formatOwnerSyncMessage } from './ownerSync';
import { describeProblem, type SyncProblem } from '../syncReport';
import { formatInvalidTransactionsMessage, logInvalidTransactions, resolveLastSyncDate } from './invalidTransactions';
import type { IntegrationCapabilities, IntegrationManifest, InvalidSourceTransaction } from '../../integrations/types';

const DOWNLOAD_STEP = 'download';
const NOT_DOWNLOADED = 'Transactions not downloaded';

/**
 * Build sync steps for the progress dialog based on capabilities and settings,
 * in the order they run.
 *
 * @param {Object} options - Step configuration
 * @param {boolean} options.hasCreditLimit - Whether integration has credit limit capability
 * @param {boolean} options.includeTransactions - Whether to include transaction step
 * @param {boolean} options.includePending - Whether to include pending reconciliation step
 * @param {boolean} options.includeOwnerSync - Whether to include the post-upload owner sync step
 * @param {boolean} options.includeHoldings - Whether to include the holdings step
 * @param {boolean} options.includeFistful - Whether its transactions go to Fistful as well
 * @param {boolean} options.includeClose - Whether the account is closed after this sync
 * @param {boolean} options.transactionsUnavailable - Whether to say that there are no transactions
 * @param {boolean} options.loadsFirst - Whether the credit limit comes with the download
 * @returns {Array<{key: string, name: string}>} Step definitions
 */
function buildSyncSteps({
  hasCreditLimit = false,
  includeTransactions = true,
  includePending = true,
  includeOwnerSync = false,
  includeHoldings = false,
  includeFistful = false,
  includeClose = false,
  transactionsUnavailable = false,
  loadsFirst = false,
}) {
  const steps = [];
  const creditLimit = hasCreditLimit ? [{ key: 'creditLimit', name: 'Credit limit sync' }] : [];

  if (!loadsFirst) steps.push(...creditLimit);

  // Reconciliation compares Monarch with what was downloaded, so that comes first
  if (includeTransactions) {
    steps.push({ key: DOWNLOAD_STEP, name: 'Transaction download' });
  }
  if (loadsFirst) steps.push(...creditLimit);

  if (includePending) {
    steps.push({ key: 'pending', name: 'Pending reconciliation' });
  }

  // Balance goes before the upload in every integration: Monarch gets
  // today's balance even when a later step fails.
  steps.push({ key: 'balance', name: 'Balance upload' });

  if (includeTransactions || transactionsUnavailable) {
    steps.push({ key: 'transactions', name: 'Transaction upload' });
  }

  // Owner sync must follow the upload — the rows it updates are the ones the
  // upload just created.
  if (includeOwnerSync) {
    steps.push({ key: 'ownerSync', name: 'Owner sync' });
  }

  if (includeHoldings) {
    steps.push({ key: HOLDINGS_STEP_KEY, name: 'Holdings sync' });
  }

  // Both are run by the caller: what goes to Fistful once this sync is over,
  // and the closing once the final sync worked
  if (includeFistful) steps.push(fistfulSink.step);
  if (includeClose) steps.push(CLOSE_STEP);

  return steps;
}

/**
 * Execute the post-upload owner sync step.
 *
 * Applies Monarch Owner values that the CSV importer cannot carry. Entirely
 * non-fatal: any failure is reported on the step and the sync continues.
 *
 * @param {Object} params - Parameters
 * @param {string} params.accountId - Source account ID
 * @param {string} params.monarchAccountId - Monarch account ID
 * @param {string} params.txIdPrefix - Integration hash prefix
 * @param {Map<string, string>} params.ownerAssignments - Notes id → Monarch user id
 * @param {number} params.lookbackDays - Days to scan back in Monarch
 * @param {Object} params.progressDialog - Progress dialog instance
 * @returns {Promise<Object>} Owner sync result
 */
async function executeOwnerSyncStep({
  accountId,
  monarchAccountId,
  txIdPrefix,
  ownerAssignments,
  lookbackDays,
  progressDialog,
}) {
  progressDialog.updateStepStatus(accountId, 'ownerSync', 'processing', 'Applying owners...');

  const result = await syncTransactionOwners({
    monarchAccountId,
    txIdPrefix,
    resolveOwnerForTxId: buildOwnerResolver(ownerAssignments),
    lookbackDays,
  });

  const status = result.success === false ? 'error' : 'success';
  progressDialog.updateStepStatus(accountId, 'ownerSync', status, formatOwnerSyncMessage(result));
  debugLog('[orchestrator] Owner sync result:', result);

  return result;
}

/**
 * Convert normalized transactions to Monarch CSV format.
 *
 * Maps each transaction through the buildTransactionNotes hook
 * for institution-specific notes, then uses the generic CSV converter.
 *
 * @param {Array} transactions - Normalized transactions (from processTransactions hook)
 * @param {string} accountName - Account display name for the CSV
 * @param {Function} buildTransactionNotes - Hook: (tx, options) => string
 * @param {Object} options - Options
 * @param {boolean} options.storeTransactionDetailsInNotes - User setting
 * @returns {string} CSV string
 */
function convertTransactionsToMonarchCSV(
  transactions,
  accountName,
  buildTransactionNotes,
  options: Record<string, unknown> = {},
) {
  if (!transactions || transactions.length === 0) {
    return '';
  }

  const { storeTransactionDetailsInNotes = false } = options;

  const monarchRows = transactions.map((tx) => {
    // A resolved owner queues the row for the post-upload owner pass, which needs
    // both the marker tag and the hash id in the notes to find it again.
    const ownerSyncPending = Boolean(tx.cardholderOwnerUserId);
    const notes = buildTransactionNotes(tx, { storeTransactionDetailsInNotes });
    const notesTxId = resolveNotesTransactionId({
      isPending: tx.isPending,
      pendingId: tx.pendingId,
      txHashId: tx.txHashId,
      ownerSyncPending,
    });

    // The notes hook already appends the id for pending rows; only settled rows
    // need it added here.
    const needsTxId = Boolean(notesTxId) && !notes.includes(notesTxId);
    const finalNotes = needsTxId ? [notes, notesTxId].filter(Boolean).join('\n') : notes;

    return {
      Date: tx.date || '',
      Merchant: tx.merchant || '',
      Category: tx.resolvedMonarchCategory ?? tx.autoCategory ?? 'Uncategorized',
      Account: accountName,
      'Original Statement': tx.originalStatement || '',
      Notes: finalNotes,
      Amount: tx.amount || 0,
      Tags: buildMonarchTags({
        isPending: tx.isPending,
        cardholderTag: tx.cardholderTag,
        ownerSyncPending,
        extraTags: Array.isArray(tx.tags) ? tx.tags : [],
      }),
      Owner: tx.cardholderOwner || '',
      // The same hash the notes carry, promoted to a column Monarch can match
      // on. Written unconditionally: the notes id stays gated (see
      // resolveNotesTransactionId) so notes remain byte-identical for users who
      // have not opted into owner mapping, but the Id column is never shown to
      // the user so it has no such constraint.
      Id: resolveMonarchTransactionId({ txHashId: tx.txHashId, pendingId: tx.pendingId }),
    };
  });

  debugLog('[orchestrator] Converted transactions for CSV:', {
    count: monarchRows.length,
    pendingCount: transactions.filter((t) => t.isPending).length,
    sample: monarchRows[0],
  });

  // Without any id the column would give Monarch a blank match key on every
  // row, so it is left out (see MONARCH_CSV_COLUMNS_WITHOUT_ID).
  const hasIds = monarchRows.some((row) => row.Id);
  return convertToCSV(monarchRows, hasIds ? MONARCH_CSV_COLUMNS : MONARCH_CSV_COLUMNS_WITHOUT_ID);
}

/**
 * Build dedup reference records from processed transactions.
 *
 * Carries each transaction's own date and merchant into the dedup store so the
 * stored list is chronologically meaningful and displayable, rather than a bag
 * of IDs all stamped with the batch date.
 *
 * The fetchTransactions hook guarantees oldest-first input (that order also
 * drives uploaded CSV row order), so the refs are reversed to newest-first for
 * the newest-first `uploadedTransactions` invariant. A plain reversal rather
 * than a date sort, so each institution's own intra-day sequencing — which the
 * date field does not capture — is preserved.
 *
 * @param {Array} transactions - Processed transactions, oldest-first
 * @param {Function} getRefId - Hook extracting the dedup ref ID from a transaction
 * @returns {Array<StoredTransaction>} Reference records, newest-first
 */
function buildTransactionRefs(
  transactions: Array<Record<string, unknown>>,
  getRefId: (tx: Record<string, unknown>) => string | null,
): StoredTransaction[] {
  return transactions
    .map((tx) => ({
      id: getRefId(tx) as string,
      date: (tx.date as string) || null,
      merchant: (tx.merchant as string) || null,
    }))
    .filter((ref) => Boolean(ref.id))
    .reverse();
}

/**
 * Execute the credit limit sync step.
 *
 * @param {Object} params - Parameters
 * @param {string} params.integrationId - Integration identifier
 * @param {string} params.accountId - Source account ID
 * @param {string} params.monarchAccountId - Monarch account ID
 * @param {import('./accountReads').AccountReads} params.reads - What the institution says
 * @param {Object} params.progressDialog - Progress dialog instance
 * @param {AbortController} params.abortController - Abort controller
 * @returns {Promise<void>}
 */
async function executeCreditLimitStep({
  integrationId,
  accountId,
  monarchAccountId,
  reads,
  progressDialog,
  abortController,
}) {
  progressDialog.updateStepStatus(accountId, 'creditLimit', 'processing', 'Fetching...');

  if (abortController.signal.aborted) throw new Error('Cancelled');

  let creditLimit;
  try {
    creditLimit = await reads.creditLimit();
    debugLog(`[orchestrator] Credit limit fetched: $${creditLimit}`);
  } catch (error) {
    debugLog('[orchestrator] Error fetching credit limit:', error);
    progressDialog.updateStepStatus(accountId, 'creditLimit', 'error', error.message);
    return;
  }

  if (creditLimit !== null) {
    progressDialog.updateStepStatus(accountId, 'creditLimit', 'processing', 'Syncing...');
    const result = await syncCreditLimit(integrationId, accountId, monarchAccountId, creditLimit);

    progressDialog.updateStepStatus(accountId, 'creditLimit', result.success ? 'success' : 'error', result.message);
  } else if (!abortController.signal.aborted) {
    progressDialog.updateStepStatus(accountId, 'creditLimit', 'skipped', 'Not available');
  }
}

/**
 * Fetch and separate raw transactions from the source.
 *
 * This is the first phase of the transaction pipeline: fetch from source API,
 * then separate into settled/pending and deduplicate (remove pending duplicates
 * that match settled transactions by hash).
 *
 * @param {Object} params - Parameters
 * @param {string} params.integrationId - Integration identifier (for logging)
 * @param {import('./accountReads').AccountReads} params.reads - What the institution says
 * @param {string} params.fromDate - Start date
 * @param {string} params.txIdPrefix - Pending transaction ID prefix
 * @param {import('../../integrations/types').SyncHooks} params.hooks - Sync hooks
 * @param {AbortController} params.abortController - Abort controller
 * @returns {Promise<Object>} Fetched and separated data
 */
async function fetchAndSeparateTransactions({
  integrationId,
  reads,
  fromDate,
  txIdPrefix,
  hooks,
  abortController,
  onProgress,
  finalSync,
}) {
  if (abortController.signal.aborted) throw new Error('Cancelled');

  const fetchResult = await reads.rows(fromDate, {
    onProgress: onProgress ?? (() => {}),
    signal: abortController.signal,
    finalSync,
  });

  const { settled: rawSettled, pending: rawPending, metadata } = fetchResult;
  const invalid = fetchResult.invalid ?? [];

  // Hooks that degrade on a partial failure report it here. Absent means the hook
  // is all-or-nothing, so the feed is taken at face value. Skipped invalid
  // transactions also make the feed partial: reconciliation must not read their
  // absence as "cancelled at source".
  const sourceDataComplete = fetchResult.sourceDataComplete !== false && invalid.length === 0;

  debugLog(
    `[orchestrator] Fetched ${rawSettled.length} settled, ${rawPending.length} pending, ${invalid.length} invalid transactions`,
  );
  if (invalid.length > 0) {
    logInvalidTransactions(integrationId, invalid);
  }

  if (!sourceDataComplete) {
    debugLog('[orchestrator] Source reported an incomplete fetch — pending reconciliation will skip deletions');
  }

  // Separate & deduplicate pending vs settled
  let dedupSettled = rawSettled;
  let dedupPending = rawPending;

  if (txIdPrefix && hooks.getPendingIdFields) {
    const dedupResult = await separateAndDeduplicateTransactions({
      txIdPrefix,
      getPendingIdFields: hooks.getPendingIdFields,
      pending: rawPending,
      settled: rawSettled,
    });

    dedupSettled = dedupResult.settled;
    dedupPending = dedupResult.pending;

    if (dedupResult.duplicatesRemoved > 0) {
      debugLog(`[orchestrator] Removed ${dedupResult.duplicatesRemoved} pending duplicates`);
    }

    // Distinct from duplicatesRemoved (pending that matched a settled hash):
    // these are transactions that merely hash alike. Settled keeps every member,
    // pending collapses — see buildHashMaps in pendingReconciliation.
    if (dedupResult.settledHashCollisions > 0 || dedupResult.pendingHashCollisions > 0) {
      debugLog(
        `[orchestrator] Hash collisions: ${dedupResult.settledHashCollisions} settled (all kept), ${dedupResult.pendingHashCollisions} pending (collapsed)`,
      );
    }
  }

  return { rawSettled, rawPending, dedupSettled, dedupPending, metadata, sourceDataComplete, invalid };
}

/**
 * Add transaction refs to the account's dedup store, applying its retention.
 *
 * @param {string} integrationId - Integration identifier
 * @param {string} accountId - Source account ID
 * @param {Array} refs - Ref IDs or ref records to add
 */
function saveRefsToDedupStore(integrationId: string, accountId: string, refs: (string | StoredTransaction)[]): void {
  const acctData = accountService.getAccountData(integrationId, accountId);
  const existingTransactions = (acctData?.uploadedTransactions || []) as StoredTransaction[];
  const retentionSettings = getRetentionSettingsFromAccount(acctData);
  const updatedTransactions = mergeAndRetainTransactions(
    existingTransactions,
    refs,
    retentionSettings,
    getTodayLocal(),
  );
  accountService.updateAccountInList(integrationId, accountId, {
    uploadedTransactions: updatedTransactions,
  });
}

/**
 * Drop transactions that were already uploaded.
 *
 * Settled and pending transactions are checked against the dedup store. Pending
 * ones are also checked against the pending IDs Monarch already holds: the
 * dedup store can silently miss entries when the userscript manager drops a
 * write, and uploading those again would duplicate them. IDs found only in
 * Monarch are written back to the dedup store, so it recovers.
 *
 * @returns {Object} newSettled, newPending and totalDuplicates
 */
function filterAlreadyUploaded({
  integrationId,
  accountId,
  processed,
  hooks,
  monarchPendingIds,
}: {
  integrationId: string;
  accountId: string;
  processed: { settled: unknown[]; pending: unknown[] };
  hooks: import('../../integrations/types').SyncHooks;
  monarchPendingIds: Set<string>;
}) {
  const { newTransactions: newSettled, duplicateCount: settledDups } = filterDuplicateSettledTransactions(
    integrationId,
    accountId,
    processed.settled,
    hooks.getSettledRefId,
    hooks.isUploadedId,
  );

  const { newTransactions: unstoredPending, duplicateCount: storedPendingDups } = filterDuplicatePendingTransactions(
    integrationId,
    accountId,
    processed.pending,
    hooks.getPendingRefId,
    hooks.isUploadedId,
  );

  const inMonarch = unstoredPending.filter((tx) =>
    monarchPendingIds.has(hooks.getPendingRefId(tx as Record<string, unknown>)),
  );
  const newPending = unstoredPending.filter((tx) => !inMonarch.includes(tx));

  if (inMonarch.length > 0) {
    debugLog(
      `[orchestrator] ${inMonarch.length} pending transaction(s) already in Monarch but missing from the dedup store — skipped and re-recorded`,
    );
    saveRefsToDedupStore(
      integrationId,
      accountId,
      buildTransactionRefs(inMonarch as Array<Record<string, unknown>>, hooks.getPendingRefId),
    );
  }

  const pendingDups = storedPendingDups + inMonarch.length;
  const totalDuplicates = settledDups + pendingDups;
  if (totalDuplicates > 0) {
    debugLog(`[orchestrator] Filtered ${totalDuplicates} duplicates (${settledDups} settled, ${pendingDups} pending)`);
  }

  return { newSettled, newPending, totalDuplicates };
}

/** Run the `enrichTransactions` hook on the new transactions; without one they are ready as they are. */
async function enrichNewTransactions({
  api,
  accountId,
  hooks,
  readDetails,
  newSettled,
  newPending,
  progressDialog,
  abortController,
}) {
  const transactions = [...newSettled, ...newPending];
  if (!hooks.enrichTransactions || transactions.length === 0) return { newSettled, newPending };

  const enriched = await hooks.enrichTransactions(api, accountId, transactions, {
    onProgress: (message: string) => progressDialog.updateStepStatus(accountId, 'transactions', 'processing', message),
    signal: abortController.signal,
    readDetails,
  });
  if (abortController.signal.aborted) throw new Error('Cancelled');
  return {
    newSettled: enriched.filter((tx) => !tx.isPending),
    newPending: enriched.filter((tx) => tx.isPending),
  };
}

/**
 * Execute the transaction sync step (process, dedup, categorize, upload).
 *
 * Expects pre-fetched and separated transaction data from fetchAndSeparateTransactions.
 *
 * @param {Object} params - Parameters
 * @param {string} params.integrationId - Integration identifier
 * @param {Object} params.api - Integration API client
 * @param {string} params.accountId - Source account ID
 * @param {string} params.accountDisplayName - Display name for CSV
 * @param {string} params.monarchAccountId - Monarch account ID
 * @param {string} params.fromDate - Start date
 * @param {boolean} params.includePendingTransactions - Whether to include pending
 * @param {boolean} params.storeTransactionDetailsInNotes - Notes setting
 * @param {Array} params.dedupSettled - Settled transactions (after pending/settled dedup)
 * @param {Array} params.dedupPending - Pending transactions (after pending/settled dedup)
 * @param {Object|null} params.cardholderResolution - Result of syncCardholders (null when inactive)
 * @param {import('../../integrations/types').SyncHooks} params.hooks - Sync hooks
 * @param {Array} [params.invalid] - Invalid source transactions skipped by the fetch hook
 * @param {Set<string>} [params.monarchPendingIds] - Pending IDs already in Monarch (Phase 1)
 * @param {Object} params.progressDialog - Progress dialog instance
 * @param {AbortController} params.abortController - Abort controller
 * @returns {Promise<Object>} Transaction step result
 */
async function executeTransactionStep({
  integrationId,
  api,
  accountId,
  accountDisplayName,
  monarchAccountId,
  fromDate,
  includePendingTransactions,
  storeTransactionDetailsInNotes,
  dedupSettled,
  dedupPending,
  cardholderResolution,
  hooks,
  readDetails,
  invalid = [],
  monarchPendingIds = new Set<string>(),
  progressDialog,
  abortController,
  turn = null as AccountTurn | null,
}) {
  if (abortController.signal.aborted) throw new Error('Cancelled');

  // ── Annotate with cardholder owner/tag ───────────────────
  // Applied to RAW transactions so the extractor sees institution field names.
  // processTransactions passes these fields through to the normalized shape.
  let settledForProcessing = dedupSettled;
  let pendingForProcessing = dedupPending;

  if (cardholderResolution && (cardholderResolution.shouldTag || cardholderResolution.shouldMapOwner)) {
    const cardholderOptions = {
      cardholders: cardholderResolution.cardholders,
      extract: hooks.extractCardholder,
      shouldTag: cardholderResolution.shouldTag,
      shouldMapOwner: cardholderResolution.shouldMapOwner,
    };
    settledForProcessing = applyCardholderFields(dedupSettled, cardholderOptions);
    pendingForProcessing = applyCardholderFields(dedupPending, cardholderOptions);
  }

  // Owner assignments are collected from ALL fetched transactions, not just the
  // new ones about to be uploaded. The marker-tag queue legitimately holds rows
  // from earlier syncs (deferred by the batch cap, previously unmatched, or
  // interrupted mid-pass); building the resolver from new uploads alone would
  // leave those permanently unresolvable and stuck with their marker — which
  // would defeat the whole self-healing design. This mirrors the same reasoning
  // that makes cardholder *discovery* read all fetched transactions.
  const ownerAssignments = collectOwnerAssignments([
    ...(settledForProcessing as Array<Record<string, unknown>>),
    ...(pendingForProcessing as Array<Record<string, unknown>>),
  ]);

  // ── Process (normalize) ──────────────────────────────────
  progressDialog.updateStepStatus(accountId, 'transactions', 'processing', 'Processing...');

  const processed = hooks.processTransactions(settledForProcessing, pendingForProcessing, {
    includePending: includePendingTransactions,
  });

  // ── Dedup against already-uploaded ───────────────────────
  const { totalDuplicates, ...notUploaded } = filterAlreadyUploaded({
    integrationId,
    accountId,
    processed,
    hooks,
    monarchPendingIds,
  });
  const { newSettled, newPending } = await enrichNewTransactions({
    api,
    accountId,
    hooks,
    readDetails,
    ...notUploaded,
    progressDialog,
    abortController,
  });
  const allNewTransactions = [...newSettled, ...newPending];

  let transactionUploadSuccess = false;
  // Invalid transactions turn the step into an error so they are noticed, even
  // though the valid ones were uploaded and the sync carries on.
  const invalidMessage = formatInvalidTransactionsMessage(invalid);
  const reportResult = (uploadMessage: string) =>
    progressDialog.updateStepStatus(
      accountId,
      'transactions',
      invalidMessage ? 'error' : 'success',
      invalidMessage ? `${uploadMessage}\n${invalidMessage}` : uploadMessage,
    );

  if (allNewTransactions.length === 0) {
    reportResult(formatTransactionUploadMessage(0, 0, totalDuplicates));
  } else {
    // ── Resolve categories ─────────────────────────────────
    progressDialog.updateStepStatus(accountId, 'transactions', 'processing', 'Resolving categories...');
    const resolvedTx = await hooks.resolveCategories(allNewTransactions, accountId);

    // ── Convert to CSV ─────────────────────────────────────
    progressDialog.updateStepStatus(accountId, 'transactions', 'processing', 'Converting...');
    const csvData = convertTransactionsToMonarchCSV(resolvedTx, accountDisplayName, hooks.buildTransactionNotes, {
      storeTransactionDetailsInNotes,
    });

    if (!csvData) {
      throw new Error('Failed to convert transactions to CSV');
    }

    // ── Upload ─────────────────────────────────────────────
    progressDialog.updateStepStatus(accountId, 'transactions', 'processing', 'Uploading...');
    const today = getTodayLocal();
    const filename = `${integrationId}_transactions_${fromDate || 'all'}_to_${today}.csv`;

    // Newest-first, so the dedup store keeps its newest-first invariant when
    // these are prepended.
    const settledRefs = buildTransactionRefs(newSettled as Array<Record<string, unknown>>, hooks.getSettledRefId);
    const pendingRefs = buildTransactionRefs(newPending as Array<Record<string, unknown>>, hooks.getPendingRefId);
    // Interleave rather than concatenate: each run is newest-first on its own,
    // but spreading them together would leave every settled entry above every
    // pending one regardless of date.
    const dedupRefs = mergeNewestFirstRuns(settledRefs, pendingRefs);

    const uploadSuccess = await uploadTransactionsAndSaveRefs({
      integrationId,
      sourceAccountId: accountId,
      monarchAccountId,
      csvData,
      filename,
      transactionRefs: dedupRefs,
      transactions: allNewTransactions as Array<{ date?: string; [key: string]: unknown }>,
      turn,
      onProcessingUpdate: (update) =>
        progressDialog.updateStepStatus(
          accountId,
          'transactions',
          'processing',
          formatMonarchProcessingMessage(update),
        ),
    });

    if (uploadSuccess) {
      transactionUploadSuccess = true;
      reportResult(formatTransactionUploadMessage(newSettled.length, newPending.length, totalDuplicates));
    } else {
      throw new Error('Upload to Monarch failed');
    }
  }

  return {
    success: transactionUploadSuccess,
    // New transactions this step uploaded, shown in the balance summary.
    uploadedCount: transactionUploadSuccess ? allNewTransactions.length : 0,
    // Notes id → Monarch user id across the whole fetch window, consumed by the
    // owner sync step. Empty when owner mapping is off.
    ownerAssignments,
  };
}

/**
 * Save `lastSyncDate` after a successful sync. It is held back to the earliest
 * invalid (skipped) transaction so the next sync fetches that transaction again.
 *
 * @param {Object} params - Parameters
 * @param {string} params.integrationId - Integration identifier
 * @param {string} params.accountId - Source account ID
 * @param {string} params.fromDate - Start of this sync's fetch window
 * @param {string} [params.previousLastSyncDate] - Stored lastSyncDate before this sync
 * @param {Array} params.invalid - Invalid source transactions skipped by the fetch hook
 */
function saveLastSyncDate({
  integrationId,
  accountId,
  fromDate,
  previousLastSyncDate,
  invalid,
}: {
  integrationId: string;
  accountId: string;
  fromDate: string;
  previousLastSyncDate?: string;
  invalid: InvalidSourceTransaction[];
}): void {
  const lastSyncDate = resolveLastSyncDate({
    today: getTodayLocal(),
    fromDate,
    previousLastSyncDate,
    invalid,
  });
  if (invalid.length > 0) {
    debugLog(`[orchestrator] ${invalid.length} invalid transactions skipped; lastSyncDate held at ${lastSyncDate}`);
  }
  accountService.updateAccountInList(integrationId, accountId, { lastSyncDate });
}

/**
 * Execute Phase 2 pending reconciliation and save settled ref IDs.
 *
 * Called after Phase 1 fetched Monarch pending transactions and after
 * the source institution fetch was (potentially) extended.
 *
 * @param {Object} params - Parameters
 * @param {string} params.integrationId - Integration identifier
 * @param {string} params.accountId - Source account ID
 * @param {Object} params.phase1Result - Result from fetchMonarchPendingTransactions
 * @param {Array} params.rawPending - Raw pending transactions from source
 * @param {Array} params.rawSettled - Raw settled transactions from source
 * @param {Object} params.metadata - Metadata from the fetch hook
 * @param {boolean} params.sourceDataComplete - False when the source fetch was
 *   partial; reconciliation then skips deletions rather than reading the missing
 *   transactions as cancellations
 * @param {string} params.txIdPrefix - Pending transaction ID prefix
 * @param {import('../../integrations/types').SyncHooks} params.hooks - Sync hooks
 * @param {Object} params.progressDialog - Progress dialog instance
 * @param {AccountTurn|null} params.turn - Set when Fistful keeps the record of uploads
 * @returns {Promise<Object>} Reconciliation result (includes settledRefIds)
 */
async function executePhase2Reconciliation({
  integrationId,
  accountId,
  phase1Result,
  rawPending,
  rawSettled,
  metadata,
  sourceDataComplete,
  txIdPrefix,
  hooks,
  readDetails,
  progressDialog,
  turn,
}) {
  try {
    const result = hooks.reconcilePending
      ? await hooks.reconcilePending({
          accountId,
          pendingTag: phase1Result.pendingTag,
          monarchPendingTransactions: phase1Result.monarchPendingTransactions,
          metadata,
          readDetails,
        })
      : await reconcileFetchedPendingTransactions({
          txIdPrefix,
          pendingTag: phase1Result.pendingTag,
          monarchPendingTransactions: phase1Result.monarchPendingTransactions,
          rawPending,
          rawSettled,
          getPendingIdFields: hooks.getPendingIdFields,
          getSettledAmount: hooks.getSettledAmount,
          getSettledRefId: hooks.getSettledRefId,
          buildSettledNotes: hooks.buildSettledNotes,
          sourceDataComplete,
        });

    // Save settled ref IDs to dedup store so transaction upload skips them
    const settledRefIds = (result.settledRefIds || []) as (string | StoredTransaction)[];
    if (settledRefIds.length > 0) {
      debugLog(`[orchestrator] Saving ${settledRefIds.length} reconciled settled ref IDs to dedup store`);
      saveRefsToDedupStore(integrationId, accountId, settledRefIds);
      await turn?.shareKnown();
    }

    const msg = formatReconciliationMessage(result);
    const status = result.success !== false ? 'success' : 'error';
    progressDialog.updateStepStatus(accountId, 'pending', status, msg);
    debugLog(`[orchestrator] Pending reconciliation for ${integrationId}:`, result);
    return result;
  } catch (error) {
    debugLog('[orchestrator] Error during pending reconciliation:', error);
    progressDialog.updateStepStatus(accountId, 'pending', 'error', error.message);
    return { success: false, error: error.message };
  }
}

/** The manifest with the capabilities of one account */
function manifestForAccount<T extends Pick<IntegrationManifest, 'capabilitiesForAccount'> & { capabilities?: object }>(
  manifest: T,
  account: Record<string, unknown>,
) {
  return {
    ...manifest,
    capabilities: {
      ...manifest.capabilities,
      ...manifest.capabilitiesForAccount?.(account),
    } as Partial<IntegrationCapabilities>,
  };
}

/**
 * Sync a single account to Monarch using the generic orchestrator.
 *
 * Drives the full sync workflow:
 * 1. Credit limit sync (if capable)
 * 2. Transaction download & separation, from the oldest pending one in Monarch
 * 3. Pending reconciliation (if enabled) — saves settled ref IDs to dedup store
 * 4. Balance upload (single-day or history), also when transactions failed
 * 5. Transaction process → dedup → categorize → CSV → upload
 * 6. Holdings (if capable), also when an earlier step failed
 *
 * @param {Object} params - Sync parameters
 * @param {string} params.integrationId - Integration identifier
 * @param {Object} params.manifest - Integration manifest
 * @param {import('../../integrations/types').SyncHooks} params.hooks - Sync hooks
 * @param {Object} params.api - Integration API client
 * @param {Object} params.account - Source account object
 * @param {string} params.account.accountId - Source account ID
 * @param {string} params.accountDisplayName - Display name
 * @param {Object} params.monarchAccount - Monarch account mapping
 * @param {string} params.monarchAccount.id - Monarch account ID
 * @param {string} params.fromDate - Start date
 * @param {boolean} [params.reconstructBalance=false] - Whether to reconstruct balance history
 * @param {boolean} [params.firstSync=false] - Whether this is the first sync
 * @param {import('./accountReads').LoadAccount} [params.load] - Loads the account for all sinks. Without it,
 *   the hooks ask the institution.
 * @param {boolean} [params.sendsToFistful=false] - Show the step for what the caller sends to Fistful
 * @param {boolean} [params.finalSync=false] - Last sync of a closed account: a source that
 *   has nothing left for it (`SourceNoDataError`) is not a failure
 * @param {Object} params.progressDialog - Progress dialog instance
 * @param {boolean} [params.finalize=true] - Whether to hide Cancel and write the summary when done.
 *   Pass false when several accounts share one dialog; the caller then finalizes it.
 * @returns {Promise<{success: boolean, message: string, uploadedCount: number, problem?: string}>} Sync result
 */
export async function syncAccount({
  integrationId,
  manifest: integrationManifest,
  hooks,
  api,
  account,
  accountDisplayName,
  monarchAccount,
  fromDate,
  reconstructBalance = false,
  firstSync = false,
  finalSync = false,
  sendsToFistful = false,
  load = null,
  progressDialog,
  finalize = true,
}) {
  const { accountId } = account;
  const reads = load ? readHeld(load, hooks, accountId) : readFromInstitution(api, hooks, accountId);
  const monarchAccountId = monarchAccount.id;
  const manifest = manifestForAccount(integrationManifest, account);
  const { capabilities } = manifest;
  const txIdPrefix = manifest.txIdPrefix || null;

  // Read account settings
  const accountData = accountService.getAccountData(integrationId, accountId);
  const includePendingTransactions = accountData?.[ACCOUNT_SETTINGS.INCLUDE_PENDING_TRANSACTIONS] !== false;
  const storeTransactionDetailsInNotes = accountData?.storeTransactionDetailsInNotes ?? false;

  // Owner sync only applies when the account opted into owner mapping. The step
  // needs a txIdPrefix too, since the notes hash is the correlation handle.
  const ownerSyncEnabled =
    Boolean(capabilities.hasCardholders) &&
    Boolean(txIdPrefix) &&
    getOwnerMode(integrationId, accountId) === CARDHOLDER.OWNER_MODE.ON;

  // Retention window doubles as the Monarch scan window for follow-up passes
  const retentionLookbackDays =
    (accountData?.transactionRetentionDays as number | undefined) ?? TRANSACTION_RETENTION_DEFAULTS.DAYS;
  const pendingEnabled =
    capabilities.hasPendingTransactions !== false &&
    Boolean(hooks.reconcilePending || (includePendingTransactions && txIdPrefix && hooks.getPendingIdFields));
  const holdingsEnabled = isHoldingsStepEnabled(capabilities, hooks);

  // Initialize progress dialog steps
  progressDialog.initSteps(
    accountId,
    buildSyncSteps({
      hasCreditLimit: capabilities.hasCreditLimit,
      includeTransactions: capabilities.hasTransactions,
      includePending: pendingEnabled,
      includeOwnerSync: ownerSyncEnabled,
      includeHoldings: holdingsEnabled,
      includeFistful: sendsToFistful,
      includeClose: finalSync,
      transactionsUnavailable: Boolean(capabilities.transactionsUnavailable),
      loadsFirst: load !== null,
    }),
  );
  if (capabilities.transactionsUnavailable) {
    progressDialog.updateStepStatus(accountId, 'transactions', 'skipped', capabilities.transactionsUnavailable);
  }

  const timer = createStepTimer();
  const abortController = new AbortController();
  progressDialog.onCancel(() => abortController.abort());
  let syncLock: SyncLock | null = null;
  let turn: AccountTurn | null = null;

  // Balance, transactions and holdings do not depend on each other: a failure in
  // one is recorded, the others still run, and the account counts as failed at
  // the end without moving `lastSyncDate`, so the next sync covers it again.
  const failures: string[] = [];
  let firstProblem: SyncProblem | undefined;
  const recordFailure = (
    step: 'balance' | 'transactions' | typeof DOWNLOAD_STEP,
    error: Error,
    problem: SyncProblem,
  ) => {
    if (abortController.signal.aborted || error.message === 'Cancelled') throw error;
    if (finalSync && error instanceof SourceNoDataError) {
      progressDialog.updateStepStatus(accountId, step, 'skipped', 'No data for the closed account');
      return;
    }
    debugLog(`[orchestrator] ${step} step failed for ${integrationId}/${accountId}:`, error);
    firstProblem ??= describeProblem(error, problem);
    failures.push(`${step === 'balance' ? 'Balance' : 'Transactions'}: ${error.message}`);
    progressDialog.updateStepStatus(accountId, step, 'error', `${error.message}\nWill retry on the next sync`);
  };

  let txStepResult = null;
  const uploadedCount = () => txStepResult?.uploadedCount ?? 0;

  try {
    // Held for the whole sync: an overlapping sync of this account would read
    // the same dedup store and upload the same transactions a second time.
    syncLock = acquireSyncLock(integrationId, accountId);
    // The same between browsers, for users who keep their setup on Fistful
    turn = await startAccountTurn(integrationId, accountId);

    // ── STEP 1: Credit Limit Sync ──────────────────────────
    const syncLimit = () =>
      timer.measure('credit limit', () =>
        executeCreditLimitStep({
          integrationId,
          accountId,
          monarchAccountId,
          reads,
          progressDialog,
          abortController,
        }),
      );
    // It comes with the download when all sinks share that
    if (capabilities.hasCreditLimit && !load) await syncLimit();

    // ── STEP 2: Phase 1 — Fetch Monarch Pending Transactions ─
    // Runs BEFORE source fetch so we can extend the fetch window if needed.
    let phase1Result = null;
    let pendingCheckError: string | null = null;
    let effectiveFromDate = fromDate;
    const showDownload = (message: string) =>
      progressDialog.updateStepStatus(accountId, DOWNLOAD_STEP, 'processing', message);

    if (pendingEnabled && capabilities.hasTransactions) {
      if (abortController.signal.aborted) throw new Error('Cancelled');
      // Part of the download: it tells how far back to go
      showDownload('Checking Monarch...');

      try {
        // Use account's transactionRetentionDays as the Monarch search window
        const retentionDays =
          (accountData?.transactionRetentionDays as number | undefined) ?? TRANSACTION_RETENTION_DEFAULTS.DAYS;
        const monarchLookbackDays = retentionDays > 0 ? retentionDays : 365;

        phase1Result = await timer.measure('pending check', () =>
          fetchMonarchPendingTransactions(monarchAccountId, monarchLookbackDays),
        );

        if (!phase1Result.noPendingTag && !phase1Result.noPendingTransactions && phase1Result.oldestPendingDate) {
          // Extend source fetch window to cover the oldest pending transaction
          const extendedDate = computeExtendedFromDate(fromDate, phase1Result.oldestPendingDate, retentionDays);

          if (extendedDate !== fromDate) {
            debugLog(
              `[orchestrator] Extended fromDate from ${fromDate} to ${extendedDate} to cover pending transactions`,
            );
            effectiveFromDate = extendedDate;
          }
        }
      } catch (error) {
        debugLog('[orchestrator] Phase 1 pending fetch failed, continuing without extension:', error);
        pendingCheckError = error.message;
      }
    }

    // ── STEP 3: Fetch & Separate Source Transactions ───────
    let fetchData = null;

    if (capabilities.hasTransactions) {
      try {
        showDownload('Loading transactions...');
        fetchData = await timer.measure('load transactions', () =>
          fetchAndSeparateTransactions({
            integrationId,
            reads,
            fromDate: effectiveFromDate,
            txIdPrefix,
            hooks,
            abortController,
            finalSync,
            onProgress: showDownload,
          }),
        );
        progressDialog.updateStepStatus(accountId, DOWNLOAD_STEP, 'success', '');
      } catch (error) {
        recordFailure(DOWNLOAD_STEP, error, 'load_transactions');
        // Without the source's list, nothing in Monarch may be settled or deleted
        if (pendingEnabled && phase1Result) {
          progressDialog.updateStepStatus(accountId, 'pending', 'skipped', NOT_DOWNLOADED);
        }
        progressDialog.updateStepStatus(accountId, 'transactions', 'skipped', NOT_DOWNLOADED);
      }
    } else {
      await reads.load(fromDate, { onProgress: () => {}, signal: abortController.signal, finalSync });
    }
    if (capabilities.hasCreditLimit && load) await syncLimit();
    if (pendingCheckError !== null) {
      progressDialog.updateStepStatus(accountId, 'pending', 'error', pendingCheckError);
    }

    // ── STEP 4: Phase 2 — Pending Reconciliation ───────────
    // Runs BEFORE transaction upload so settled ref IDs are saved to dedup store,
    // preventing the settled version from being uploaded as a duplicate.
    if (pendingEnabled && fetchData && phase1Result) {
      if (phase1Result.noPendingTag || phase1Result.noPendingTransactions) {
        const msg = formatReconciliationMessage({
          success: true,
          settled: 0,
          cancelled: 0,
          failed: 0,
          error: null,
          settledRefIds: [],
          noPendingTag: phase1Result.noPendingTag,
          noPendingTransactions: phase1Result.noPendingTransactions,
        });
        progressDialog.updateStepStatus(accountId, 'pending', 'success', msg);
      } else {
        progressDialog.updateStepStatus(accountId, 'pending', 'processing', 'Reconciling...');
        await timer.measure('reconcile pending', () =>
          executePhase2Reconciliation({
            integrationId,
            accountId,
            phase1Result,
            rawPending: fetchData.rawPending,
            rawSettled: fetchData.rawSettled,
            metadata: fetchData.metadata,
            sourceDataComplete: fetchData.sourceDataComplete,
            txIdPrefix,
            hooks,
            readDetails: reads.readDetails,
            progressDialog,
            turn,
          }),
        );
      }
    }

    // ── STEP 4.2: Balance Upload ───────────────────────────
    // After the fetch (reconstruction reads it) and reconciliation, before any
    // transaction is uploaded, so the steps run in the order the dialog lists.
    let balanceResult: BalanceUploadResult | null = null;
    try {
      balanceResult = await timer.measure('balance', () =>
        executeBalanceStep({
          integrationId,
          manifest,
          hooks,
          reads,
          account,
          accountDisplayName,
          monarchAccountId,
          fromDate,
          firstSync,
          reconstructBalance,
          fetchData,
          finalSync,
          progressDialog,
          abortController,
        }),
      );
      if (!balanceResult.success) throw new Error(balanceResult.message);
    } catch (error) {
      recordFailure('balance', error, 'balance');
    }

    // ── STEP 4.5: Cardholder discovery & owner/tag resolution ─
    // Discovery reads ALL fetched transactions (not just new ones) so a second
    // cardholder is found even when all their transactions were uploaded on a
    // previous sync. Non-fatal: a failure leaves owner/tag unset for this sync.
    let cardholderResolution = null;
    if (fetchData && capabilities.hasCardholders && hooks.extractCardholder) {
      try {
        progressDialog.updateStepStatus(accountId, 'transactions', 'processing', 'Resolving cardholders...');
        cardholderResolution = await timer.measure('cardholders', () =>
          syncCardholders({
            integrationId,
            accountId,
            transactions: [...fetchData.rawSettled, ...fetchData.rawPending],
            extract: hooks.extractCardholder,
            today: getTodayLocal(),
            promptForMember: showCardholderSelector,
          }),
        );
      } catch (error) {
        debugLog('[orchestrator] Cardholder resolution failed, continuing without owner/tag:', error);
      }
    }

    // ── STEP 4: Process, Dedup & Upload Transactions ───────
    if (fetchData) {
      try {
        txStepResult = await timer.measure('upload transactions', () =>
          executeTransactionStep({
            integrationId,
            api,
            accountId,
            accountDisplayName,
            monarchAccountId,
            fromDate,
            includePendingTransactions,
            storeTransactionDetailsInNotes,
            dedupSettled: fetchData.dedupSettled,
            dedupPending: fetchData.dedupPending,
            cardholderResolution,
            monarchPendingIds: txIdPrefix
              ? collectMonarchPendingIds(txIdPrefix, phase1Result?.monarchPendingTransactions)
              : undefined,
            hooks,
            readDetails: reads.readDetails,
            invalid: fetchData.invalid,
            progressDialog,
            abortController,
            turn,
          }),
        );
      } catch (error) {
        recordFailure('transactions', error, 'upload_transactions');
      }
    }

    // The summary's "N new" is known only now; the dialog shows the change
    // when the account's steps are done, so this replaces it before then.
    if (balanceResult?.balanceChange && txStepResult) {
      progressDialog.updateBalanceChange(accountId, {
        ...balanceResult.balanceChange,
        transactionCount: txStepResult.uploadedCount,
      });
    }

    // ── STEP 4.9: Post-Upload Owner Sync ───────────────────
    // Runs AFTER the upload in the SAME sync so a cardholder's transactions are
    // attributed on the sync that uploads them, with no one-sync lag. Anything
    // it cannot finish keeps its marker tag and is retried next sync.
    if (ownerSyncEnabled && capabilities.hasTransactions && !txStepResult) {
      progressDialog.updateStepStatus(accountId, 'ownerSync', 'skipped', 'Transactions not synced');
    } else if (ownerSyncEnabled && capabilities.hasTransactions) {
      await timer.measure('owners', () =>
        executeOwnerSyncStep({
          accountId,
          monarchAccountId,
          txIdPrefix,
          ownerAssignments: txStepResult?.ownerAssignments ?? new Map(),
          lookbackDays: retentionLookbackDays > 0 ? retentionLookbackDays : 365,
          progressDialog,
        }),
      );
    }

    // ── STEP 4.95: Holdings (opt-in, non-fatal) ────────────
    if (holdingsEnabled) {
      if (abortController.signal.aborted) throw new Error('Cancelled');
      await timer.measure('holdings', () =>
        executeHoldingsStep({
          integrationId,
          accountId,
          monarchAccountId,
          reads,
          hooks,
          progressDialog,
          monarchAccount,
        }),
      );
    }

    if (failures.length > 0) throw new Error(failures.join('; '));

    // ── Update sync metadata ───────────────────────────────
    const invalidTransactions = fetchData?.invalid ?? [];
    saveLastSyncDate({
      integrationId,
      accountId,
      fromDate: effectiveFromDate,
      previousLastSyncDate: accountData?.lastSyncDate as string | undefined,
      invalid: invalidTransactions,
    });

    // Increment sync count and cleanup legacy storage if ready
    const newSyncCount = accountService.incrementSyncCount(integrationId, accountId);
    debugLog(`[orchestrator] Sync count for ${accountId}: ${newSyncCount}`);
    if (accountService.isReadyForLegacyCleanup(integrationId, accountId)) {
      const cleanupResult = accountService.cleanupLegacyStorage(integrationId, accountId);
      if (cleanupResult.cleaned && cleanupResult.keysDeleted > 0) {
        debugLog(`[orchestrator] Cleaned up ${cleanupResult.keysDeleted} legacy storage keys`);
      }
    }

    // Show summary
    if (finalize) {
      progressDialog.hideCancel();
      progressDialog.showSummary({ success: 1, failed: 0, total: 1 });
    }

    const summaryParts = [];
    if (txStepResult?.success) summaryParts.push('Transactions synced');
    if (invalidTransactions.length > 0) {
      summaryParts.push(
        `${invalidTransactions.length} invalid transaction${invalidTransactions.length === 1 ? '' : 's'} skipped`,
      );
    }
    summaryParts.push('Balance uploaded');

    return { success: true, message: summaryParts.join(', '), uploadedCount: uploadedCount() };
  } catch (error) {
    debugLog(`[orchestrator] Sync error for ${integrationId}:`, error);

    if (error.message === 'Cancelled') {
      progressDialog.updateProgress(accountId, 'error', 'Cancelled');
    } else {
      progressDialog.updateProgress(accountId, 'error', `Failed: ${error.message}`);
    }

    if (finalize) {
      progressDialog.hideCancel();
      progressDialog.showSummary({ success: 0, failed: 1, total: 1 });
    }

    return {
      success: false,
      message: error.message,
      uploadedCount: uploadedCount(),
      problem: firstProblem ?? describeProblem(error, 'other'),
    };
  } finally {
    await turn?.finish();
    syncLock?.release();
    timer.log(`${integrationId} account sync`);
  }
}

/** An account that is mapped and has its date range chosen, ready to sync. */
export interface PreparedAccount {
  account: { accountId: string; [key: string]: unknown };
  accountDisplayName: string;
  monarchAccount: Record<string, unknown>;
  fromDate: string;
  reconstructBalance: boolean;
  firstSync: boolean;
}

/** Outcome of preparing one account: ready, skipped by the user, or cancelled. */
export type PrepareResult = { prepared: PreparedAccount } | { skipped: true } | { cancelled: true; message: string };

/**
 * Prepare one account for syncing: resolve its Monarch mapping (creating the
 * account if needed) and determine the date range (first-sync date picker or
 * lookback). Shows dialogs but no progress UI, so callers can prepare several
 * accounts up front and sync them together.
 *
 * `startDate` syncs again from an earlier day without asking. It never starts
 * later than a normal sync would, which would leave a gap.
 */
export async function prepareAccountForSync({
  integrationId,
  manifest: integrationManifest,
  hooks,
  source = null,
  api,
  account,
  accountDisplayName,
  startDate = null,
  loadMonarchAccounts = undefined,
}): Promise<PrepareResult> {
  const { accountId } = account;
  const manifest = manifestForAccount(integrationManifest, account);

  stateManager.setAccount(accountId, accountDisplayName);

  // 1. Resolve account mapping
  const mappingResult = await resolveAccountMapping({
    integrationId,
    manifest,
    api,
    account,
    accountDisplayName,
    buildAccountEntry: hooks.buildAccountEntry,
    loadMonarchAccounts,
  });

  if (mappingResult.skipped) return { skipped: true };
  if (mappingResult.cancelled) return { cancelled: true, message: 'Cancelled' };
  const { monarchAccount } = mappingResult;

  // 2. Determine date range
  const firstSync = !getLastUpdateDate(accountId, integrationId);
  let fromDate;
  let reconstructBalance = false;

  if (firstSync && startDate) {
    fromDate = startDate;
    reconstructBalance = manifest.capabilities?.hasBalanceReconstruction === true;
  } else if (firstSync) {
    // Get suggested start date from hook (if provided)
    let defaultDate;
    let confirmed = false;
    const suggestStartDate = source?.suggestStartDate ?? hooks.suggestStartDate;
    if (suggestStartDate) {
      // Can take a moment (some integrations download history to find it), so
      // say what is happening instead of leaving the screen empty.
      const busy = showBusyOverlay(`Finding the first transaction in ${accountDisplayName}`);
      try {
        const suggestion = await suggestStartDate(api, accountId);
        if (suggestion) {
          defaultDate = suggestion.date;
          confirmed = suggestion.confirmed === true;
        }
      } finally {
        busy.close();
      }
    }
    if (!defaultDate) {
      defaultDate = formatDaysAgoLocal(90);
    }
    if (confirmed) {
      return {
        prepared: {
          account,
          accountDisplayName,
          monarchAccount,
          fromDate: defaultDate,
          reconstructBalance: true,
          firstSync,
        },
      };
    }

    const showReconstruct = manifest.capabilities?.hasBalanceReconstruction === true;
    const datePickerResult = await showDatePickerWithOptionsPromise(
      defaultDate,
      `Select the start date for syncing "${accountDisplayName}".`,
      { showReconstructCheckbox: showReconstruct, reconstructCheckedByDefault: showReconstruct },
    );

    if (!datePickerResult) {
      return { cancelled: true, message: 'Date selection cancelled' };
    }
    fromDate = datePickerResult.date;
    reconstructBalance = datePickerResult.reconstructBalance;
  } else {
    fromDate = calculateFromDateWithLookback(integrationId, accountId) || formatDaysAgoLocal(14);
    if (startDate && startDate < fromDate) fromDate = startDate;
  }

  return {
    prepared: {
      account,
      accountDisplayName,
      monarchAccount,
      fromDate,
      reconstructBalance,
      firstSync,
    },
  };
}

/**
 * Full upload flow for one account: prepare (mapping + dates), show a progress
 * dialog, then sync. Several accounts of one integration should go through
 * `syncAccountsTogether` (multiAccountSync.ts) so they share one dialog.
 *
 * @param {Object} params - Parameters
 * @param {string} params.integrationId - Integration identifier
 * @param {import('../../integrations/types').IntegrationManifest} params.manifest - Integration manifest
 * @param {import('../../integrations/types').SyncHooks} params.hooks - Sync hooks
 * @param {Object} params.api - Integration API client
 * @param {Object} params.account - Raw source account with accountId
 * @param {string} params.accountDisplayName - Display name for the account
 * @returns {Promise<{success: boolean, message: string, skipped?: boolean}>}
 */
export async function prepareAndSyncAccount({ integrationId, manifest, hooks, api, account, accountDisplayName }) {
  const result = await prepareAccountForSync({
    integrationId,
    manifest,
    hooks,
    api,
    account,
    accountDisplayName,
  });

  if ('skipped' in result) return { success: true, message: 'Skipped', skipped: true };
  if ('cancelled' in result) return { success: false, message: result.message };
  const { prepared } = result;

  // Create progress dialog
  const progressDialog = showProgressDialog(
    [{ key: account.accountId, nickname: accountDisplayName, name: `${manifest.displayName} Upload` }],
    `Syncing ${manifest.displayName}`,
  );

  // Run sync
  return syncAccount({
    integrationId,
    manifest,
    hooks,
    api,
    account,
    accountDisplayName,
    monarchAccount: prepared.monarchAccount,
    fromDate: prepared.fromDate,
    reconstructBalance: prepared.reconstructBalance,
    firstSync: prepared.firstSync,
    progressDialog,
  });
}

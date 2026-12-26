/**
 * Pending Transaction Reconciliation Service
 *
 * Generic pending transaction reconciliation for any integration that
 * supports pending transactions. Handles ID generation (hashing),
 * ID extraction from Monarch notes, and the reconciliation algorithm
 * (settle / skip / cancel) against Monarch transactions.
 *
 * Institution-specific logic is injected via:
 * - `txIdPrefix` from the integration manifest (e.g., 'mbna-tx')
 * - `getPendingIdFields(tx)` hook that returns stable field values to hash
 *
 * @module services/common/pendingReconciliation
 */

import { mapInParallel } from '../../core/parallel';
import { debugLog, formatDate } from '../../core/utils';
import monarchApi from '../../api/monarch';
import { shouldRetainTxIdInNotes, selectTagsByIds } from '../../core/markerTags';

/** Result of the reconciliation process */
export interface ReconciliationResult {
  success: boolean;
  settled: number;
  cancelled: number;
  failed: number;
  error: string | null;
  settledRefIds: string[];
  noPendingTag?: boolean;
  noPendingTransactions?: boolean;
  /**
   * True when reconciliation was skipped because the source feed could not be
   * trusted. No Monarch transaction was deleted.
   */
  sourceUnavailable?: boolean;
}

/** Result of Phase 1: fetching pending transactions from Monarch */
export interface FetchPendingResult {
  pendingTag: { id: string; name: string } | null;
  monarchPendingTransactions: Array<Record<string, unknown>>;
  oldestPendingDate: string | null;
  noPendingTag?: boolean;
  noPendingTransactions?: boolean;
}

/** Parameters for reconcilePendingTransactions (convenience wrapper) */
interface ReconcileParams {
  txIdPrefix: string;
  monarchAccountId: string;
  rawPending: unknown[];
  rawSettled: unknown[];
  lookbackDays: number;
  getPendingIdFields: (tx: unknown) => string[];
  getSettledAmount: (tx: unknown) => number;
  getSettledRefId?: (tx: unknown) => string | null;
  /** False when the source fetch was partial — forwarded to Phase 2 */
  sourceDataComplete?: boolean;
}

/** Parameters for Phase 2 reconciliation (using pre-fetched Monarch data) */
export interface ReconcileFetchedParams {
  txIdPrefix: string;
  pendingTag: { id: string; name: string };
  monarchPendingTransactions: Array<Record<string, unknown>>;
  rawPending: unknown[];
  rawSettled: unknown[];
  getPendingIdFields: (tx: unknown) => string[];
  getSettledAmount: (tx: unknown) => number;
  getSettledRefId?: (tx: unknown) => string | null;
  /** Optional: rewrite the notes of a row whose transaction settled */
  buildSettledNotes?: (settledTx: Record<string, unknown>, notes: string) => string;
  /**
   * False when the source fetch was partial — e.g. the MBNA statement list could
   * not be read, so the feed covers the current cycle only. Omitted means the
   * hook does not report completeness and the feed is taken at face value; the
   * empty-feed check below is the backstop for a total failure.
   */
  sourceDataComplete?: boolean;
}

/** Parameters for separateAndDeduplicateTransactions */
interface SeparateParams {
  txIdPrefix: string;
  getPendingIdFields: (tx: unknown) => string[];
  pending: unknown[];
  settled: unknown[];
}

/** Result of separateAndDeduplicateTransactions */
interface SeparateResult {
  settled: unknown[];
  pending: Array<unknown & { generatedId: string; isPending: true }>;
  pendingIdMap: Map<string, unknown>;
  settledIdMap: Map<string, unknown>;
  duplicatesRemoved: number;
  /** Settled transactions sharing a hash with an earlier one — all are kept */
  settledHashCollisions: number;
  /** Pending transactions sharing a hash with an earlier one — collapsed to one */
  pendingHashCollisions: number;
}

/**
 * Attach the computed hash as `txHashId` to each transaction.
 *
 * Settled transactions need a stable id too: a transaction that settles before
 * its first upload never gets a `generatedId`, yet the post-upload owner pass
 * still has to correlate the Monarch row back to its source cardholder. The
 * hash is the only identifier both sides can compute.
 *
 * Driven by the *input array*, not by the hash map: the hash carries no unique
 * discriminator (see the frozen-inputs note on `buildHashMaps`), so two genuine
 * transactions can share one. Mapping over `Map.entries()` silently dropped the
 * loser of every such collision and moved the winner to the earlier slot; one
 * output row per input row, in input order, is what the pre-`txHashId`
 * implementations returned and what callers assume.
 *
 * A colliding pair therefore shares one `txHashId`, which is safe: every hashed
 * field is identical, so both members yield the same settled amount and — since
 * the card identifier is a hash input — the same owner.
 *
 * @param transactions - Transactions in their original input order
 * @param hashIds - Hashes positionally parallel to `transactions`
 * @returns New transaction objects with `txHashId` attached
 */
function attachHashIds(transactions: unknown[], hashIds: string[]): Array<Record<string, unknown>> {
  return transactions.map((tx, index) => ({
    ...(tx as Record<string, unknown>),
    txHashId: hashIds[index],
  }));
}

/**
 * Generate a deterministic pending transaction ID by hashing stable fields.
 *
 * Uses the Web Crypto API for SHA-256, returns the first 16 hex chars
 * prefixed with the integration's txIdPrefix.
 *
 * @param {string} txIdPrefix - Integration prefix (e.g., 'mbna-tx')
 * @param {Array<string>} fieldValues - Ordered stable field values from getPendingIdFields hook
 * @returns {Promise<string>} Generated ID in format {prefix}:{hash16}
 */
export async function generatePendingTransactionId(txIdPrefix: string, fieldValues: string[]): Promise<string> {
  const hashInput = fieldValues.join('|');

  const encoder = new TextEncoder();
  const data = encoder.encode(hashInput);
  const hashBuffer = await crypto.subtle.digest('SHA-256', data);

  const hashArray = Array.from(new Uint8Array(hashBuffer));
  const hashHex = hashArray.map((b) => b.toString(16).padStart(2, '0')).join('');

  return `${txIdPrefix}:${hashHex.substring(0, 16)}`;
}

/**
 * Build a regex pattern for extracting a pending transaction ID from notes.
 *
 * @param {string} txIdPrefix - Integration prefix (e.g., 'mbna-tx')
 * @returns {RegExp} Pattern matching {prefix}:{16 hex chars}
 */
function buildIdPattern(txIdPrefix: string): RegExp {
  // Escape any regex-special characters in the prefix
  const escaped = txIdPrefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`${escaped}:([a-f0-9]{16})`);
}

/**
 * Extract a pending transaction ID from Monarch transaction notes.
 *
 * @param {string} txIdPrefix - Integration prefix (e.g., 'mbna-tx')
 * @param {string} notes - Transaction notes from Monarch
 * @returns {string|null} Full pending ID (e.g., 'mbna-tx:abc123...') or null
 */
export function extractPendingIdFromNotes(txIdPrefix: string, notes: string): string | null {
  if (!notes || typeof notes !== 'string') {
    return null;
  }

  const pattern = buildIdPattern(txIdPrefix);
  const match = notes.match(pattern);
  if (!match) {
    return null;
  }

  return `${txIdPrefix}:${match[1]}`;
}

/**
 * Collect the pending transaction IDs found in the notes of Monarch's pending
 * transactions (the Phase 1 result).
 *
 * The uploader's own record of what it uploaded can silently miss entries: a
 * userscript manager can drop writes (Violentmonkey under Manifest V3 drops a
 * page's saves after its service worker restarts). Monarch's
 * pending rows are an independent record, so a pending transaction whose ID is
 * already among them must not be uploaded again.
 *
 * @param txIdPrefix - Integration prefix (e.g., 'rb-tx')
 * @param monarchPendingTransactions - Monarch transactions carrying the Pending tag
 * @returns IDs in `{prefix}:{hash}` form
 */
export function collectMonarchPendingIds(
  txIdPrefix: string,
  monarchPendingTransactions: Array<Record<string, unknown>> | null | undefined,
): Set<string> {
  const ids = new Set<string>();
  for (const tx of monarchPendingTransactions || []) {
    const id = extractPendingIdFromNotes(txIdPrefix, tx.notes as string);
    if (id) ids.add(id);
  }
  return ids;
}

/**
 * Remove the `{prefix}:{hash}` transaction ID from notes, preserving user content.
 *
 * Callers must first check `shouldRetainTxIdInNotes` — another marker tag may
 * still need the id to find this transaction later. See `core/markerTags`.
 *
 * @param {string} txIdPrefix - Integration prefix (e.g., 'mbna-tx')
 * @param {string} notes - Transaction notes
 * @returns {string} Cleaned notes
 */
export function cleanPendingIdFromNotes(txIdPrefix: string, notes: string): string {
  if (!notes || typeof notes !== 'string') {
    return '';
  }

  // Escape prefix for regex
  const escaped = txIdPrefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const pattern = new RegExp(`${escaped}:[a-f0-9]{16}`, 'g');

  let cleaned = notes.replace(pattern, '');

  // Clean up trailing/leading whitespace and newlines
  cleaned = cleaned.replace(/\n+$/g, '');
  cleaned = cleaned.replace(/^\n+/g, '');
  cleaned = cleaned.replace(/ +/g, ' ');

  return cleaned.trim();
}

/**
 * Compute the tag IDs a transaction should carry once it settles.
 *
 * `setTransactionTags` is a replace-all mutation, so the full desired tag list
 * must be sent on every call. Passing an empty array (as earlier versions did)
 * silently discarded every tag the user had applied while the transaction was
 * pending — this helper keeps them.
 *
 * The "Pending" tag is always removed. `additionalTagId` lets a caller add a
 * tag at settlement (Wealthsimple adds the ISO currency code for foreign card
 * transactions) and is applied idempotently, so re-running reconciliation on an
 * already-settled transaction never duplicates it.
 *
 * @param existingTags - Tags currently on the Monarch transaction
 * @param pendingTagId - ID of the Monarch "Pending" tag (removed)
 * @param additionalTagId - Optional tag ID to add (ignored when null/undefined)
 * @returns Tag IDs to send to `setTransactionTags`
 */
export function computeSettledTagIds(
  existingTags: Array<{ id: string }> | null | undefined,
  pendingTagId: string,
  additionalTagId?: string | null,
): string[] {
  const tagIds = (existingTags || [])
    .map((tag) => tag?.id)
    .filter((id): id is string => Boolean(id) && id !== pendingTagId);

  // Deduplicate — a transaction should never carry the same tag twice
  const uniqueTagIds = Array.from(new Set(tagIds));

  if (additionalTagId && !uniqueTagIds.includes(additionalTagId)) {
    uniqueTagIds.push(additionalTagId);
  }

  return uniqueTagIds;
}

/** What `buildHashMaps` returns */
interface HashMaps {
  settledIdMap: Map<string, unknown>;
  pendingIdMap: Map<string, unknown>;
  duplicatesRemoved: number;
  /** Hashes positionally parallel to the `settled` input array */
  settledHashIds: string[];
  settledHashCollisions: number;
  pendingHashCollisions: number;
}

/**
 * Build hash ID maps for a set of raw transactions using the getPendingIdFields hook.
 *
 * ## The hash inputs are frozen — do NOT add a discriminator
 *
 * It is tempting to "complete" collision handling by hashing a unique field
 * (MBNA's `referenceNumber`, say). Three reasons not to:
 *
 * 1. The hash is written into live Monarch notes as a marker tag and parsed back
 *    by regex (`core/markerTags`), and persisted in `uploadedTransactions`.
 *    Changing the inputs orphans every marker already in users' real data.
 * 2. An orphaned marker is not inert — a notes id found in neither map takes the
 *    delete branch below and destroys the user's categories, notes and splits.
 * 3. For MBNA it is self-contradictory: pending *is* `referenceNumber === 'TEMP'`,
 *    and the hash's whole job is to be **equal** for the pending and settled
 *    versions of the same charge.
 *
 * Collisions are therefore expected and are handled where they surface, not
 * designed away here.
 *
 * @param {string} txIdPrefix - Integration prefix
 * @param {Function} getPendingIdFields - Hook: (tx) => Array<string>
 * @param {Array} settled - Raw settled transactions
 * @param {Array} pending - Raw pending transactions
 * @returns {Promise<HashMaps>} Maps, parallel settled hashes and collision counts
 */
async function buildHashMaps(
  txIdPrefix: string,
  getPendingIdFields: (tx: unknown) => string[],
  settled: unknown[],
  pending: unknown[],
): Promise<HashMaps> {
  const settledIdMap = new Map();
  const settledHashIds: string[] = [];
  let settledHashCollisions = 0;

  for (const tx of settled) {
    const fields = getPendingIdFields(tx);
    const hashId = await generatePendingTransactionId(txIdPrefix, fields);

    // The map is a hash → one-transaction lookup, so a collision overwrites.
    // That is fine for lookups (all members are interchangeable for amount and
    // owner), but callers must still get every transaction back — hence the
    // parallel hash list, which is what the returned array is built from.
    if (settledIdMap.has(hashId)) {
      settledHashCollisions += 1;
      debugLog(`[reconciliation] Settled hash collision (both kept): ${hashId}`);
    }

    settledIdMap.set(hashId, tx);
    settledHashIds.push(hashId);
  }

  const pendingIdMap = new Map();
  let duplicatesRemoved = 0;
  let pendingHashCollisions = 0;

  for (const tx of pending) {
    const fields = getPendingIdFields(tx);
    const hashId = await generatePendingTransactionId(txIdPrefix, fields);

    // Remove pending if settled version exists with same hash
    if (settledIdMap.has(hashId)) {
      debugLog(`[reconciliation] Removing duplicate pending (settled exists): ${hashId}`);
      duplicatesRemoved += 1;
      continue;
    }

    // Pending collisions are counted but deliberately still collapse. A second
    // Monarch pending row carrying an identical notes hash cannot be reconciled
    // independently — the lookup is a single `Map.get` — and the under-reporting
    // is temporary: it self-heals at settlement, now that the settled path keeps
    // every member. Widening pending-row identity is a separate design question,
    // out of scope here.
    if (pendingIdMap.has(hashId)) {
      pendingHashCollisions += 1;
      debugLog(`[reconciliation] Pending hash collision (collapsed to one): ${hashId}`);
    }

    pendingIdMap.set(hashId, tx);
  }

  return {
    settledIdMap,
    pendingIdMap,
    duplicatesRemoved,
    settledHashIds,
    settledHashCollisions,
    pendingHashCollisions,
  };
}

/**
 * Phase 1: Fetch pending transactions from Monarch for an account.
 *
 * Shared across all integrations.
 * Queries Monarch for transactions tagged "Pending" within a wide window
 * (startDate … +1 year) and returns them along with the oldest date found.
 *
 * The caller uses `oldestPendingDate` to decide whether to extend the
 * source-institution fetch window before running Phase 2.
 *
 * @param monarchAccountId - Monarch account ID
 * @param lookbackDays - Days to look back from today for the Monarch search start date.
 *   Should be large enough to cover the oldest plausible pending transaction
 *   (typically the account's transactionRetentionDays).
 * @returns Phase 1 result with pendingTag, transactions, and oldestPendingDate
 */
export async function fetchMonarchPendingTransactions(
  monarchAccountId: string,
  lookbackDays: number,
): Promise<FetchPendingResult> {
  try {
    debugLog('[reconciliation:phase1] Fetching Monarch pending transactions', {
      monarchAccountId,
      lookbackDays,
    });

    // Get the "Pending" tag from Monarch
    const pendingTag = await monarchApi.getTagByName('Pending');
    if (!pendingTag) {
      debugLog('[reconciliation:phase1] No "Pending" tag found in Monarch');
      return {
        pendingTag: null,
        monarchPendingTransactions: [],
        oldestPendingDate: null,
        noPendingTag: true,
      };
    }

    // Calculate date range
    const today = new Date();
    const startDate = new Date(today);
    startDate.setDate(startDate.getDate() - lookbackDays);

    const endDate = new Date(today);
    endDate.setFullYear(endDate.getFullYear() + 1);

    const startDateStr = formatDate(startDate);
    const endDateStr = formatDate(endDate);

    debugLog(`[reconciliation:phase1] Searching from ${startDateStr} to ${endDateStr}`);

    // Fetch Monarch transactions with Pending tag for this account
    const pendingTransactionsResult = await monarchApi.getTransactionsList({
      accountIds: [monarchAccountId],
      tags: [pendingTag.id],
      startDate: startDateStr,
      endDate: endDateStr,
    });

    const monarchPendingTransactions = pendingTransactionsResult.results || [];

    if (monarchPendingTransactions.length === 0) {
      debugLog('[reconciliation:phase1] No pending transactions found in Monarch');
      return {
        pendingTag,
        monarchPendingTransactions: [],
        oldestPendingDate: null,
        noPendingTransactions: true,
      };
    }

    // Find the oldest pending transaction date
    let oldestPendingDate: string | null = null;
    for (const tx of monarchPendingTransactions) {
      const txDate = tx.date as string | undefined;
      if (txDate && (!oldestPendingDate || txDate < oldestPendingDate)) {
        oldestPendingDate = txDate;
      }
    }

    debugLog(
      `[reconciliation:phase1] Found ${monarchPendingTransactions.length} pending transaction(s), oldest date: ${oldestPendingDate}`,
    );

    return {
      pendingTag,
      monarchPendingTransactions: monarchPendingTransactions as unknown as Array<Record<string, unknown>>,
      oldestPendingDate,
    };
  } catch (error) {
    debugLog('[reconciliation:phase1] Error:', error);
    throw error;
  }
}

/**
 * Phase 2: Reconcile pre-fetched Monarch pending transactions against source data.
 *
 * Generic algorithm for hash-based integrations (MBNA, Rogers Bank):
 * 1. For each Monarch pending tx, extract the pending ID from notes
 * 2. Compare against current source transactions:
 *    - Hash matches settled → update amount, remove Pending tag, clean notes
 *    - Hash matches still-pending → no action
 *    - Hash not found → cancelled → delete from Monarch
 *
 * Refuses to run when the source feed cannot be trusted — a partial fetch
 * (`sourceDataComplete === false`) or an empty feed while Monarch still holds
 * pending rows. Both are indistinguishable from "every pending transaction was
 * cancelled", and acting on that assumption hard-deletes real transactions along
 * with the user's categories, notes, splits and tags, while the id stays in the
 * dedup store so the settled version is never re-uploaded. Skipping costs one
 * sync; deleting is unrecoverable.
 *
 * A genuinely cancelled transaction missing from a trustworthy, non-empty feed is
 * still deleted — that is the feature.
 *
 * @param params - Phase 2 reconciliation parameters
 * @returns Reconciliation result including settledRefIds array
 */
export async function reconcileFetchedPendingTransactions({
  txIdPrefix,
  pendingTag,
  monarchPendingTransactions,
  rawPending,
  rawSettled,
  getPendingIdFields,
  getSettledAmount,
  getSettledRefId,
  buildSettledNotes,
  sourceDataComplete,
}: ReconcileFetchedParams): Promise<ReconciliationResult> {
  const result: ReconciliationResult = {
    success: true,
    settled: 0,
    cancelled: 0,
    failed: 0,
    error: null,
    settledRefIds: [],
  };

  try {
    const sourceSettled = Array.isArray(rawSettled) ? rawSettled : [];
    const sourcePending = Array.isArray(rawPending) ? rawPending : [];

    debugLog(`[reconciliation:phase2] Starting reconciliation for ${txIdPrefix}`, {
      monarchPendingCount: monarchPendingTransactions.length,
      rawPendingCount: sourcePending.length,
      rawSettledCount: sourceSettled.length,
      sourceDataComplete: sourceDataComplete !== false,
    });

    // Source data untrustworthy — never read "absent" as "cancelled"
    const feedUntrustworthy =
      sourceDataComplete === false || (sourceSettled.length === 0 && sourcePending.length === 0);

    if (feedUntrustworthy && monarchPendingTransactions.length > 0) {
      const error = 'Source transactions unavailable — reconciliation skipped';
      debugLog(
        `[reconciliation:phase2] ${error} (complete=${sourceDataComplete !== false}, settled=${sourceSettled.length}, pending=${sourcePending.length}, monarchPending=${monarchPendingTransactions.length})`,
      );
      return { ...result, success: false, error, sourceUnavailable: true };
    }

    // Build hash ID maps for current source transactions
    const { settledIdMap, pendingIdMap } = await buildHashMaps(
      txIdPrefix,
      getPendingIdFields,
      sourceSettled,
      sourcePending,
    );

    debugLog(
      `[reconciliation:phase2] Lookup: ${settledIdMap.size} settled hashes, ${pendingIdMap.size} pending hashes`,
    );

    // Each row is on its own: a failure in one is counted and leaves the others alone
    const settledRefs = await mapInParallel(monarchPendingTransactions, async (monarchTx): Promise<string | null> => {
      try {
        const monarchTxId = monarchTx.id as string;
        const notes = (monarchTx.notes as string) || '';

        const pendingId = extractPendingIdFromNotes(txIdPrefix, notes);

        if (!pendingId) {
          debugLog(`[reconciliation:phase2] Could not extract pending ID from notes: "${notes}", skipping`);
          return null;
        }

        debugLog(`[reconciliation:phase2] Reconciling ${monarchTxId} with ID: ${pendingId}`);

        // Check if transaction has settled
        if (settledIdMap.has(pendingId)) {
          const settledTx = settledIdMap.get(pendingId);
          debugLog(`[reconciliation:phase2] Transaction ${pendingId} has settled, updating`);

          const settledAmount = getSettledAmount(settledTx);
          const amountChanged = monarchTx.amount !== settledAmount;

          // Remove Pending tag, preserving other tags
          const existingTags = monarchTx.tags as Array<{ id: string; name?: string }> | undefined;
          const remainingTagIds = computeSettledTagIds(existingTags, pendingTag.id);

          // Retain the hash while any OTHER marker tag still needs it to find
          // this transaction (e.g. an outstanding owner update). Stripping it
          // unconditionally here used to orphan those follow-up passes.
          const retainTxId = shouldRetainTxIdInNotes(selectTagsByIds(existingTags, remainingTagIds));
          const keptNotes = retainTxId ? notes : cleanPendingIdFromNotes(txIdPrefix, notes);
          const finalNotes = buildSettledNotes
            ? buildSettledNotes(settledTx as Record<string, unknown>, keptNotes)
            : keptNotes;

          if (retainTxId) {
            debugLog(`[reconciliation:phase2] Retaining ${pendingId} in notes — another marker tag is still present`);
          }

          // Update notes (clean pending ID unless another marker still needs it)
          await monarchApi.updateTransaction(monarchTxId, {
            notes: finalNotes,
            ownerUserId: (monarchTx.ownedByUser as Record<string, unknown>)?.id || null,
          });

          // Update amount only if it changed
          if (amountChanged) {
            await monarchApi.updateTransaction(monarchTxId, {
              amount: settledAmount,
              ownerUserId: (monarchTx.ownedByUser as Record<string, unknown>)?.id || null,
            });
          }

          await monarchApi.setTransactionTags(monarchTxId, remainingTagIds);

          // Collect settled ref ID for dedup store. The settled transaction's
          // hash is the pending ID that matched it; attach it so a transaction
          // without its own reference number is keyed by its hash, as the
          // upload step keys it.
          const settledRef = getSettledRefId?.({ ...(settledTx as Record<string, unknown>), txHashId: pendingId });
          result.settled += 1;
          return settledRef || null;
        }

        // Check if transaction is still pending
        if (pendingIdMap.has(pendingId)) {
          debugLog(`[reconciliation:phase2] Transaction ${pendingId} is still pending, no action`);
          return null;
        }

        // Transaction not found — likely cancelled
        debugLog(`[reconciliation:phase2] Transaction ${pendingId} not found, deleting from Monarch`);
        await monarchApi.deleteTransaction(monarchTxId);
        result.cancelled += 1;
      } catch (txError) {
        debugLog(`[reconciliation:phase2] Error reconciling ${monarchTx.id}:`, txError);
        result.failed += 1;
      }
      return null;
    });
    // In the order of the rows, whichever finished first
    result.settledRefIds.push(...settledRefs.filter((ref) => ref !== null));

    debugLog('[reconciliation:phase2] Completed', {
      settled: result.settled,
      cancelled: result.cancelled,
      failed: result.failed,
    });

    return result;
  } catch (error) {
    debugLog('[reconciliation:phase2] Error:', error);
    return { ...result, success: false, error: error.message };
  }
}

/**
 * Convenience wrapper: Reconcile pending transactions for an account.
 *
 * Combines Phase 1 (fetch from Monarch) and Phase 2 (match against source)
 * in a single call. Used by the syncOrchestrator's legacy path and tests.
 *
 * @param params - Reconciliation parameters (includes lookbackDays for Phase 1)
 * @returns Reconciliation result including settledRefIds array
 */
export async function reconcilePendingTransactions({
  txIdPrefix,
  monarchAccountId,
  rawPending,
  rawSettled,
  lookbackDays,
  getPendingIdFields,
  getSettledAmount,
  getSettledRefId,
  sourceDataComplete,
}: ReconcileParams): Promise<ReconciliationResult> {
  const emptyResult: ReconciliationResult = {
    success: true,
    settled: 0,
    cancelled: 0,
    failed: 0,
    error: null,
    settledRefIds: [],
  };

  try {
    // Phase 1: Fetch pending transactions from Monarch
    const phase1 = await fetchMonarchPendingTransactions(monarchAccountId, lookbackDays);

    if (phase1.noPendingTag) {
      return { ...emptyResult, noPendingTag: true };
    }
    if (phase1.noPendingTransactions || phase1.monarchPendingTransactions.length === 0) {
      return { ...emptyResult, noPendingTransactions: true };
    }

    // Phase 2: Reconcile against source data
    return await reconcileFetchedPendingTransactions({
      txIdPrefix,
      pendingTag: phase1.pendingTag!,
      monarchPendingTransactions: phase1.monarchPendingTransactions,
      rawPending,
      rawSettled,
      getPendingIdFields,
      getSettledAmount,
      getSettledRefId,
      sourceDataComplete,
    });
  } catch (error) {
    debugLog('[reconciliation] Error:', error);
    return { ...emptyResult, success: false, error: error.message };
  }
}

/**
 * Separate raw transactions into pending and settled, deduplicate using hash IDs.
 *
 * Generic version of the separation logic used by MBNA and Rogers Bank.
 * Generates hash IDs for both sets and removes pending transactions whose
 * hash matches a settled transaction (settled takes precedence).
 *
 * The returned `settled` array holds exactly one entry per input entry, in input
 * order — hash collisions do not remove or reorder anything. Pending collisions
 * still collapse; see `buildHashMaps` for why the two halves differ.
 *
 * @param {Object} params - Parameters
 * @param {string} params.txIdPrefix - Integration prefix
 * @param {Function} params.getPendingIdFields - Hook: (tx) => Array<string>
 * @param {Array} params.pending - Raw pending transactions
 * @param {Array} params.settled - Raw settled transactions
 * @returns {Promise<SeparateResult>} pending entries have `generatedId` and
 *   `isPending: true` attached; settled entries carry `txHashId` only
 */
export async function separateAndDeduplicateTransactions({
  txIdPrefix,
  getPendingIdFields,
  pending,
  settled,
}: SeparateParams): Promise<SeparateResult> {
  debugLog(`[reconciliation] Separation: ${settled.length} settled, ${pending.length} pending`);

  const {
    settledIdMap,
    pendingIdMap,
    duplicatesRemoved,
    settledHashIds,
    settledHashCollisions,
    pendingHashCollisions,
  } = await buildHashMaps(txIdPrefix, getPendingIdFields, settled, pending);

  if (duplicatesRemoved > 0) {
    debugLog(`[reconciliation] Removed ${duplicatesRemoved} pending duplicate(s) that matched settled`);
  }

  if (settledHashCollisions > 0 || pendingHashCollisions > 0) {
    debugLog('[reconciliation] Hash collisions', {
      settledHashCollisions,
      pendingHashCollisions,
    });
  }

  // Convert pendingIdMap back to array with IDs attached
  const dedupedPending = Array.from(pendingIdMap.entries()).map(([hashId, tx]) => ({
    ...(tx as Record<string, unknown>),
    generatedId: hashId,
    txHashId: hashId,
    isPending: true as const,
  }));

  return {
    // Settled transactions carry `txHashId` so post-upload passes can correlate
    // them; `generatedId` stays pending-only to keep dedup semantics unchanged.
    //
    // One row per input row, in input order — colliding members included. Known
    // residual risk: the CSV can now hold two rows identical in date, merchant
    // and amount, and although we send `importPriority: 'all_transactions'`,
    // Monarch's own fuzzy duplicate detection may still collapse one. Worst case
    // equals the old behaviour (one row lands); best case both do. Duplicate CSV
    // `Id` values are not themselves a hazard — per ADR-008 that column is inert.
    settled: attachHashIds(settled, settledHashIds),
    pending: dedupedPending,
    pendingIdMap,
    settledIdMap,
    duplicatesRemoved,
    settledHashCollisions,
    pendingHashCollisions,
  };
}

/**
 * Format reconciliation result message for progress dialog.
 *
 * @param {Object} result - Reconciliation result
 * @returns {string} Formatted message
 */
export function formatReconciliationMessage(result: ReconciliationResult): string {
  if (result.noPendingTag || result.noPendingTransactions) {
    return 'No pending transactions';
  }

  if (result.sourceUnavailable) {
    return 'Skipped — source data unavailable';
  }

  const parts = [];

  if (result.settled > 0) {
    parts.push(`${result.settled} settled`);
  }

  if (result.cancelled > 0) {
    parts.push(`${result.cancelled} cancelled`);
  }

  if (result.failed > 0) {
    parts.push(`${result.failed} failed`);
  }

  if (parts.length === 0) {
    return 'Nothing settled or cancelled';
  }

  return parts.join(', ');
}

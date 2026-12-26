/**
 * Waiting for Monarch to process an uploaded file
 *
 * Monarch processes balance and transaction uploads in the background, so the
 * uploader asks for the status until the work is done.
 *
 * @module api/monarchUploadWait
 */

import { debugLog } from '../core/utils';

export interface UploadSession {
  status: string;
  errorMessage?: string | null;
}

/** How the wait ended. Only 'completed' and 'failed' are Monarch's own answer. */
export type UploadOutcome<T> =
  | { result: 'completed'; session: T }
  | { result: 'failed'; session: T }
  | { result: 'unreachable'; error: Error }
  | { result: 'timeout'; lastError: Error | null };

interface WaitOptions<T> {
  /** What is processed, for the log */
  label: string;
  fetchSession: () => Promise<T>;
  maxWaitMs: number;
  /** Failed checks in a row before giving up; without it, only the time counts */
  maxConsecutiveErrors?: number;
  /** Called after each check that found Monarch still working */
  onStillProcessing?: (update: { status: string; checks: number; elapsedMs: number }) => void;
}

/** The wait after a failed check, so a short outage does not use up the allowed errors */
const AFTER_ERROR_DELAY_MS = 2000;

/** Most uploads are done within seconds, so checks start close together and spread out. */
function getDelay(waitedMs: number): number {
  if (waitedMs < 2000) return 500;
  if (waitedMs < 5000) return 1000;
  if (waitedMs < 60000) return 2000;
  return 5000;
}

/**
 * Check the upload until Monarch completes or rejects it.
 *
 * Any status other than completed, failed and errored counts as still
 * processing. The limit counts only the waits between checks.
 */
export async function waitForUpload<T extends UploadSession>({
  label,
  fetchSession,
  maxWaitMs,
  maxConsecutiveErrors = Infinity,
  onStillProcessing,
}: WaitOptions<T>): Promise<UploadOutcome<T>> {
  const startedAt = Date.now();
  let waitedMs = 0;
  let checks = 0;
  let errorsInARow = 0;
  let lastError: Error | null = null;

  while (waitedMs < maxWaitMs) {
    if (checks > 0) {
      const delay = lastError ? Math.max(AFTER_ERROR_DELAY_MS, getDelay(waitedMs)) : getDelay(waitedMs);
      await new Promise<void>((resolve) => {
        setTimeout(resolve, delay);
      });
      waitedMs += delay;
    }
    checks += 1;

    let session: T;
    try {
      session = await fetchSession();
      lastError = null;
      errorsInARow = 0;
    } catch (error) {
      lastError = error as Error;
      errorsInARow += 1;
      debugLog(`Error checking the ${label} upload (check ${checks}, ${errorsInARow} in a row): ${lastError.message}`);
      if (errorsInARow >= maxConsecutiveErrors) return { result: 'unreachable', error: lastError };
      continue;
    }

    const elapsedMs = Date.now() - startedAt;
    if (session.status === 'completed' || session.status === 'failed' || session.status === 'errored') {
      debugLog(
        `[timing] Monarch processed the ${label} upload in ${(elapsedMs / 1000).toFixed(1)} s (${session.status}, check ${checks})`,
      );
      return { result: session.status === 'completed' ? 'completed' : 'failed', session };
    }
    debugLog(`The ${label} upload is still processing (${session.status}, check ${checks})`);
    onStillProcessing?.({ status: session.status, checks, elapsedMs });
  }
  return { result: 'timeout', lastError };
}

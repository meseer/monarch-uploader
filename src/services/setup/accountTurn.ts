/**
 * Account Turn
 *
 * Only one browser at a time syncs an account, and it writes down on Fistful
 * what it is about to upload before Monarch gets it (ADR-013). Fistful accepts
 * that from the browser whose turn it is and from nobody else, so two of them
 * never upload the same transaction. A turn ends by itself 3 minutes after it
 * was last renewed, so a closed page is in nobody's way for long.
 */

import { FistfulRefusedError } from '../../api/fistfulSetup';
import { endTurn, readRecordedBatches, recordBatch, renewTurn, settleBatch, takeTurn } from '../../api/fistfulTurns';
import { debugLog } from '../../core/utils';
import type { StoredTransaction } from '../../utils/transactionStorage';
import {
  changeRecordState,
  keepUntil,
  mergeUploads,
  readRecordState,
  readUploads,
  startAnewIfOther,
  writeUploads,
  type BatchContents,
  type OpenedBatch,
  type RecordState,
} from './accountRecord';
import { isSetupMissing } from './setupCopy';
import { batchPlace } from './setupLock';
import { dropSetupKey, getSharedSetup } from './setupSession';

const RENEW_EVERY_MS = 60 * 1000;
/** Fistful takes 128 KB at a time */
const MOST_PER_BATCH = 500;

/** Uploads that Fistful has written down. One of the two has to be called when it is known what became of them. */
export interface RecordedUpload {
  arrived(): Promise<void>;
  /** Monarch has none of them, so they are uploaded again */
  didNotArrive(): Promise<void>;
}

export interface AccountTurn {
  /**
   * Write down what is about to be uploaded. Upload right after it.
   * @throws When it is not this browser's turn any more. Then nothing may be uploaded.
   */
  recordUpload(uploads: StoredTransaction[]): Promise<RecordedUpload>;
  /** Tell Fistful what only this browser knows so far, such as pending transactions that settled */
  shareKnown(): Promise<void>;
  /** Never throws */
  finish(): Promise<void>;
}

function describeWait(seconds: number): string {
  const minutes = Math.ceil(seconds / 60);
  return minutes <= 1 ? 'in about a minute' : `in ${minutes} minutes`;
}

/** In words for the user. Whatever went wrong, nothing was uploaded. */
function explain(error: unknown): Error {
  const type = error instanceof FistfulRefusedError ? error.type : null;
  const messages: Record<string, string> = {
    changed_elsewhere:
      'Another browser took over this account in the meantime, so nothing was uploaded. Please sync again.',
    key_changed: 'Your setup has a new key, so nothing was uploaded. Please sync again to unlock it.',
    signed_out: 'You are signed out of Fistful, so nothing was uploaded. Please sync again to sign in.',
    slow_down: 'Fistful takes no more changes today, so nothing was uploaded. Please try again tomorrow.',
    version_retired:
      'Please update Monarch Uploader. Fistful does not work with this version any more, so nothing was uploaded.',
    too_large: "Fistful has no room left for this account's record of uploads, so nothing was uploaded.",
  };
  return new Error(
    messages[type ?? ''] ?? "Fistful can't be reached, so nothing was uploaded. Please try again later.",
    { cause: error },
  );
}

const toChunks = <T>(list: T[]): T[][] =>
  Array.from({ length: Math.ceil(list.length / MOST_PER_BATCH) }, (_, i) =>
    list.slice(i * MOST_PER_BATCH, (i + 1) * MOST_PER_BATCH),
  );

/** What other browsers need to know of a transaction */
const strip = ({ id, date, merchant }: StoredTransaction): StoredTransaction => ({
  id,
  date,
  merchant: merchant ?? null,
});

/**
 * Take the account's turn, and bring this browser's record of uploads up to date
 * @returns null when the user keeps no setup on Fistful. Then this browser's record is all there is.
 * @throws When it is another browser's turn, or Fistful can't be reached
 */
export async function startAccountTurn(integrationId: string, accountId: string): Promise<AccountTurn | null> {
  // Another tab removed it after this sync had started. Without its settings a balance could get the wrong sign
  if (isSetupMissing()) {
    throw new Error(
      'Your setup was removed from this browser in another tab, so nothing was uploaded. Please sync again.',
    );
  }
  const shared = getSharedSetup();
  if (!shared) return null;
  const { lock, owner } = shared;
  const generation = lock.generation ?? 0;
  const account = await lock.nameFor(`${integrationId}/${accountId}`);
  const turn = crypto.randomUUID();

  const readState = (): RecordState => readRecordState(integrationId, accountId, owner, generation);
  const changeState = (change: Partial<RecordState>): void =>
    changeRecordState(integrationId, accountId, { ...readState(), ...change });

  const write = async (batch: string, contents: BatchContents, dates: Array<string | null>): Promise<void> =>
    recordBatch(account, batch, {
      turn,
      generation,
      locked: await lock.lock(batchPlace(account, batch), contents),
      keepUntil: keepUntil(integrationId, accountId, dates),
    });

  async function readBatches(): Promise<OpenedBatch[]> {
    const batches = await readRecordedBatches(account);
    try {
      return await Promise.all(
        batches.map(async ({ id, locked, uploaded }) => ({
          id,
          uploaded,
          contents: (await lock.open(batchPlace(account, id), locked)) as BatchContents,
        })),
      );
    } catch (error) {
      debugLog('Could not open the record of uploads:', error);
      throw new FistfulRefusedError('key_changed', 200);
    }
  }

  /** What an earlier sync here could not tell */
  async function catchUp(batches: OpenedBatch[]): Promise<void> {
    for (const { batch, turn: earlier, arrived } of readState().toSettle) {
      const index = batches.findIndex(({ id }) => id === batch);
      if (index === -1 || batches[index].uploaded) continue;
      await settleBatch(account, batch, earlier, arrived);
      if (arrived) batches[index].uploaded = true;
      else batches.splice(index, 1);
    }
    for (const { batch, ids } of readState().toForget) {
      // Written before, and only the answer was lost: they may have been uploaded again since
      if (batches.some(({ id }) => id === batch)) continue;
      await write(batch, { forget: ids }, [null]);
      batches.push({ id: batch, uploaded: false, contents: { forget: ids } });
    }
    changeState({ toSettle: [], toForget: [] });
  }

  async function shareKnown(): Promise<void> {
    const unshared = readUploads(integrationId, accountId).filter(({ isShared }) => !isShared);
    for (const isOpen of [false, true]) {
      for (const uploads of toChunks(unshared.filter(({ isConfirmed }) => (isConfirmed === false) === isOpen))) {
        const list = uploads.map(strip);
        await write(
          crypto.randomUUID(),
          isOpen ? { uploads: list } : { known: list },
          list.map(({ date }) => date),
        );
      }
    }
    if (unshared.length > 0) {
      writeUploads(
        integrationId,
        accountId,
        readUploads(integrationId, accountId).map((upload) => ({ ...upload, isShared: true })),
      );
    }
  }

  async function settle(batches: string[], arrived: boolean): Promise<void> {
    // Kept first, as the page may be closed any time
    changeState({ toSettle: [...readState().toSettle, ...batches.map((batch) => ({ batch, turn, arrived }))] });
    try {
      for (const batch of batches) await settleBatch(account, batch, turn, arrived);
      changeState({ toSettle: readState().toSettle.filter(({ batch }) => !batches.includes(batch)) });
    } catch (error) {
      debugLog('Fistful will hear with the next sync what became of the upload:', error);
    }
  }

  async function recordUpload(uploads: StoredTransaction[]): Promise<RecordedUpload> {
    const written: string[] = [];
    try {
      for (const chunk of toChunks(uploads)) {
        const batch = crypto.randomUUID();
        written.push(batch);
        await write(
          batch,
          { uploads: chunk.map(strip) },
          chunk.map(({ date }) => date),
        );
      }
      if (!(await renewTurn(account, turn))) throw new FistfulRefusedError('changed_elsewhere', 200);
    } catch (error) {
      await settle(written, false);
      throw explain(error);
    }
    return { arrived: () => settle(written, true), didNotArrive: () => settle(written, false) };
  }

  const answer = await takeTurn(account, turn).catch((error) => {
    throw explain(error);
  });
  if (!answer.yours) {
    throw new Error(
      `Another browser${answer.browser ? ` (${answer.browser})` : ''} is syncing this account. ` +
        `Wait for it to finish, or try again ${describeWait(answer.secondsLeft)} if it has stopped.`,
    );
  }

  const renewing = setInterval(() => {
    renewTurn(account, turn).catch((error) => debugLog('Could not renew the turn:', error));
  }, RENEW_EVERY_MS);
  // end() never rejects: endTurn's failure is logged
  function onPageHide(): void {
    void end();
  }
  function end(): Promise<void> {
    clearInterval(renewing);
    window.removeEventListener('pagehide', onPageHide);
    return endTurn(account, turn).catch((error) => debugLog('The turn ends by itself:', error));
  }
  window.addEventListener('pagehide', onPageHide);

  try {
    startAnewIfOther(integrationId, accountId, owner, generation);
    const batches = await readBatches();
    await catchUp(batches);
    writeUploads(integrationId, accountId, mergeUploads(readUploads(integrationId, accountId), batches));
    await shareKnown();
  } catch (error) {
    if (error instanceof FistfulRefusedError && error.type === 'key_changed') dropSetupKey();
    await end();
    throw explain(error);
  }

  return {
    recordUpload,
    shareKnown,
    finish: async () => {
      await shareKnown().catch((error) => debugLog('Fistful will hear the rest with the next sync:', error));
      await end();
    },
  };
}

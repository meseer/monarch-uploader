/**
 * Account Holder
 *
 * Loads one account from its source once, holds it during the sync, and gives
 * each sink the part it asked for (ADR-021).
 *
 * @module services/common/accountHolder
 */

import { debugLog } from '../../core/utils';
import type { AccountData, AccountReader, Day, LoadRange } from '../../integrations/accountSource';
import type { SyncCallbacks } from '../../integrations/types';
import type { AccountSink, SinkSync } from '../../sinks/types';

/** A sink that does not say in this time how far back to load is left out of the sync */
const ANSWER_WITHIN_MS = 5000;

type UpdateStep = (step: string, status: 'processing' | 'success' | 'error' | 'skipped', message: string) => void;

/** A sink's part in this sync. Without a `sync` it takes none, for the reason in `error` if there is one. */
interface Part {
  sink: AccountSink;
  sync: SinkSync | null;
  error?: Error;
}

function inTime<T>(answer: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  const tooLate = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error('No answer in time')), ANSWER_WITHIN_MS);
  });
  return Promise.race([answer, tooLate]).finally(() => clearTimeout(timer));
}

async function openPart(sink: AccountSink, reader: AccountReader, monarchId?: string): Promise<Part> {
  try {
    const account = await reader.describe();
    return { sink, sync: await inTime(sink.open(account, monarchId)) };
  } catch (error) {
    debugLog(`[accountHolder] ${sink.step.name} is left out of this sync:`, error);
    return { sink, sync: null, error: error as Error };
  }
}

/** The earliest day that somebody needs */
function findRange(monarchFrom: Day | undefined, syncs: SinkSync[]): LoadRange {
  const days = [monarchFrom, ...syncs.map(({ from }) => from)].filter((day) => day !== undefined).sort();
  return { from: days[0], everything: syncs.some(({ from }) => from === undefined) };
}

const canGive = (data: AccountData, from: Day): boolean => {
  try {
    data.rows(from);
    return true;
  } catch {
    return false;
  }
};

export interface AccountHolder {
  /** Load the account, from this day on for Monarch and from further back if another sink needs it */
  loadFor(monarchFrom: Day, callbacks: SyncCallbacks): Promise<AccountData>;
  /** Give the other sinks their parts, and show how it goes. Never throws. */
  sendToSinks(updateStep: UpdateStep): Promise<void>;
}

/**
 * @param sinks - The sinks besides Monarch. They are asked right away how far back they need the account.
 * @param monarchId - Where Monarch has the account
 */
export function holdAccount(reader: AccountReader, sinks: AccountSink[], monarchId?: string): AccountHolder {
  const asked = Promise.all(sinks.map((sink) => openPart(sink, reader, monarchId)));
  const getSyncs = async (): Promise<SinkSync[]> => (await asked).flatMap(({ sync }) => (sync ? [sync] : []));
  let held: AccountData | null = null;

  return {
    async loadFor(monarchFrom, callbacks) {
      const range = findRange(monarchFrom, await getSyncs());
      held = await reader.load(range, callbacks);
      const isWider = range.everything || range.from !== monarchFrom;
      if (!isWider || canGive(held, monarchFrom) || callbacks.signal?.aborted) return held;
      // What another sink needs from further back must not cost Monarch its own days
      debugLog(`[accountHolder] Could not load from ${range.from}, trying from ${monarchFrom}`);
      return reader.load({ from: monarchFrom }, callbacks);
    },

    async sendToSinks(updateStep) {
      for (const { sink, sync, error } of await asked) {
        const { key } = sink.step;
        if (!sync) {
          if (error) updateStep(key, 'error', sink.describeProblem(error));
          else updateStep(key, 'skipped', 'Turned off');
          continue;
        }
        updateStep(key, 'processing', 'Sending transactions...');
        try {
          // The sync to Monarch can end before it loads anything
          held ??= await reader.load(findRange(undefined, await getSyncs()), { onProgress: () => {} });
          updateStep(key, 'success', await sync.send(await held.toFacts(sync.from)));
        } catch (failure) {
          debugLog(`[accountHolder] ${sink.step.name} failed:`, failure);
          updateStep(key, 'error', sink.describeProblem(failure as Error));
        }
      }
    },
  };
}

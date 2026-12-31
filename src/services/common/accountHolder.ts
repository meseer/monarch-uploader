/**
 * Account Holder
 *
 * Loads one account from its source once, holds it during the sync, and gives
 * each sink the part it asked for (ADR-021).
 *
 * @module services/common/accountHolder
 */

import { debugLog } from '../../core/utils';
import {
  loadOnce,
  type AccountData,
  type AccountReader,
  type Day,
  type FactsReader,
  type SourceRows,
} from '../../integrations/accountSource';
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

const throwIfCancelled = (signal?: AbortSignal): void => {
  if (signal?.aborted) throw new Error('Cancelled');
};

/** The same answer, or an error as soon as the user cancels */
async function unlessCancelled<T>(answer: Promise<T>, signal?: AbortSignal): Promise<T> {
  throwIfCancelled(signal);
  let cancel = (): void => {};
  const cancelled = new Promise<never>((_resolve, reject) => {
    cancel = () => reject(new Error('Cancelled'));
    signal?.addEventListener('abort', cancel);
  });
  return Promise.race([answer, cancelled]).finally(() => signal?.removeEventListener('abort', cancel));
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

const findEarliest = (days: Day[]): Day => [...days].sort()[0];

/** The rows of a day are put together once: that can take more requests, and is asked for twice below */
function keepRows(data: AccountData): AccountData {
  const kept = new Map<Day, Promise<SourceRows>>();
  return {
    ...data,
    rows(from) {
      const rows = kept.get(from) ?? (async () => data.rows(from))();
      kept.set(from, rows);
      return rows;
    },
  };
}

const canGive = async (data: AccountData, from: Day): Promise<boolean> => {
  try {
    await data.rows(from);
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
 * @param openAtMonarch - Opens it there as well, for the sinks to get what the user made of it. That is after
 *   they got the institution's part, and so after the sync to Monarch.
 */
export function holdAccount(
  reader: AccountReader,
  sinks: AccountSink[],
  monarchId?: string,
  openAtMonarch: () => Promise<FactsReader | null> = async () => null,
): AccountHolder {
  const openOnce = loadOnce(openAtMonarch);
  const asked = Promise.all(sinks.map((sink) => openPart(sink, reader, monarchId)));
  const getDays = async (): Promise<Day[]> => (await asked).flatMap(({ sync }) => (sync ? [sync.from] : []));
  let held: AccountData | null = null;

  async function sendMonarchPart(sink: AccountSink): Promise<void> {
    const atMonarch = await openOnce();
    const sync = atMonarch && (await sink.open(await atMonarch.describe(), monarchId));
    if (!sync) return;
    const data = await atMonarch.load(sync.from, { onProgress: () => {} });
    await sync.send(await data.toFacts(sync.from));
  }

  return {
    async loadFor(monarchFrom, callbacks) {
      const from = findEarliest([monarchFrom, ...(await unlessCancelled(getDays(), callbacks.signal))]);
      throwIfCancelled(callbacks.signal);
      held = keepRows(await reader.load(from, callbacks));
      if (from === monarchFrom || callbacks.signal?.aborted || (await canGive(held, monarchFrom))) return held;
      // What another sink needs from further back must not cost Monarch its own days
      debugLog(`[accountHolder] Could not load from ${from}, trying from ${monarchFrom}`);
      return reader.load(monarchFrom, callbacks);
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
          held ??= await reader.load(findEarliest(await getDays()), { onProgress: () => {} });
          const message = await sync.send(await held.toFacts(sync.from));
          await sendMonarchPart(sink);
          updateStep(key, 'success', message);
        } catch (failure) {
          debugLog(`[accountHolder] ${sink.step.name} failed:`, failure);
          updateStep(key, 'error', sink.describeProblem(failure as Error));
        }
      }
    },
  };
}

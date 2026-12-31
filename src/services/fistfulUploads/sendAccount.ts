/**
 * Send Account
 *
 * One sync of one account to Fistful, in steps that can each be repeated.
 * Fistful says how far back to read; the first time that is everything.
 */

import { sendSyncStep } from '../../api/fistfulUploads';
import type { AccountFacts, BankAccount } from './bankFacts';
import { createSealer, type SealedTransaction, type UploadKeys } from './sealedRows';

const ROWS_PER_STEP = 200;
const SNAPSHOTS_PER_STEP = 100;
const BYTES_PER_STEP = 900_000;
const MOST_SKIPPED = 500;

export interface SendResult {
  added: number;
  changed: number;
}

/** Split into steps by count and by size. No row is cut. */
export function split<T>(rows: T[], most: number): T[][] {
  const steps: T[][] = [];
  let size = 0;
  for (const row of rows) {
    const bytes = JSON.stringify(row).length + 1;
    const step = steps.at(-1);
    if (!step || step.length >= most || size + bytes > BYTES_PER_STEP) {
      steps.push([row]);
      size = bytes;
    } else {
      step.push(row);
      size += bytes;
    }
  }
  return steps;
}

/** The institution's own record of a row can be too big to send. The row goes without it. */
function withoutHugeRecord({ raw, ...row }: SealedTransaction): SealedTransaction {
  return raw && raw.data.length <= BYTES_PER_STEP / 2 ? { ...row, raw } : row;
}

/** A sync that Fistful knows of, and that has sent nothing but the account yet */
export interface OpenSync {
  /** The first month (YYYY-MM) that Fistful wants. Without it, everything. */
  fetchFrom?: string;
  send(facts: AccountFacts): Promise<SendResult>;
}

/** @throws {FistfulRefusedError} key_changed: the household has a new key, which the user's own devices give */
export async function openSync(keys: UploadKeys, account: BankAccount): Promise<OpenSync> {
  const sync = crypto.randomUUID();
  const sealer = await createSealer(keys);
  const { envelope } = sealer;
  const send = (path: string, step: object): Promise<Record<string, unknown>> =>
    sendSyncStep(keys.household, path, step);

  const sealedAccount = await sealer.sealAccount(account);
  const { fetchFrom } = await send(sync, { envelope, account: sealedAccount });
  return {
    fetchFrom: typeof fetchFrom === 'string' ? fetchFrom : undefined,
    send: (facts) => sendFacts(facts, sync, sealer, sealedAccount.tag, send),
  };
}

type Sealer = Awaited<ReturnType<typeof createSealer>>;

async function sendFacts(
  facts: AccountFacts,
  sync: string,
  sealer: Sealer,
  accountTag: string,
  send: (path: string, step: object) => Promise<Record<string, unknown>>,
): Promise<SendResult> {
  const { envelope } = sealer;
  const rows = (await sealer.sealTransactions(accountTag, facts.transactions)).map(withoutHugeRecord);
  const sealedSnapshots = await sealer.sealSnapshots(accountTag, [
    ...facts.balances,
    ...(facts.holdings ? [facts.holdings] : []),
  ]);
  const steps = [
    ...split(rows, ROWS_PER_STEP).map((transactions) => ({ transactions })),
    ...split(sealedSnapshots, SNAPSHOTS_PER_STEP).map((snapshots) => ({ snapshots })),
  ];
  const result: SendResult = { added: 0, changed: 0 };
  for (const [index, step] of steps.entries()) {
    const answer = await send(`${sync}/parts/${index + 1}`, { envelope, ...step });
    result.added += Number(answer.added) || 0;
    result.changed += Number(answer.changed) || 0;
  }

  // The report is cut, but not how far back the next sync goes
  const skipped = facts.skipped.slice(0, MOST_SKIPPED);
  await send(`${sync}/finish`, {
    from: facts.from,
    complete: facts.complete,
    rows: rows.length,
    openTags: rows.filter(({ status }) => status !== 'posted').map(({ tag }) => tag),
    ...(skipped.length > 0
      ? {
          // A row without a date could be from any month
          skippedFrom: facts.skipped.map(({ date }) => date?.slice(0, 7) ?? facts.from).sort()[0],
          report: { envelope, lock: await sealer.sealReport(accountTag, sync, skipped) },
        }
      : {}),
  });
  return result;
}

/** @param read - Reads the account from this month (YYYY-MM) on, or all of it */
export async function sendAccount(
  keys: UploadKeys,
  account: BankAccount,
  read: (from?: string) => Promise<AccountFacts>,
): Promise<SendResult> {
  const { fetchFrom, send } = await openSync(keys, account);
  return send(await read(fetchFrom));
}

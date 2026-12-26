/**
 * Account Record
 *
 * What was uploaded to Monarch for one account, as this browser has it, put
 * together with the record that Fistful keeps for all of the user's browsers
 * (ADR-013). Nothing in here asks Fistful anything.
 *
 * Fistful's record is a list of batches in the order they were written:
 * transactions that were about to be uploaded, transactions that a browser knew
 * already, and ids that the user wants to upload again.
 */

import accountService from '../common/accountService';
import { formatDaysAgoLocal, formatDaysBeforeDate, getTodayLocal } from '../../core/utils';
import {
  applyRetentionLimits,
  getRetentionSettingsFromAccount,
  mergeNewestFirstRuns,
  type StoredTransaction,
} from '../../utils/transactionStorage';

/** Kept with an account in this browser, and never part of the setup */
export const UPLOAD_RECORD_FIELDS = ['uploadedTransactions', 'uploadRecord'];

/** Fistful keeps nothing for ever, so this stands for no limit */
const UNLIMITED_DAYS = 730;

export type BatchContents = { uploads: StoredTransaction[] } | { known: StoredTransaction[] } | { forget: string[] };

export interface OpenedBatch {
  id: string;
  uploaded: boolean;
  contents: BatchContents;
}

/** What this browser still has to tell Fistful, and which record it told so far */
export interface RecordState {
  owner: string;
  generation: number;
  /** What became of uploads, where Fistful did not hear it. Only the turn that wrote them down can say so. */
  toSettle: Array<{ batch: string; turn: string; arrived: boolean }>;
  /** Deleted by the user, so that they are uploaded again */
  toForget: Array<{ batch: string; ids: string[] }>;
}

const readAccount = (integrationId: string, accountId: string): Record<string, unknown> =>
  accountService.getAccountData(integrationId, accountId) ?? {};

export function readUploads(integrationId: string, accountId: string): StoredTransaction[] {
  const stored = readAccount(integrationId, accountId).uploadedTransactions;
  // Old versions stored the ids alone
  return Array.isArray(stored)
    ? stored.map((entry: unknown) =>
        typeof entry === 'object' && entry !== null
          ? (entry as StoredTransaction)
          : { id: String(entry), date: null, merchant: null },
      )
    : [];
}

export function writeUploads(integrationId: string, accountId: string, uploads: StoredTransaction[]): void {
  const settings = getRetentionSettingsFromAccount(readAccount(integrationId, accountId));
  accountService.updateAccountInList(integrationId, accountId, {
    uploadedTransactions: applyRetentionLimits(uploads, settings),
  });
}

export function readRecordState(
  integrationId: string,
  accountId: string,
  owner: string,
  generation: number,
): RecordState {
  const state = readAccount(integrationId, accountId).uploadRecord as RecordState | undefined;
  if (state?.owner === owner && state.generation === generation) return state;
  return {
    owner,
    generation,
    toSettle: [],
    toForget: [],
  };
}

export function changeRecordState(integrationId: string, accountId: string, state: RecordState): void {
  accountService.updateAccountInList(integrationId, accountId, { uploadRecord: state });
}

/** Another person's record, or a new one after a new key, has none of what this browser told before */
export function startAnewIfOther(integrationId: string, accountId: string, owner: string, generation: number): void {
  const state = readAccount(integrationId, accountId).uploadRecord as RecordState | undefined;
  if (state?.owner === owner && state.generation === generation) return;
  writeUploads(
    integrationId,
    accountId,
    readUploads(integrationId, accountId).map(({ isShared: _isShared, ...upload }) => upload),
  );
  changeRecordState(integrationId, accountId, readRecordState(integrationId, accountId, owner, generation));
}

/** What the batches come to, one after the other */
function replay(batches: OpenedBatch[]): { recorded: StoredTransaction[]; forgotten: Set<string> } {
  let recorded: StoredTransaction[] = [];
  const forgotten = new Set<string>();
  for (const { contents, uploaded } of batches) {
    if ('forget' in contents) {
      const ids = new Set(contents.forget);
      recorded = recorded.filter(({ id }) => !ids.has(id));
      ids.forEach((id) => forgotten.add(id));
      continue;
    }
    const isOpen = 'uploads' in contents && !uploaded;
    for (const upload of 'uploads' in contents ? contents.uploads : contents.known) {
      recorded.push({ ...upload, ...(isOpen ? { isConfirmed: false } : {}) });
      forgotten.delete(upload.id);
    }
  }
  return { recorded, forgotten };
}

/**
 * Bring this browser's list in line with Fistful's record. What only this
 * browser knows stays without `isShared`. Something that Fistful does not have
 * any more is dropped only if the user deleted it, never because it is missing.
 */
export function mergeUploads(here: StoredTransaction[], batches: OpenedBatch[]): StoredTransaction[] {
  const { recorded, forgotten } = replay(batches);
  const byId = new Map<string, StoredTransaction[]>();
  recorded.forEach((upload) => byId.set(upload.id, [...(byId.get(upload.id) ?? []), upload]));

  const merged = here.flatMap(({ isShared, isConfirmed, ...upload }): StoredTransaction[] => {
    // Two equal ids are two transactions, so each takes one
    const match = byId.get(upload.id)?.shift();
    if (match) return [{ ...upload, isShared: true, ...(match.isConfirmed === false ? { isConfirmed: false } : {}) }];
    if (isShared && forgotten.has(upload.id)) return [];
    return [{ ...upload, ...(isShared ? { isShared } : {}), ...(isConfirmed === false ? { isConfirmed } : {}) }];
  });
  const added = [...byId.values()]
    .flat()
    .map((upload): StoredTransaction => ({ ...upload, isShared: true }))
    .sort((a, b) => (b.date ?? '').localeCompare(a.date ?? ''));
  return mergeNewestFirstRuns(merged, added);
}

/** The last day on which a sync can still come across them */
export function keepUntil(integrationId: string, accountId: string, dates: Array<string | null>): string {
  const { days } = getRetentionSettingsFromAccount(readAccount(integrationId, accountId));
  const today = getTodayLocal();
  const newest = dates.reduce<string>((latest, date) => (date && date > latest ? date : latest), '') || today;
  const last = formatDaysBeforeDate(newest, -((days > 0 ? days : UNLIMITED_DAYS) + 1));
  // Not before tomorrow, wherever the server's day begins
  const tomorrow = formatDaysAgoLocal(-1);
  return last > tomorrow ? last : tomorrow;
}

/**
 * The user wants these uploaded again. Other browsers hear of it with the next sync here.
 * @param ids - All of them when left out
 */
export function forgetUploads(integrationId: string, accountId: string, ids?: Set<string>): boolean {
  const uploads = readUploads(integrationId, accountId);
  const isGone = ({ id }: StoredTransaction): boolean => !ids || ids.has(id);
  const shared = [...new Set(uploads.filter((upload) => isGone(upload) && upload.isShared).map(({ id }) => id))];
  const state = readAccount(integrationId, accountId).uploadRecord as RecordState | undefined;
  return accountService.updateAccountInList(integrationId, accountId, {
    uploadedTransactions: uploads.filter((upload) => !isGone(upload)),
    ...(state && shared.length > 0
      ? { uploadRecord: { ...state, toForget: [...state.toForget, { batch: crypto.randomUUID(), ids: shared }] } }
      : {}),
  });
}

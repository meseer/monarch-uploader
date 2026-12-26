/**
 * Fistful API client: whose turn it is to sync an account, and the record of
 * what was uploaded to Monarch. An account is only a code to Fistful, and the
 * record is locked.
 */

import { callFistful, expectAnswer } from './fistfulSetup';

export interface Turn {
  yours: boolean;
  /** Until it ends by itself */
  secondsLeft: number;
  /** Who has it, if it isn't ours */
  browser?: string;
}

export interface RecordedBatch {
  id: string;
  locked: string;
  /** False: nobody said that it arrived in Monarch */
  uploaded: boolean;
}

async function askForTurn(account: string, turn: string, renew: boolean): Promise<Turn> {
  const body = await callFistful('PUT', `accounts/${account}/turns/${turn}`, { renew });
  expectAnswer(typeof body.yours === 'boolean' && typeof body.secondsLeft === 'number');
  return body as unknown as Turn;
}

export const takeTurn = (account: string, turn: string): Promise<Turn> => askForTurn(account, turn, false);

/** Never takes a new one. A page that slept through somebody else's sync has to learn that its own is over. */
export const renewTurn = async (account: string, turn: string): Promise<boolean> =>
  (await askForTurn(account, turn, true)).yours;

export async function endTurn(account: string, turn: string): Promise<void> {
  await callFistful('DELETE', `accounts/${account}/turns/${turn}`);
}

/** Oldest first */
export async function readRecordedBatches(account: string): Promise<RecordedBatch[]> {
  const body = await callFistful('GET', `accounts/${account}/batches`);
  expectAnswer(Array.isArray(body.batches));
  return body.batches as RecordedBatch[];
}

/** Refused with changed_elsewhere when the turn is over */
export async function recordBatch(
  account: string,
  batch: string,
  data: {
    turn: string;
    generation: number;
    locked: string;
    keepUntil: string;
  },
): Promise<void> {
  await callFistful('PUT', `accounts/${account}/batches/${batch}`, data);
}

/** @param arrived - False removes the batch, so its transactions can be uploaded again */
export async function settleBatch(account: string, batch: string, turn: string, arrived: boolean): Promise<void> {
  await callFistful('PUT', `accounts/${account}/batches/${batch}/outcome`, { turn, arrived });
}

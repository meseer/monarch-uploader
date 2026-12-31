import { FistfulRefusedError } from '../../../src/api/fistfulSetup';
import { STORAGE } from '../../../src/core/config';
import { openSync } from '../../../src/services/fistfulUploads/sendAccount';
import { isSentToFistful, sendAccountWithProgress } from '../../../src/services/fistfulUploads/sendStep';
import { getUploadKeys, storeUploadKeys } from '../../../src/services/fistfulUploads/uploadKeys';
import { createFakeFistful } from '../../helpers/fakeFistful';
import { UPLOAD_KEYS } from '../../helpers/uploadKeys';

vi.mock('../../../src/services/fistfulUploads/sendAccount', () => ({ openSync: vi.fn() }));

describe('the Fistful step of a sync', () => {
  const reader = { describeAccount: vi.fn(async () => ({ name: 'Red' })), read: vi.fn() };
  let stored;
  let updateStep;

  beforeEach(() => {
    stored = {};
    createFakeFistful().use(stored);
    updateStep = vi.fn();
    storeUploadKeys(UPLOAD_KEYS);
  });

  const run = () => sendAccountWithProgress(reader, {}, { accountId: '9', number: '51' }, 'My card', updateStep);
  const lastStep = () => updateStep.mock.lastCall;

  it('is there only when the user turned it on and the institution can do it', () => {
    expect([isSentToFistful(reader), isSentToFistful(undefined)]).toEqual([true, false]);
    storeUploadKeys(null);
    expect(isSentToFistful(reader)).toBe(false);
  });

  it('does nothing when it was turned off meanwhile', async () => {
    storeUploadKeys(null);
    await run();
    expect(updateStep).not.toHaveBeenCalled();
  });

  it('says so when it was turned off while the account was described', async () => {
    reader.describeAccount.mockImplementationOnce(async () => {
      storeUploadKeys(null);
      return { name: 'Red' };
    });
    await run();
    expect(lastStep()).toEqual(['9', 'fistful', 'skipped', 'Turned off']);
    expect(reader.read).not.toHaveBeenCalled();
  });

  it.each(['no JSON', '{}', '{"uploads":{"household":"h","generation":1,"publicKey":"00","tagSecret":"00"}}'])(
    'is off when what is stored is %s',
    (value) => {
      stored[STORAGE.FISTFUL_UPLOADS] = value;
      expect(getUploadKeys()).toBeNull();
    },
  );

  it.each([
    [{ added: 3, changed: 0 }, '3 new'],
    [{ added: 2, changed: 1 }, '2 new, 1 updated'],
    [{ added: 0, changed: 0 }, 'Up to date'],
  ])('shows %j as "%s"', async (result, text) => {
    openSync.mockResolvedValueOnce({ send: async () => result });
    await run();
    expect(updateStep.mock.calls[0]).toEqual(['9', 'fistful', 'processing', 'Sending transactions...']);
    expect(lastStep()).toEqual(['9', 'fistful', 'success', text]);
  });

  it('reads the account from the month that Fistful asks for', async () => {
    openSync.mockResolvedValueOnce({ fetchFrom: '2026-02', send: async () => ({ added: 0, changed: 0 }) });
    await run();
    expect(reader.read).toHaveBeenCalledWith({}, '9', '2026-02');
    expect(reader.describeAccount).toHaveBeenCalledWith({}, '9', 'My card', { number: '51' });
  });

  it.each([
    [new FistfulRefusedError('key_changed', 409), /encryption key has changed/],
    [new Error('No connection'), /No connection\nWill retry on the next sync/],
  ])('shows a failure, and throws nothing', async (error, text) => {
    openSync.mockRejectedValueOnce(error);
    await run();
    expect(lastStep()).toEqual(['9', 'fistful', 'error', expect.stringMatching(text)]);
  });
});

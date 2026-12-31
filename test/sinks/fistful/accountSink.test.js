import { FistfulRefusedError } from '../../../src/api/fistfulSetup';
import { openSync } from '../../../src/services/fistfulUploads/sendAccount';
import { storeUploadKeys } from '../../../src/services/fistfulUploads/uploadKeys';
import { fistfulSink } from '../../../src/sinks/fistful/accountSink';
import { createFakeFistful } from '../../helpers/fakeFistful';
import { UPLOAD_KEYS } from '../../helpers/uploadKeys';

vi.mock('../../../src/services/fistfulUploads/sendAccount', () => ({ openSync: vi.fn() }));

describe('Fistful as a sink', () => {
  const account = { institution: 'mbna', number: '9', name: 'Red' };

  beforeEach(() => {
    createFakeFistful().use({});
    storeUploadKeys(UPLOAD_KEYS);
  });

  it('takes no part when it is turned off', async () => {
    storeUploadKeys(null);
    expect(await fistfulSink.open(account)).toBeNull();
    expect(openSync).not.toHaveBeenCalled();
  });

  it('asks for whole months, from the one that Fistful names', async () => {
    openSync.mockResolvedValueOnce({ fetchFrom: '2026-02', send: vi.fn() });
    expect((await fistfulSink.open(account)).from).toBe('2026-02-01');
    expect(openSync).toHaveBeenCalledWith(UPLOAD_KEYS, account);
  });

  it.each([
    [{ added: 3, changed: 0 }, '3 new'],
    [{ added: 2, changed: 1 }, '2 new, 1 updated'],
    [{ added: 0, changed: 4 }, '4 updated'],
    [{ added: 0, changed: 0 }, 'Up to date'],
  ])('says %j as "%s"', async (result, text) => {
    const send = vi.fn(async () => result);
    openSync.mockResolvedValueOnce({ fetchFrom: '2026-02', send });
    const sync = await fistfulSink.open(account);
    expect(await sync.send({ transactions: [] })).toBe(text);
    expect(send).toHaveBeenCalledWith({ transactions: [] });
  });

  it.each([
    [new FistfulRefusedError('key_changed', 409), /encryption key has changed/],
    [new FistfulRefusedError('something_new', 400), /Will retry on the next sync/],
    [new Error('No connection'), /^No connection\nWill retry on the next sync$/],
  ])('says what the user can do about %s', (error, text) => {
    expect(fistfulSink.describeProblem(error)).toMatch(text);
  });
});

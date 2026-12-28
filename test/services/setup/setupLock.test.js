import { webcrypto } from 'node:crypto';
import {
  batchPlace,
  createHandover,
  createSetupLock,
  newHandoverCode,
  partPlace,
} from '../../../src/services/setup/setupLock';

// Made with Fistful's own code, so both sides have to agree on every byte
const KNOWN = {
  code: 'abababababababababababababababababababababababababababababababab',
  id: '23e0804dafc3ef01fcf70e47a8003d9f',
  handedOver:
    '016920bdfdb650270327e932f263362be167afef87755a4ddc3e45364a7f11689f7907f2f5f249c633446d8296c0f1f5d5d22e3404067d768f92a5aa1dcd94d0fe52d27d31c2fdf40ee2e0931d4ba0a03e634653e95f18392a90ba794ffc4534fe864608a3b3a07d84f41eec446d3f7758905a0d1bd82941ab44ba9077a290bf6fdbef6aee536dd20b3a7b2677091ec3af58bd364c073ee75f5b3b6bfe',
  name: 'account-questrade-51234567',
  partId: '646332e42f2fcb74c5535b6db556c8a4',
  locked:
    '016c2274f545c36bec63cfb40d475fe2f4f7af069f966b390e8b0c5ead1853e57e670af06129ec857cfa489e3c9fea151ea98f6b51f98fb008c4c20150ba23da74e905cb64f77654da050b1a8e861942df7ff0c6ae29fd4a6eebab4f3abbb839ebf9c3493a607db5eae79fb42c6c1fb40b82a244465f1acdd522996f38677ff27eb2a071c4b0b1d466cb8d390214487b167deb862fc201f679db2f2a42',
};
const KEY = '000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f';

beforeAll(() => vi.stubGlobal('crypto', webcrypto));
afterAll(() => vi.unstubAllGlobals());

describe('setup lock', () => {
  it('opens what fistful.app left, and what it locked', async () => {
    const handover = await createHandover(KNOWN.code);
    expect(handover.id).toBe(KNOWN.id);
    const { lock, uploads } = await handover.open(KNOWN.handedOver);
    expect(uploads).toBeUndefined();
    expect(await lock.nameFor(KNOWN.name)).toBe(KNOWN.partId);
    expect(await lock.open(partPlace(KNOWN.partId, 1), KNOWN.locked)).toEqual({
      name: KNOWN.name,
      contents: { note: 'é' },
    });
    await expect(lock.open(partPlace(KNOWN.partId, 2), KNOWN.locked)).rejects.toThrow();
    await expect(lock.open(batchPlace(KNOWN.partId, '1'), KNOWN.locked)).rejects.toThrow();
  });

  it('opens its own again, in its own place only', async () => {
    const lock = await createSetupLock(KEY);
    const locked = await lock.lock('here', { a: 1 });
    expect(await lock.open('here', locked)).toEqual({ a: 1 });
    await expect(lock.open('there', locked)).rejects.toThrow();
    expect(await lock.lock('here', { a: 1 })).not.toBe(locked);
  });

  it('hides how long the contents are', async () => {
    const lock = await createSetupLock(KEY);
    const lengths = await Promise.all(
      ['Al', 'Alexandria'].map(async (name) => (await lock.lock('p', { name })).length),
    );
    expect(lengths[0]).toBe(lengths[1]);
    expect((await lock.lock('p', { text: 'x'.repeat(5000) })).length).toBe(2 * (1 + 12 + 5120 + 16));
  });

  it.each([
    ['a code for another window', async () => (await createHandover(newHandoverCode())).open(KNOWN.handedOver)],
    [
      'a newer format',
      async () => (await createSetupLock(KEY)).open(partPlace(KNOWN.partId, 1), `02${KNOWN.locked.slice(2)}`),
    ],
    ['something that is not hex', async () => (await createSetupLock(KEY)).open('p', 'zz')],
    ['a key of the wrong length', () => createSetupLock('00')],
  ])('refuses %s', async (_what, act) => {
    await expect(act()).rejects.toThrow();
  });
});

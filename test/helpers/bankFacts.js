import { webcrypto } from 'node:crypto';

/** For the tests of what an institution says for Fistful: a fixed day, and ids that can be made */
export function useBankDay(now) {
  beforeAll(() => vi.stubGlobal('crypto', webcrypto));
  afterAll(() => vi.unstubAllGlobals());
  beforeEach(() => vi.useFakeTimers({ now: new Date(now), toFake: ['Date'] }));
  afterEach(() => vi.useRealTimers());
}

/** A row without what the tests don't look at */
export const withoutRaw = ({ raw: _raw, ...row }) => row;

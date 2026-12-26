import {
  countDevice,
  disconnectFistful,
  finishFirstFistfulOffer,
  getFistfulConnection,
  isFirstFistfulOfferDone,
  isFistfulEnabled,
  waitForFistfulConnection,
} from '../../src/services/fistful';
import * as api from '../../src/api/fistful';
import scriptInfo from '../../src/scriptInfo.json';

vi.mock('../../src/api/fistful', () => ({
  fetchFistfulConnection: vi.fn(),
  deleteFistfulConnection: vi.fn(),
  reportFistfulUse: vi.fn(),
  FistfulUpdateNeededError: class extends Error {},
}));

const CONNECTION = { personName: 'Sam Maple', browserLabel: 'Firefox', expiresAt: '2026-06-30T00:00:00.000Z' };

describe('Fistful service', () => {
  let store;

  beforeEach(() => {
    vi.clearAllMocks();
    store = {};
    global.GM_getValue = vi.fn((key, fallback) => (key in store ? store[key] : fallback));
    global.GM_setValue = vi.fn((key, value) => {
      store[key] = value;
    });
    api.reportFistfulUse.mockResolvedValue(undefined);
    api.fetchFistfulConnection.mockResolvedValue(null);
    api.deleteFistfulConnection.mockResolvedValue(undefined);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('remembers that the offer before the first sync was answered', () => {
    expect(isFirstFistfulOfferDone()).toBe(false);
    finishFirstFistfulOffer();
    expect(isFirstFistfulOfferDone()).toBe(true);
  });

  describe('counting devices', () => {
    const sent = () => api.reportFistfulUse.mock.calls;
    const at = (time) => vi.setSystemTime(new Date(time));
    beforeEach(() => vi.useFakeTimers({ now: new Date('2026-12-26T10:00:00Z'), toFake: ['Date'] }));

    it('sends one random number, once a day, signed in or not', async () => {
      for (const signedIn of [false, true]) {
        store = {};
        api.reportFistfulUse.mockClear();
        at('2026-12-26T10:00:00Z');
        await countDevice(signedIn);
        await countDevice(signedIn);
        expect(sent()).toEqual([
          [expect.stringMatching(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/), signedIn],
        ]);
        at('2026-12-27T10:00:00Z');
        await countDevice(signedIn);
        expect(sent()).toHaveLength(2);
        expect(sent()[1]).toEqual(sent()[0]);
      }
    });

    it('says at once when somebody signs in or out, with the same number', async () => {
      await countDevice(false);
      await countDevice(true);
      await countDevice(false);
      const [[device]] = sent();
      expect(sent()).toEqual([
        [device, false],
        [device, true],
        [device, false],
      ]);
    });

    it('says at once that the script was updated, and keeps the number of an older version', async () => {
      store = { fistful_device: { id: 'from-before', sentOn: '2026-12-26' } };
      await countDevice(false);
      expect(sent()).toEqual([['from-before', false]]);
      store.fistful_device.version = '12.6.0';
      await countDevice(false);
      expect(sent()).toHaveLength(2);
      expect(store.fistful_device).toEqual({
        id: 'from-before',
        sentOn: '2026-12-26',
        signedIn: false,
        version: scriptInfo.version,
      });
    });

    it('keeps the number and tries again when it did not get through', async () => {
      api.reportFistfulUse.mockRejectedValueOnce(new Error('offline'));
      await expect(countDevice(false)).resolves.toBeUndefined();
      await countDevice(false);
      expect(sent()).toHaveLength(2);
      expect(sent()[1]).toEqual(sent()[0]);
    });

    it('tells a sign-in during a slow count last', async () => {
      let answer;
      api.reportFistfulUse.mockReturnValueOnce(
        new Promise((resolve) => {
          answer = resolve;
        }),
      );
      const counted = countDevice(false);
      const signedIn = countDevice(true);
      await vi.waitFor(() => expect(sent()).toHaveLength(1));
      answer();
      await Promise.all([counted, signedIn]);
      expect(sent().map(([, state]) => state)).toEqual([false, true]);
      expect(store.fistful_device.signedIn).toBe(true);
    });

    it('does not throw when the storage fails', async () => {
      global.GM_setValue = vi.fn(() => {
        throw new Error('no storage');
      });
      await expect(countDevice(false)).resolves.toBeUndefined();
    });
  });

  describe('on and off', () => {
    it('is off until somebody is signed in, and stores nothing else', async () => {
      expect(isFistfulEnabled()).toBe(false);
      api.fetchFistfulConnection.mockResolvedValue(CONNECTION);
      await getFistfulConnection();
      expect(store).toEqual({ fistful_enabled: true });
    });

    it('writes nothing while the answer stays the same', async () => {
      await getFistfulConnection();
      expect(GM_setValue).not.toHaveBeenCalled();
    });

    it('goes off when the connection has ended elsewhere', async () => {
      store = { fistful_enabled: true };
      await getFistfulConnection();
      expect(isFistfulEnabled()).toBe(false);
    });

    it('goes off when the user signs out', async () => {
      store = { fistful_enabled: true };
      await disconnectFistful();
      expect(api.deleteFistfulConnection).toHaveBeenCalledTimes(1);
      expect(isFistfulEnabled()).toBe(false);
    });

    it('stays on when signing out did not reach Fistful, or asking did not', async () => {
      store = { fistful_enabled: true };
      api.deleteFistfulConnection.mockRejectedValue(new Error('offline'));
      api.fetchFistfulConnection.mockRejectedValue(new Error('offline'));
      await expect(disconnectFistful()).rejects.toThrow('offline');
      await expect(getFistfulConnection()).rejects.toThrow('offline');
      expect(isFistfulEnabled()).toBe(true);
    });
  });

  describe('waitForFistfulConnection', () => {
    beforeEach(() => vi.useFakeTimers());
    afterEach(() => vi.useRealTimers());

    it('asks every two seconds until this browser is connected', async () => {
      api.fetchFistfulConnection
        .mockResolvedValueOnce(null)
        .mockRejectedValueOnce(new Error('offline'))
        .mockResolvedValueOnce(CONNECTION);
      const waiting = waitForFistfulConnection(new AbortController().signal);
      await vi.advanceTimersByTimeAsync(4000);
      await expect(waiting).resolves.toBe(CONNECTION);
      expect(api.fetchFistfulConnection).toHaveBeenCalledTimes(3);
      expect(isFistfulEnabled()).toBe(true);
    });

    it('stops asking when this version is too old', async () => {
      api.fetchFistfulConnection.mockRejectedValue(new api.FistfulUpdateNeededError());
      await expect(waitForFistfulConnection(new AbortController().signal)).rejects.toBeInstanceOf(
        api.FistfulUpdateNeededError,
      );
      expect(api.fetchFistfulConnection).toHaveBeenCalledTimes(1);
    });

    it('stops asking at once when cancelled', async () => {
      const wait = new AbortController();
      const waiting = waitForFistfulConnection(wait.signal);
      await vi.advanceTimersByTimeAsync(100);
      wait.abort();
      await expect(waiting).resolves.toBeNull();
      await vi.advanceTimersByTimeAsync(10000);
      expect(api.fetchFistfulConnection).toHaveBeenCalledTimes(1);
    });

    it('stops at once even while a request hangs', async () => {
      api.fetchFistfulConnection.mockReturnValue(new Promise(() => {}));
      const wait = new AbortController();
      const waiting = waitForFistfulConnection(wait.signal);
      await vi.advanceTimersByTimeAsync(100);
      wait.abort();
      await expect(waiting).resolves.toBeNull();
    });

    it('ignores an answer that arrives after it was cancelled', async () => {
      const wait = new AbortController();
      api.fetchFistfulConnection.mockImplementation(async () => {
        wait.abort();
        return CONNECTION;
      });
      await expect(waitForFistfulConnection(wait.signal)).resolves.toBeNull();
    });

    it('gives up after ten minutes', async () => {
      const waiting = waitForFistfulConnection(new AbortController().signal);
      await vi.advanceTimersByTimeAsync(10 * 60 * 1000);
      await expect(waiting).resolves.toBeNull();
    });
  });
});

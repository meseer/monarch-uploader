import {
  disconnectFistful, getFistfulConnection, isFistfulEnabled, isFistfulOfferSnoozed, snoozeFistfulOffer, waitForFistfulConnection,
} from '../../src/services/fistful';
import * as api from '../../src/api/fistful';

vi.mock('../../src/api/fistful', () => ({
  fetchFistfulConnection: vi.fn(),
  deleteFistfulConnection: vi.fn(),
  FistfulUpdateNeededError: class extends Error {},
}));

const CONNECTION = { personName: 'Sam Maple', browserLabel: 'Firefox', expiresAt: '2026-06-30T00:00:00.000Z' };

describe('Fistful service', () => {
  let store;

  beforeEach(() => {
    vi.clearAllMocks();
    store = {};
    global.GM_getValue = vi.fn((key, fallback) => (key in store ? store[key] : fallback));
    global.GM_setValue = vi.fn((key, value) => { store[key] = value; });
    api.fetchFistfulConnection.mockResolvedValue(null);
    api.deleteFistfulConnection.mockResolvedValue(undefined);
  });

  afterEach(() => { vi.useRealTimers(); });

  it('leaves the user alone with the offer for 30 days after "Not now"', () => {
    vi.useFakeTimers();
    expect(isFistfulOfferSnoozed()).toBe(false);
    snoozeFistfulOffer();
    vi.advanceTimersByTime(30 * 24 * 60 * 60 * 1000 - 1);
    expect(isFistfulOfferSnoozed()).toBe(true);
    vi.advanceTimersByTime(1);
    expect(isFistfulOfferSnoozed()).toBe(false);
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
      await expect(waitForFistfulConnection(new AbortController().signal)).rejects.toBeInstanceOf(api.FistfulUpdateNeededError);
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
      api.fetchFistfulConnection.mockImplementation(async () => { wait.abort(); return CONNECTION; });
      await expect(waitForFistfulConnection(wait.signal)).resolves.toBeNull();
    });

    it('gives up after ten minutes', async () => {
      const waiting = waitForFistfulConnection(new AbortController().signal);
      await vi.advanceTimersByTimeAsync(10 * 60 * 1000);
      await expect(waiting).resolves.toBeNull();
    });
  });
});

import {
  disableFistful, disconnectFistful, enableFistful, getFistfulConnection, isFistfulEnabled, waitForFistfulConnection,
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

  describe('on and off', () => {
    it('is off until the user turns it on', () => {
      expect(isFistfulEnabled()).toBe(false);
      enableFistful();
      expect(isFistfulEnabled()).toBe(true);
    });

    it('stores only the choice', async () => {
      enableFistful();
      api.fetchFistfulConnection.mockResolvedValue(CONNECTION);
      await getFistfulConnection();
      await waitForFistfulConnection(new AbortController().signal);
      expect(store).toEqual({ fistful_enabled: true });
    });

    it('ends the connection when turned off', async () => {
      enableFistful();
      await expect(disableFistful()).resolves.toBe(true);
      expect(isFistfulEnabled()).toBe(false);
      expect(api.deleteFistfulConnection).toHaveBeenCalledTimes(1);
    });

    it('turns off even when Fistful cannot be reached, and says so', async () => {
      enableFistful();
      api.deleteFistfulConnection.mockRejectedValue(new Error('offline'));
      await expect(disableFistful()).resolves.toBe(false);
      expect(isFistfulEnabled()).toBe(false);
    });
  });

  it('disconnects without turning Fistful off', async () => {
    enableFistful();
    await disconnectFistful();
    expect(api.deleteFistfulConnection).toHaveBeenCalledTimes(1);
    expect(isFistfulEnabled()).toBe(true);
  });

  it('asks about the connection only after a disconnect under way has finished', async () => {
    let finish;
    api.deleteFistfulConnection.mockReturnValue(new Promise((resolve) => { finish = resolve; }));
    const off = disableFistful();
    enableFistful();
    const asked = getFistfulConnection();
    await Promise.resolve();
    expect(api.fetchFistfulConnection).not.toHaveBeenCalled();
    finish();
    await expect(off).resolves.toBe(true);
    await expect(asked).resolves.toBeNull();
    expect(isFistfulEnabled()).toBe(true);
  });

  it('asks again after a disconnect that failed', async () => {
    api.deleteFistfulConnection.mockRejectedValue(new Error('offline'));
    api.fetchFistfulConnection.mockResolvedValue(CONNECTION);
    await expect(disconnectFistful()).rejects.toThrow('offline');
    await expect(getFistfulConnection()).resolves.toBe(CONNECTION);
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

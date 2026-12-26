import {
  countDevice, disconnectFistful, finishFirstFistfulOffer, getFistfulConnection, isFirstFistfulOfferDone, isFistfulEnabled, waitForFistfulConnection,
} from '../../src/services/fistful';
import * as api from '../../src/api/fistful';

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
    global.GM_setValue = vi.fn((key, value) => { store[key] = value; });
    global.GM_deleteValue = vi.fn((key) => { delete store[key]; });
    api.reportFistfulUse.mockResolvedValue(undefined);
    api.fetchFistfulConnection.mockResolvedValue(null);
    api.deleteFistfulConnection.mockResolvedValue(undefined);
  });

  afterEach(() => { vi.useRealTimers(); });

  it('remembers that the offer before the first sync was answered', () => {
    expect(isFirstFistfulOfferDone()).toBe(false);
    finishFirstFistfulOffer();
    expect(isFirstFistfulOfferDone()).toBe(true);
  });

  describe('counting devices that are not signed in', () => {
    const sent = () => api.reportFistfulUse.mock.calls;

    it('sends one random number, once a day', async () => {
      vi.useFakeTimers({ now: new Date('2026-12-26T10:00:00Z'), toFake: ['Date'] });
      await countDevice(false);
      await countDevice(false);
      expect(sent()).toEqual([[expect.stringMatching(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/), false]]);
      vi.setSystemTime(new Date('2026-12-27T10:00:00Z'));
      await countDevice(false);
      expect(sent()).toHaveLength(2);
      expect(sent()[1]).toEqual(sent()[0]);
    });

    it('keeps the number and tries again when it did not get through', async () => {
      api.reportFistfulUse.mockRejectedValueOnce(new Error('offline'));
      await expect(countDevice(false)).resolves.toBeUndefined();
      await countDevice(false);
      expect(sent()).toHaveLength(2);
      expect(sent()[1]).toEqual(sent()[0]);
    });

    it('takes the device out once somebody signs in, trying until that gets through', async () => {
      await countDevice(false);
      const [[device]] = sent();
      api.reportFistfulUse.mockRejectedValueOnce(new Error('offline'));
      await countDevice(true);
      await countDevice(true);
      await countDevice(true);
      expect(sent().slice(1)).toEqual([[device, true], [device, true]]);
      expect(store).toEqual({});
    });

    it('sends nothing for somebody who was signed in from the start, and a new number after signing out', async () => {
      await countDevice(true);
      expect(sent()).toHaveLength(0);
      await countDevice(false);
      await countDevice(true);
      await countDevice(false);
      expect(sent()[2][0]).not.toBe(sent()[0][0]);
    });

    it('tells a sign-in during a slow count last, and leaves no number behind', async () => {
      let answer;
      api.reportFistfulUse.mockReturnValueOnce(new Promise((resolve) => { answer = resolve; }));
      const counted = countDevice(false);
      const signedIn = countDevice(true);
      await vi.waitFor(() => expect(sent()).toHaveLength(1));
      answer();
      await Promise.all([counted, signedIn]);
      expect(sent().map(([, state]) => state)).toEqual([false, true]);
      expect(store).toEqual({});
    });

    it('does not bring back a number that another tab removed meanwhile', async () => {
      api.reportFistfulUse.mockImplementationOnce(async () => { store = {}; });
      await countDevice(false);
      expect(store).toEqual({});
    });

    it('does not throw when the storage fails', async () => {
      global.GM_setValue = vi.fn(() => { throw new Error('no storage'); });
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

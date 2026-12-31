import { holdAccount } from '../../../src/services/common/accountHolder';

const CALLBACKS = { onProgress: () => {} };
const nothing = () => {};

/** An account that has every day, and remembers what was asked for */
function createReader({ rows = nothing } = {}) {
  return {
    describe: vi.fn(async () => ({ name: 'Red' })),
    load: vi.fn(async (range) => ({
      rows: (from) => rows(range, from),
      balance: () => 1,
      toFacts: async (from) => {
        rows(range, from);
        return { loaded: range, from };
      },
    })),
  };
}

const createSink = (sync, key = 'fistful') => ({
  step: { key, name: key },
  open: vi.fn(async () => sync),
  describeProblem: ({ message }) => `Problem: ${message}`,
});
const wants = (from) => ({ from, send: vi.fn(async () => 'Up to date') });

describe('an account held for every sink', () => {
  let steps;
  const update = (...step) => steps.push(step);
  beforeEach(() => {
    steps = [];
  });

  it('is loaded once, from the earliest day, and each sink gets its own days', async () => {
    const reader = createReader();
    const [near, far] = [wants('2026-03-01'), wants('2026-01-01')];
    const holder = holdAccount(reader, [createSink(near, 'near'), createSink(far, 'far')], 'm1');
    await holder.loadFor('2026-02-20', CALLBACKS);
    await holder.sendToSinks(update);
    const loaded = { from: '2026-01-01', everything: false };
    expect(reader.load.mock.calls).toEqual([[loaded, CALLBACKS]]);
    expect(near.send).toHaveBeenCalledWith({ loaded, from: '2026-03-01' });
    expect(far.send).toHaveBeenCalledWith({ loaded, from: '2026-01-01' });
    expect(steps.at(-1)).toEqual(['far', 'success', 'Up to date']);
  });

  it('is loaded as a whole when a sink needs everything', async () => {
    const reader = createReader();
    const sink = createSink(wants(undefined));
    await holdAccount(reader, [sink], 'm1').loadFor('2026-02-20', CALLBACKS);
    expect(reader.load).toHaveBeenCalledWith({ from: '2026-02-20', everything: true }, CALLBACKS);
    expect(sink.open).toHaveBeenCalledWith({ name: 'Red' }, 'm1');
  });

  it('is loaded for Monarch alone without other sinks, and nobody asks who it is', async () => {
    const reader = createReader();
    const holder = holdAccount(reader, []);
    await holder.loadFor('2026-02-20', CALLBACKS);
    await holder.sendToSinks(update);
    expect(reader.load).toHaveBeenCalledWith({ from: '2026-02-20', everything: false }, CALLBACKS);
    expect(reader.describe).not.toHaveBeenCalled();
    expect(steps).toEqual([]);
  });

  it('goes on without a sink that does not answer', async () => {
    vi.useFakeTimers();
    try {
      const reader = createReader();
      const silent = { ...createSink(), open: () => new Promise(nothing) };
      const holder = holdAccount(reader, [silent]);
      const loading = holder.loadFor('2026-02-20', CALLBACKS);
      await vi.advanceTimersByTimeAsync(4900);
      expect(reader.load).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(200);
      await loading;
      expect(reader.load).toHaveBeenCalledWith({ from: '2026-02-20', everything: false }, CALLBACKS);
      await holder.sendToSinks(update);
      expect(steps).toEqual([['fistful', 'error', 'Problem: No answer in time']]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('leaves out a sink that was turned off', async () => {
    const holder = holdAccount(createReader(), [createSink(null)]);
    await holder.loadFor('2026-02-20', CALLBACKS);
    await holder.sendToSinks(update);
    expect(steps).toEqual([['fistful', 'skipped', 'Turned off']]);
  });

  describe('when the days before those of Monarch can not be loaded', () => {
    const rows = ({ from }) => {
      if (from < '2026-02-01') throw new Error('too old');
    };

    it('Monarch still gets its own, and the other sink fails', async () => {
      const reader = createReader({ rows });
      const sync = wants('2026-01-01');
      const holder = holdAccount(reader, [createSink(sync)]);
      const data = await holder.loadFor('2026-02-20', CALLBACKS);
      expect(() => data.rows('2026-02-20')).not.toThrow();
      expect(reader.load).toHaveBeenLastCalledWith({ from: '2026-02-20' }, CALLBACKS);
      await holder.sendToSinks(update);
      expect(sync.send).not.toHaveBeenCalled();
      expect(steps.at(-1)).toEqual(['fistful', 'error', 'Problem: too old']);
    });

    it('nothing is loaded again after a cancel, or when Monarch needs these days too', async () => {
      const reader = createReader({ rows });
      const holder = holdAccount(reader, [createSink(wants('2026-01-01'))]);
      await holder.loadFor('2026-02-20', { ...CALLBACKS, signal: AbortSignal.abort() });
      await holder.loadFor('2026-01-01', CALLBACKS);
      expect(reader.load).toHaveBeenCalledTimes(2);
    });
  });

  it('is loaded for the other sinks when the sync to Monarch ended before', async () => {
    const reader = createReader();
    const sync = wants('2026-03-01');
    await holdAccount(reader, [createSink(sync)]).sendToSinks(update);
    expect(reader.load.mock.calls[0][0]).toEqual({ from: '2026-03-01', everything: false });
    expect(sync.send).toHaveBeenCalledTimes(1);
  });

  it('is not given to a sink that could not start', async () => {
    const reader = createReader();
    const sink = createSink();
    sink.open.mockRejectedValueOnce(new Error('refused'));
    await holdAccount(reader, [sink]).sendToSinks(update);
    expect(reader.load).not.toHaveBeenCalled();
    expect(steps).toEqual([['fistful', 'error', 'Problem: refused']]);
  });
});

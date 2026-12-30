import { extendReadCache, readOnce, withReadCache } from '../../src/core/readCache';

const counter = () => {
  let calls = 0;
  return vi.fn(async () => {
    calls += 1;
    return calls;
  });
};

describe('readOnce', () => {
  it('always loads outside a sync', async () => {
    const load = counter();
    expect([await readOnce('a', load), await readOnce('a', load)]).toEqual([1, 2]);
  });

  it('loads each key once during a sync, also when asked at the same time', async () => {
    const load = counter();
    await withReadCache(async () => {
      expect(await Promise.all([readOnce('a', load), readOnce('a', load)])).toEqual([1, 1]);
      expect(await readOnce('b', load)).toBe(2);
      expect(await readOnce('a', load)).toBe(1);
    });
  });

  it('forgets everything when the sync ends, also when it fails', async () => {
    const load = counter();
    await withReadCache(() => readOnce('a', load));
    await expect(
      withReadCache(async () => {
        await readOnce('a', load);
        throw new Error('stop');
      }),
    ).rejects.toThrow('stop');
    expect(await readOnce('a', load)).toBe(3);
  });

  it('shares the data of the sync it runs in', async () => {
    const load = counter();
    await withReadCache(async () => {
      await withReadCache(() => readOnce('a', load));
      expect(await readOnce('a', load)).toBe(1);
    });
  });

  it('does not keep a failed load', async () => {
    const load = vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValue('ok');
    await withReadCache(async () => {
      await expect(readOnce('a', load)).rejects.toThrow('offline');
      expect(await readOnce('a', load)).toBe('ok');
    });
  });

  it('replaces a value that will not do', async () => {
    const load = counter();
    await withReadCache(async () => {
      await readOnce('a', load);
      expect(await readOnce('a', load, (value) => value > 1)).toBe(2);
      expect(await readOnce('a', load)).toBe(2);
    });
  });
});

describe('extendReadCache', () => {
  it('always starts fresh outside a sync', async () => {
    const a = await extendReadCache(
      'p',
      () => [],
      async (items) => {
        items.push(1);
      },
    );
    const b = await extendReadCache(
      'p',
      () => [],
      async (items) => {
        items.push(2);
      },
    );
    expect([a, b]).toEqual([[1], [2]]);
  });

  it('builds up across calls and serializes concurrent readers', async () => {
    const fetched = [];
    const load = (target) =>
      extendReadCache(
        'p',
        () => ({ pages: 0 }),
        async (state) => {
          while (state.pages < target) {
            const next = state.pages + 1;
            await Promise.resolve();
            fetched.push(next);
            state.pages = next;
          }
        },
      );

    await withReadCache(async () => {
      const [first, second] = await Promise.all([load(1), load(2)]);
      expect(first.pages).toBe(2);
      expect(second.pages).toBe(2);
      expect(fetched).toEqual([1, 2]);
    });
  });

  it('keeps earlier pages and lets the next call retry after a failure', async () => {
    let failOnce = true;
    const load = (target) =>
      extendReadCache(
        'p',
        () => ({ items: [] }),
        async (state) => {
          while (state.items.length < target) {
            if (state.items.length === 1 && failOnce) {
              failOnce = false;
              throw new Error('offline');
            }
            state.items.push(state.items.length + 1);
          }
        },
      );

    await withReadCache(async () => {
      await expect(load(2)).rejects.toThrow('offline');
      expect((await load(2)).items).toEqual([1, 2]);
    });
  });
});

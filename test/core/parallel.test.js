import { mapInParallel } from '../../src/core/parallel';

/** Work that finishes only when told to */
function manualWork() {
  const running = new Map();
  const started = [];
  const work = (item) =>
    new Promise((resolve, reject) => {
      started.push(item);
      running.set(item, { resolve, reject });
    });
  const settle = async (item, how = 'resolve', value = `done ${item}`) => {
    running.get(item)[how](value);
    await new Promise((resolve) => {
      setTimeout(resolve, 0);
    });
  };
  return { work, started, settle };
}

describe('mapInParallel', () => {
  it('runs up to the limit at once and returns results in the order of the items', async () => {
    const { work, started, settle } = manualWork();
    const result = mapInParallel(['a', 'b', 'c'], work, 2);
    expect(started).toEqual(['a', 'b']);
    await settle('b');
    expect(started).toEqual(['a', 'b', 'c']);
    await settle('c');
    await settle('a');
    expect(await result).toEqual(['done a', 'done b', 'done c']);
  });

  it('throws the first error and starts nothing after it', async () => {
    const { work, started, settle } = manualWork();
    const result = mapInParallel(['a', 'b', 'c', 'd'], work, 2);
    const outcome = expect(result).rejects.toThrow('down');
    await settle('a', 'reject', new Error('down'));
    await settle('b');
    await outcome;
    expect(started).toEqual(['a', 'b']);
  });

  it('runs four at once by default and accepts an empty list', async () => {
    const { work, started } = manualWork();
    mapInParallel([1, 2, 3, 4, 5], work);
    expect(started).toEqual([1, 2, 3, 4]);
    expect(await mapInParallel([], work)).toEqual([]);
  });
});

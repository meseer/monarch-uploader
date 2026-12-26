import { createStepTimer } from '../../src/core/stepTimer';
import { debugLog } from '../../src/core/logger';

vi.mock('../../src/core/logger', () => ({ debugLog: vi.fn() }));

it('logs each step with its time, also a failed one', async () => {
  vi.useFakeTimers();
  try {
    const timer = createStepTimer();
    const wait = async (ms) => {
      vi.advanceTimersByTime(ms);
      return ms;
    };
    expect(await timer.measure('load', () => wait(1500))).toBe(1500);
    await expect(
      timer.measure('upload', async () => {
        await wait(500);
        throw new Error('down');
      }),
    ).rejects.toThrow('down');
    timer.log('example account sync');
    expect(debugLog).toHaveBeenCalledWith('[timing] example account sync: load 1.5 s, upload 0.5 s, total 2.0 s');
  } finally {
    vi.useRealTimers();
  }
});

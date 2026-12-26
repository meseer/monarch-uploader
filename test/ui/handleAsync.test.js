import { debugLog } from '../../src/core/utils';
import toast from '../../src/ui/toast';
import { handleAsync, runAsync } from '../../src/ui/handleAsync';

vi.mock('../../src/core/utils', () => ({ debugLog: vi.fn() }));
vi.mock('../../src/ui/toast', () => ({ default: { show: vi.fn() } }));

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('runAsync', () => {
  it('says nothing when the task succeeds', async () => {
    runAsync(Promise.resolve('done'), 'Could not do it');
    await settle();

    expect(toast.show).not.toHaveBeenCalled();
    expect(debugLog).not.toHaveBeenCalled();
  });

  it('logs the error and tells the user when the task fails', async () => {
    const error = new Error('network down');

    runAsync(Promise.reject(error), 'Could not do it');
    await settle();

    expect(debugLog).toHaveBeenCalledWith('Could not do it:', error);
    expect(toast.show).toHaveBeenCalledWith('Could not do it', 'error');
  });
});

describe('handleAsync', () => {
  it('passes its arguments to the handler and returns nothing', async () => {
    const handler = vi.fn(async () => 'result');
    const listener = handleAsync('Could not do it', handler);

    const returned = listener('a', 2);
    await settle();

    expect(returned).toBeUndefined();
    expect(handler).toHaveBeenCalledWith('a', 2);
    expect(toast.show).not.toHaveBeenCalled();
  });

  it('tells the user when the handler fails', async () => {
    const listener = handleAsync('Could not delete the account', async () => {
      throw new Error('boom');
    });

    listener();
    await settle();

    expect(toast.show).toHaveBeenCalledWith('Could not delete the account', 'error');
  });
});

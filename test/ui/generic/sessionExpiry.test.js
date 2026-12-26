import { createExpiryLabel } from '../../../src/ui/generic/components/sessionExpiry';

const MINUTE = 60000;
const inMs = (ms) => ({ expiresAt: new Date(Date.now() + ms).toISOString() });

describe('createExpiryLabel', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  test.each([
    [(2 * 24 * 60 + 3 * 60) * MINUTE, 'Connected (expires in 2d 3h)', '#28a745'],
    [(2 * 60 + 5) * MINUTE, 'Connected (expires in 2h 5m)', '#28a745'],
    [10 * MINUTE, 'Connected (expires in 10m)', '#28a745'],
    [9 * MINUTE, 'Connected (expires in 9m)', '#ffc107'],
    [0, 'Session expired', '#dc3545'],
  ])('describes %i ms left', (ms, text, color) => {
    expect(createExpiryLabel(inMs(ms), true)).toEqual({ text, color });
  });

  test('says when the session was rejected or has expired', () => {
    expect(createExpiryLabel({ expired: true }, false).text).toBe('Session expired');
  });

  test('leaves the usual text without an end, or when not connected', () => {
    expect(createExpiryLabel(undefined, true)).toBeUndefined();
    expect(createExpiryLabel({ expiresAt: null }, true)).toBeUndefined();
    expect(createExpiryLabel(inMs(MINUTE), false)).toBeUndefined();
  });
});

import {
  formatInvalidTransactionsMessage,
  logInvalidTransactions,
  resolveLastSyncDate,
  MAX_LISTED_INVALID_TRANSACTIONS,
} from '../../../src/services/common/invalidTransactions';
import { debugLog } from '../../../src/core/utils';

vi.mock('../../../src/core/utils', () => ({
  debugLog: vi.fn(),
}));

const invalidTx = (extra = {}) => ({
  id: 'tx-1',
  date: '2026-11-30',
  description: 'NO FRILLS',
  amount: 73.32,
  reasons: ['Unknown debit/credit indicator (missing)'],
  ...extra,
});

describe('formatInvalidTransactionsMessage', () => {
  it('returns an empty string when nothing is invalid', () => {
    expect(formatInvalidTransactionsMessage([])).toBe('');
  });

  it('lists each invalid transaction with its reasons', () => {
    expect(
      formatInvalidTransactionsMessage([invalidTx(), invalidTx({ id: 'tx-2', amount: -4.29, reasons: ['A', 'B'] })]),
    ).toBe(
      [
        '2 transactions skipped, will retry next sync:',
        '• 2026-11-30 · NO FRILLS · $73.32: Unknown debit/credit indicator (missing)',
        '• 2026-11-30 · NO FRILLS · $4.29: A; B',
      ].join('\n'),
    );
  });

  it('handles missing date, description, and amount', () => {
    expect(formatInvalidTransactionsMessage([{ reasons: ['Unreadable transaction record'] }])).toBe(
      '1 transaction skipped, will retry next sync:\n• Unknown date: Unreadable transaction record',
    );
  });

  it('caps the list and summarizes the rest', () => {
    const many = Array.from({ length: MAX_LISTED_INVALID_TRANSACTIONS + 2 }, (_, i) => invalidTx({ id: `tx-${i}` }));
    const lines = formatInvalidTransactionsMessage(many).split('\n');
    expect(lines).toHaveLength(MAX_LISTED_INVALID_TRANSACTIONS + 2);
    expect(lines.at(-1)).toBe('…and 2 more');
  });
});

describe('logInvalidTransactions', () => {
  beforeEach(() => vi.clearAllMocks());

  it('logs ids, dates, and reasons but not descriptions', () => {
    logInvalidTransactions('pcfinancial', [invalidTx(), { reasons: ['Unreadable transaction record'] }]);

    expect(debugLog).toHaveBeenCalledTimes(2);
    expect(debugLog.mock.calls[0][0]).toContain('id=tx-1, date=2026-11-30');
    expect(debugLog.mock.calls[0][0]).not.toContain('NO FRILLS');
    expect(debugLog.mock.calls[1][0]).toContain('id=<missing>, date=<missing>');
  });
});

describe('resolveLastSyncDate', () => {
  const base = { today: '2026-12-01', fromDate: '2026-11-01', previousLastSyncDate: '2026-11-20' };

  it('uses today when nothing is invalid', () => {
    expect(resolveLastSyncDate({ ...base, invalid: [] })).toBe('2026-12-01');
  });

  it('holds back to the earliest invalid transaction date', () => {
    expect(
      resolveLastSyncDate({
        ...base,
        invalid: [invalidTx({ date: '2026-11-30' }), invalidTx({ date: '2026-11-25' })],
      }),
    ).toBe('2026-11-25');
  });

  it('can move earlier than the previous lastSyncDate', () => {
    expect(resolveLastSyncDate({ ...base, invalid: [invalidTx({ date: '2026-11-10' })] })).toBe('2026-11-10');
  });

  it('keeps the previous lastSyncDate when an invalid transaction has no date', () => {
    expect(resolveLastSyncDate({ ...base, invalid: [invalidTx({ date: undefined })] })).toBe('2026-11-20');
  });

  it('falls back to fromDate on a first sync with an undated invalid transaction', () => {
    expect(
      resolveLastSyncDate({
        ...base,
        previousLastSyncDate: undefined,
        invalid: [invalidTx({ date: undefined })],
      }),
    ).toBe('2026-11-01');
  });

  it('never returns a date after today', () => {
    expect(resolveLastSyncDate({ ...base, invalid: [invalidTx({ date: '2026-12-05' })] })).toBe('2026-12-01');
  });
});

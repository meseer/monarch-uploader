/**
 * Tests for MBNA → Monarch CSV Formatter
 *
 * Moved from test/utils/csv.test.js to co-locate with the integration module.
 */

import { convertMbnaTransactionsToMonarchCSV } from '../../../../../src/integrations/mbna/sinks/monarch/csvFormatter';

vi.mock('../../../../../src/core/utils', () => ({
  debugLog: vi.fn(),
}));

/**
 * Read one named column out of a data row.
 *
 * Named rather than positional: the Monarch column list grows over time
 * (`Owner`, then `Id`), so any assertion anchored to the end of a row silently
 * stops describing the column it was written for.
 */
const field = (csv, rowIndex, columnName) => {
  const lines = csv.split('\n');
  const header = lines[0].split(',');
  return lines[rowIndex + 1].split(',')[header.indexOf(columnName)];
};

describe('MBNA CSV Formatter', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe('convertMbnaTransactionsToMonarchCSV', () => {
    const sampleSettled = [
      {
        date: '2026-02-15',
        merchant: 'Amazon.ca',
        originalStatement: 'Amazon.ca*RA6HH70U3 TORONTO ON',
        amount: -77.82,
        referenceNumber: '55490535351206796539264',
        isPending: false,
        autoCategory: null,
        resolvedMonarchCategory: 'Shopping',
      },
      {
        date: '2026-02-10',
        merchant: 'MBNA Credit Card Payment',
        originalStatement: 'PAYMENT',
        amount: 13.32,
        referenceNumber: '03000306013000455833905',
        isPending: false,
        autoCategory: 'Credit Card Payment',
        resolvedMonarchCategory: null,
      },
    ];

    const samplePending = [
      {
        date: '2026-02-17',
        merchant: 'Uber',
        originalStatement: 'UBER *EATS HELP.UBER.COM ON',
        amount: 25.5,
        isPending: true,
        pendingId: 'mbna-tx:abc123def456ab78',
        autoCategory: null,
        resolvedMonarchCategory: null,
      },
    ];

    describe('Id and Owner columns', () => {
      // This formatter has no production caller (MBNA syncs through
      // syncOrchestrator), but it must stay consistent with the canonical column
      // set so wiring it up later does not silently drop columns.
      // See docs/design/monarch-native-transaction-ids.md.
      const HASH = 'mbna-tx:abcdef0123456789';

      test('emits the full canonical column set', () => {
        const result = convertMbnaTransactionsToMonarchCSV(sampleSettled, 'MBNA Mastercard');

        expect(result.split('\n')[0]).toBe(
          'Date,Merchant,Category,Account,Original Statement,Notes,Amount,Tags,Owner,Id',
        );
      });

      test('writes the hash id for a settled transaction', () => {
        const result = convertMbnaTransactionsToMonarchCSV(
          [{ ...sampleSettled[0], txHashId: HASH }],
          'MBNA Mastercard',
        );

        expect(field(result, 0, 'Id')).toBe(HASH);
      });

      test('writes the hash id for a pending transaction', () => {
        const result = convertMbnaTransactionsToMonarchCSV(samplePending, 'MBNA Mastercard');

        expect(field(result, 0, 'Id')).toBe('mbna-tx:abc123def456ab78');
      });

      test('uses the hash and NOT referenceNumber', () => {
        // referenceNumber is "TEMP" until a transaction settles and then changes
        // to a real value — identical across pending rows, and unstable across
        // settlement. Both disqualify it as a match key.
        const result = convertMbnaTransactionsToMonarchCSV(
          [{ ...sampleSettled[0], txHashId: HASH }],
          'MBNA Mastercard',
        );

        expect(field(result, 0, 'Id')).toBe(HASH);
        expect(field(result, 0, 'Id')).not.toBe('55490535351206796539264');
      });

      test('emits the SAME id before and after settlement', () => {
        // The property that makes the hash usable: one transaction, two states,
        // one id.
        const pendingCsv = convertMbnaTransactionsToMonarchCSV(
          [{ ...samplePending[0], txHashId: HASH, pendingId: HASH }],
          'MBNA Mastercard',
        );
        const settledCsv = convertMbnaTransactionsToMonarchCSV(
          [{ ...samplePending[0], isPending: false, pendingId: null, txHashId: HASH, referenceNumber: '999' }],
          'MBNA Mastercard',
        );

        expect(field(settledCsv, 0, 'Id')).toBe(field(pendingCsv, 0, 'Id'));
      });

      test('leaves Id empty when the transaction has no hash', () => {
        // An empty Id must never look like a real match key
        const result = convertMbnaTransactionsToMonarchCSV(
          [{ ...sampleSettled[0], txHashId: null, pendingId: null }],
          'MBNA Mastercard',
        );

        expect(field(result, 0, 'Id')).toBe('');
      });

      test('writes the cardholder owner into the Owner column', () => {
        const result = convertMbnaTransactionsToMonarchCSV(
          [{ ...sampleSettled[0], cardholderOwner: 'Mykhailo Delegan' }],
          'MBNA Mastercard',
        );

        expect(field(result, 0, 'Owner')).toBe('Mykhailo Delegan');
      });

      test('leaves Owner empty when no cardholder is resolved', () => {
        const result = convertMbnaTransactionsToMonarchCSV(sampleSettled, 'MBNA Mastercard');

        expect(field(result, 0, 'Owner')).toBe('');
      });
    });

    test('should convert settled MBNA transactions to Monarch CSV format', () => {
      const result = convertMbnaTransactionsToMonarchCSV(sampleSettled, 'MBNA Mastercard');

      expect(result).toContain('Date,Merchant,Category,Account,Original Statement,Notes,Amount,Tags');
      expect(result).toContain('2026-02-15');
      expect(result).toContain('Amazon.ca');
      expect(result).toContain('MBNA Mastercard');
      expect(result).toContain('77.82');
    });

    test('should use resolvedMonarchCategory when available', () => {
      const result = convertMbnaTransactionsToMonarchCSV(sampleSettled, 'MBNA Mastercard');
      expect(result).toContain('Shopping');
    });

    test('should fall back to autoCategory when resolvedMonarchCategory is null', () => {
      const result = convertMbnaTransactionsToMonarchCSV(sampleSettled, 'MBNA Mastercard');
      expect(result).toContain('Credit Card Payment');
    });

    test('should use Uncategorized when both resolvedMonarchCategory and autoCategory are null', () => {
      const txs = [
        {
          date: '2026-02-17',
          merchant: 'Some Store',
          originalStatement: 'SOME STORE',
          amount: 10.0,
          isPending: false,
          autoCategory: null,
          resolvedMonarchCategory: null,
        },
      ];

      const result = convertMbnaTransactionsToMonarchCSV(txs, 'MBNA Mastercard');
      expect(result).toContain('Uncategorized');
    });

    test('should have inverted amount signs (charge → negative, payment → positive)', () => {
      const result = convertMbnaTransactionsToMonarchCSV(sampleSettled, 'MBNA Mastercard');
      expect(result).toContain('-77.82');
      expect(result).toContain('13.32');
    });

    test('should add Pending tag for pending transactions', () => {
      const result = convertMbnaTransactionsToMonarchCSV(samplePending, 'MBNA Mastercard');
      expect(result).toContain('Pending');
    });

    test('should include pending ID in notes for pending transactions', () => {
      const result = convertMbnaTransactionsToMonarchCSV(samplePending, 'MBNA Mastercard');
      expect(result).toContain('mbna-tx:abc123def456ab78');
    });

    test('should NOT add Pending tag for settled transactions', () => {
      const result = convertMbnaTransactionsToMonarchCSV(sampleSettled, 'MBNA Mastercard');
      const lines = result.split('\n');
      expect(lines[1]).not.toContain('Pending');
    });

    test('should include referenceNumber in notes when storeTransactionDetailsInNotes is true', () => {
      const result = convertMbnaTransactionsToMonarchCSV(sampleSettled, 'MBNA Mastercard', {
        storeTransactionDetailsInNotes: true,
      });
      expect(result).toContain('55490535351206796539264');
    });

    test('should NOT include referenceNumber in notes by default', () => {
      const result = convertMbnaTransactionsToMonarchCSV(sampleSettled, 'MBNA Mastercard');
      expect(result).not.toContain('55490535351206796539264');
    });

    test('should preserve original statement in Original Statement column', () => {
      const result = convertMbnaTransactionsToMonarchCSV(sampleSettled, 'MBNA Mastercard');
      expect(result).toContain('Amazon.ca*RA6HH70U3 TORONTO ON');
      expect(result).toContain('PAYMENT');
    });

    test('should handle mixed settled and pending transactions', () => {
      const mixed = [...sampleSettled, ...samplePending];
      const result = convertMbnaTransactionsToMonarchCSV(mixed, 'MBNA Mastercard');

      const lines = result.split('\n');
      expect(lines).toHaveLength(4); // Header + 3 data rows

      expect(lines[3]).toContain('Pending');
      expect(lines[3]).toContain('mbna-tx:abc123def456ab78');
    });

    test('should handle empty transactions array', () => {
      const result = convertMbnaTransactionsToMonarchCSV([], 'MBNA Mastercard');
      expect(result).toBe('');
    });

    test('should handle null transactions', () => {
      const result = convertMbnaTransactionsToMonarchCSV(null, 'MBNA Mastercard');
      expect(result).toBe('');
    });

    test('should handle pending transaction without pendingId', () => {
      const txs = [
        {
          date: '2026-02-17',
          merchant: 'Test',
          originalStatement: 'TEST',
          amount: 5.0,
          isPending: true,
        },
      ];

      const result = convertMbnaTransactionsToMonarchCSV(txs, 'MBNA Mastercard');
      expect(result).toContain('Pending');
      expect(result).not.toContain('mbna-tx:');
    });

    test('should pass through empty string category for skip categorization', () => {
      const txs = [
        {
          date: '2026-02-17',
          merchant: 'Store',
          originalStatement: 'STORE',
          amount: 10.0,
          isPending: false,
          resolvedMonarchCategory: '',
          autoCategory: null,
        },
      ];

      const result = convertMbnaTransactionsToMonarchCSV(txs, 'MBNA Mastercard');
      const lines = result.split('\n');
      expect(lines[1]).toContain('Store,,MBNA Mastercard');
    });
  });
});

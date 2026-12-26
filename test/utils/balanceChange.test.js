/**
 * Tests for the balance change summary helpers
 */

import {
  buildBalanceChange,
  readStoredBalanceBaseline,
  summaryTypeForMonarchType,
} from '../../src/utils/balanceChange';

describe('balanceChange', () => {
  describe('readStoredBalanceBaseline', () => {
    it('returns the stored balance with its own date', () => {
      expect(readStoredBalanceBaseline({ lastSyncBalance: -250.5, lastSyncBalanceDate: '2025-03-01' })).toEqual({
        date: '2025-03-01',
        amount: -250.5,
      });
    });

    it('accepts a zero balance', () => {
      expect(readStoredBalanceBaseline({ lastSyncBalance: 0, lastSyncBalanceDate: '2025-03-01' })).toEqual({
        date: '2025-03-01',
        amount: 0,
      });
    });

    it('returns null without account data', () => {
      expect(readStoredBalanceBaseline(null)).toBeNull();
      expect(readStoredBalanceBaseline(undefined)).toBeNull();
    });

    it('returns null when the balance is missing or not a finite number', () => {
      expect(readStoredBalanceBaseline({ lastSyncBalanceDate: '2025-03-01' })).toBeNull();
      expect(readStoredBalanceBaseline({ lastSyncBalance: null, lastSyncBalanceDate: '2025-03-01' })).toBeNull();
      expect(readStoredBalanceBaseline({ lastSyncBalance: '100', lastSyncBalanceDate: '2025-03-01' })).toBeNull();
      expect(readStoredBalanceBaseline({ lastSyncBalance: NaN, lastSyncBalanceDate: '2025-03-01' })).toBeNull();
    });

    it('returns null when the balance has no date of its own', () => {
      expect(readStoredBalanceBaseline({ lastSyncBalance: 100, lastSyncDate: '2025-03-01' })).toBeNull();
    });

    it('returns null for a malformed date', () => {
      expect(readStoredBalanceBaseline({ lastSyncBalance: 100, lastSyncBalanceDate: 'Mar 1' })).toBeNull();
      expect(readStoredBalanceBaseline({ lastSyncBalance: 100, lastSyncBalanceDate: 20250301 })).toBeNull();
    });
  });

  describe('buildBalanceChange', () => {
    it('returns only the new balance without a baseline', () => {
      expect(buildBalanceChange({ previous: null, newBalance: 42 })).toEqual({ newBalance: 42 });
    });

    it('includes the summary type and transaction count when given', () => {
      expect(
        buildBalanceChange({
          previous: null,
          newBalance: 42,
          accountType: 'cash',
          transactionCount: 0,
        }),
      ).toEqual({ newBalance: 42, accountType: 'cash', transactionCount: 0 });
    });

    it('computes the change against the baseline', () => {
      const result = buildBalanceChange({
        previous: { date: '2025-03-01', amount: 1000 },
        newBalance: 1100,
        accountType: 'investment',
      });

      expect(result).toEqual({
        oldBalance: 1000,
        newBalance: 1100,
        lastUploadDate: '2025-03-01',
        changePercent: expect.any(Number),
        accountType: 'investment',
      });
      expect(result.changePercent).toBeCloseTo(10, 5);
    });

    it('uses the absolute baseline for negative balances', () => {
      // A debt growing from 500 to 600 is a -20% change in Monarch's sign
      const result = buildBalanceChange({ previous: { date: '2025-03-01', amount: -500 }, newBalance: -600 });

      expect(result.changePercent).toBeCloseTo(-20, 5);
    });

    it('reports a zero percent change from a zero baseline', () => {
      const result = buildBalanceChange({ previous: { date: '2025-03-01', amount: 0 }, newBalance: 75 });

      expect(result.oldBalance).toBe(0);
      expect(result.changePercent).toBe(0);
    });
  });

  describe('summaryTypeForMonarchType', () => {
    it('maps brokerage accounts to investment', () => {
      expect(summaryTypeForMonarchType('brokerage')).toBe('investment');
    });

    it('maps credit and loan accounts to credit', () => {
      expect(summaryTypeForMonarchType('credit')).toBe('credit');
      expect(summaryTypeForMonarchType('loan')).toBe('credit');
    });

    it('maps depository and unknown accounts to cash', () => {
      expect(summaryTypeForMonarchType('depository')).toBe('cash');
      expect(summaryTypeForMonarchType(undefined)).toBe('cash');
      expect(summaryTypeForMonarchType(null)).toBe('cash');
    });
  });
});

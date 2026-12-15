/**
 * Tests for Wealthsimple account type mappings and capability sets
 *
 * Every Wealthsimple account type must be registered in several places for a
 * sync to behave correctly. These tests assert those registrations stay in
 * agreement so a newly added type cannot be half-wired.
 */

import {
  getMonarchAccountTypeMapping,
  getAccountTypeDisplayName,
  getWealthsimpleSyncGroup,
  isSupportedWealthsimpleAccountType,
  WEALTHSIMPLE_SYNC_GROUPS,
  WEALTHSIMPLE_SYNC_GROUP_LABELS,
} from '../../src/mappers/wealthsimple-account-types';
import {
  WEALTHSIMPLE_CASH_LIKE_TYPES,
  WEALTHSIMPLE_TRANSACTION_SUPPORTED_TYPES,
  WEALTHSIMPLE_PENDING_RECONCILIATION_TYPES,
  WEALTHSIMPLE_BALANCE_RECONSTRUCTION_TYPES,
} from '../../src/core/config';
import { isInvestmentAccount } from '../../src/services/wealthsimple/positions';

describe('Wealthsimple account type mappings', () => {
  describe('getMonarchAccountTypeMapping', () => {
    test('maps managed investment accounts to brokerage', () => {
      expect(getMonarchAccountTypeMapping('MANAGED_TFSA')).toEqual({ type: 'brokerage', subtype: 'tfsa' });
      expect(getMonarchAccountTypeMapping('MANAGED_RRSP')).toEqual({ type: 'brokerage', subtype: 'rrsp' });
      expect(getMonarchAccountTypeMapping('MANAGED_RESP')).toEqual({ type: 'brokerage', subtype: 'resp' });
      expect(getMonarchAccountTypeMapping('MANAGED_NON_REGISTERED')).toEqual({ type: 'brokerage', subtype: 'brokerage' });
    });

    test('maps self-directed investment accounts to brokerage', () => {
      expect(getMonarchAccountTypeMapping('SELF_DIRECTED_TFSA')).toEqual({ type: 'brokerage', subtype: 'tfsa' });
      expect(getMonarchAccountTypeMapping('SELF_DIRECTED_CRYPTO')).toEqual({ type: 'brokerage', subtype: 'cryptocurrency' });
    });

    test('maps cash accounts to depository checking', () => {
      expect(getMonarchAccountTypeMapping('CASH')).toEqual({ type: 'depository', subtype: 'checking' });
      expect(getMonarchAccountTypeMapping('CASH_USD')).toEqual({ type: 'depository', subtype: 'checking' });
      expect(getMonarchAccountTypeMapping('YOUTH_CASH')).toEqual({ type: 'depository', subtype: 'checking' });
    });

    test('maps credit cards and lines of credit', () => {
      expect(getMonarchAccountTypeMapping('CREDIT_CARD')).toEqual({ type: 'credit', subtype: 'credit_card' });
      expect(getMonarchAccountTypeMapping('PORTFOLIO_LINE_OF_CREDIT')).toEqual({ type: 'loan', subtype: 'line_of_credit' });
    });

    test('returns null for unknown account types', () => {
      expect(getMonarchAccountTypeMapping('SOME_FUTURE_TYPE')).toBeNull();
    });

    describe('SELF_DIRECTED_NON_REGISTERED_MARGIN', () => {
      test('has a Monarch mapping (regression: was missing)', () => {
        expect(getMonarchAccountTypeMapping('SELF_DIRECTED_NON_REGISTERED_MARGIN')).toEqual({
          type: 'brokerage',
          subtype: 'brokerage',
        });
      });

      test('has a display name (regression: fell back to the raw enum)', () => {
        expect(getAccountTypeDisplayName('SELF_DIRECTED_NON_REGISTERED_MARGIN'))
          .toBe('Self Directed Non-Registered Margin');
      });
    });

    describe('HISA_PORTFOLIO_NON_REGISTERED', () => {
      test('maps to depository savings, not brokerage', () => {
        expect(getMonarchAccountTypeMapping('HISA_PORTFOLIO_NON_REGISTERED')).toEqual({
          type: 'depository',
          subtype: 'savings',
        });
      });

      test('has the expected display name', () => {
        expect(getAccountTypeDisplayName('HISA_PORTFOLIO_NON_REGISTERED')).toBe('HISA Non-Registered');
      });
    });

    describe('HISA_PORTFOLIO_NON_REGISTERED_USD', () => {
      test('maps to depository savings, same as the CAD HISA', () => {
        expect(getMonarchAccountTypeMapping('HISA_PORTFOLIO_NON_REGISTERED_USD')).toEqual({
          type: 'depository',
          subtype: 'savings',
        });
      });

      test('has the expected display name', () => {
        expect(getAccountTypeDisplayName('HISA_PORTFOLIO_NON_REGISTERED_USD')).toBe('HISA Non-Registered USD');
      });
    });

    describe('YOUTH_CASH', () => {
      test('maps to depository checking, same as a regular CASH account', () => {
        expect(getMonarchAccountTypeMapping('YOUTH_CASH')).toEqual({
          type: 'depository',
          subtype: 'checking',
        });
      });

      test('has the expected display name', () => {
        expect(getAccountTypeDisplayName('YOUTH_CASH')).toBe('Youth Cash');
      });
    });
  });

  describe('getAccountTypeDisplayName', () => {
    test('returns friendly names for known types', () => {
      expect(getAccountTypeDisplayName('CREDIT_CARD')).toBe('Credit Card');
      expect(getAccountTypeDisplayName('CASH_USD')).toBe('Cash USD');
      expect(getAccountTypeDisplayName('YOUTH_CASH')).toBe('Youth Cash');
      expect(getAccountTypeDisplayName('MANAGED_RESP_FAMILY')).toBe('Managed Family RESP');
    });

    test('falls back to the raw type for unknown types', () => {
      expect(getAccountTypeDisplayName('SOME_FUTURE_TYPE')).toBe('SOME_FUTURE_TYPE');
    });
  });
});

describe('Wealthsimple account type capability sets', () => {
  describe('WEALTHSIMPLE_CASH_LIKE_TYPES', () => {
    test('contains the deposit-only account types', () => {
      expect(WEALTHSIMPLE_CASH_LIKE_TYPES.has('CASH')).toBe(true);
      expect(WEALTHSIMPLE_CASH_LIKE_TYPES.has('CASH_USD')).toBe(true);
      expect(WEALTHSIMPLE_CASH_LIKE_TYPES.has('YOUTH_CASH')).toBe(true);
      expect(WEALTHSIMPLE_CASH_LIKE_TYPES.has('HISA_PORTFOLIO_NON_REGISTERED')).toBe(true);
      expect(WEALTHSIMPLE_CASH_LIKE_TYPES.has('HISA_PORTFOLIO_NON_REGISTERED_USD')).toBe(true);
    });

    test('excludes credit, loan and investment types', () => {
      expect(WEALTHSIMPLE_CASH_LIKE_TYPES.has('CREDIT_CARD')).toBe(false);
      expect(WEALTHSIMPLE_CASH_LIKE_TYPES.has('PORTFOLIO_LINE_OF_CREDIT')).toBe(false);
      expect(WEALTHSIMPLE_CASH_LIKE_TYPES.has('MANAGED_TFSA')).toBe(false);
      expect(WEALTHSIMPLE_CASH_LIKE_TYPES.has('SELF_DIRECTED_TFSA')).toBe(false);
    });
  });

  describe.each([
    ['HISA_PORTFOLIO_NON_REGISTERED'],
    ['HISA_PORTFOLIO_NON_REGISTERED_USD'],
  ])('%s registration', (type) => {
    test('supports transaction upload', () => {
      expect(WEALTHSIMPLE_TRANSACTION_SUPPORTED_TYPES.has(type)).toBe(true);
    });

    test('supports pending reconciliation', () => {
      expect(WEALTHSIMPLE_PENDING_RECONCILIATION_TYPES.has(type)).toBe(true);
    });

    test('does NOT need balance reconstruction (balance comes from the API)', () => {
      expect(WEALTHSIMPLE_BALANCE_RECONSTRUCTION_TYPES.has(type)).toBe(false);
    });

    test('is NOT an investment account (no holdings or cash sync steps)', () => {
      expect(isInvestmentAccount(type)).toBe(false);
    });
  });

  describe('YOUTH_CASH registration', () => {
    test('is treated with cash-account semantics', () => {
      expect(WEALTHSIMPLE_CASH_LIKE_TYPES.has('YOUTH_CASH')).toBe(true);
    });

    test('supports transaction upload', () => {
      expect(WEALTHSIMPLE_TRANSACTION_SUPPORTED_TYPES.has('YOUTH_CASH')).toBe(true);
    });

    test('supports pending reconciliation', () => {
      expect(WEALTHSIMPLE_PENDING_RECONCILIATION_TYPES.has('YOUTH_CASH')).toBe(true);
    });

    test('does NOT need balance reconstruction (balance comes from the API)', () => {
      expect(WEALTHSIMPLE_BALANCE_RECONSTRUCTION_TYPES.has('YOUTH_CASH')).toBe(false);
    });

    test('is NOT an investment account (no holdings or cash sync steps)', () => {
      expect(isInvestmentAccount('YOUTH_CASH')).toBe(false);
    });
  });

    describe('SELF_DIRECTED_NON_REGISTERED_MARGIN registration', () => {
      test('supports transaction upload', () => {
        expect(WEALTHSIMPLE_TRANSACTION_SUPPORTED_TYPES.has('SELF_DIRECTED_NON_REGISTERED_MARGIN')).toBe(true);
      });

      test('supports pending reconciliation', () => {
        expect(WEALTHSIMPLE_PENDING_RECONCILIATION_TYPES.has('SELF_DIRECTED_NON_REGISTERED_MARGIN')).toBe(true);
      });

      test('is an investment account', () => {
        expect(isInvestmentAccount('SELF_DIRECTED_NON_REGISTERED_MARGIN')).toBe(true);
      });
    });

    describe('Joint Family RESP registration (MANAGED_JOINT_RESP_FAMILY, SELF_DIRECTED_JOINT_RESP_FAMILY)', () => {
      const jointRespTypes = [
        { type: 'MANAGED_JOINT_RESP_FAMILY', displayName: 'Managed Family RESP' },
        { type: 'SELF_DIRECTED_JOINT_RESP_FAMILY', displayName: 'Self Directed Family RESP' },
      ];

      test.each(jointRespTypes)('$type maps to brokerage resp and has display name', ({ type, displayName }) => {
        expect(getMonarchAccountTypeMapping(type)).toEqual({ type: 'brokerage', subtype: 'resp' });
        expect(getAccountTypeDisplayName(type)).toBe(displayName);
      });

      test.each(jointRespTypes)('$type supports transactions, pending reconciliation, and investment position sync', ({ type }) => {
        expect(WEALTHSIMPLE_TRANSACTION_SUPPORTED_TYPES.has(type)).toBe(true);
        expect(WEALTHSIMPLE_PENDING_RECONCILIATION_TYPES.has(type)).toBe(true);
        expect(isInvestmentAccount(type)).toBe(true);
      });
    });

  describe('Managed Portfolio RESP registration (MANAGED_PORTFOLIO_* RESP types)', () => {
    const managedPortfolioRespTypes = [
      { type: 'MANAGED_PORTFOLIO_RESP', displayName: 'Managed RESP' },
      { type: 'MANAGED_PORTFOLIO_RESP_FAMILY', displayName: 'Managed Family RESP' },
      { type: 'MANAGED_PORTFOLIO_JOINT_RESP', displayName: 'Managed RESP' },
      { type: 'MANAGED_PORTFOLIO_JOINT_RESP_FAMILY', displayName: 'Managed Family RESP' },
    ];

    test.each(managedPortfolioRespTypes)('$type maps to brokerage resp and has display name', ({ type, displayName }) => {
      expect(getMonarchAccountTypeMapping(type)).toEqual({ type: 'brokerage', subtype: 'resp' });
      expect(getAccountTypeDisplayName(type)).toBe(displayName);
    });

    test.each(managedPortfolioRespTypes)('$type supports transactions, pending reconciliation, and investment position sync', ({ type }) => {
      expect(WEALTHSIMPLE_TRANSACTION_SUPPORTED_TYPES.has(type)).toBe(true);
      expect(WEALTHSIMPLE_PENDING_RECONCILIATION_TYPES.has(type)).toBe(true);
      expect(isInvestmentAccount(type)).toBe(true);
    });
  });

  describe('Individual RESP registration (*_RESP_INDIVIDUAL* types)', () => {
    // Wealthsimple now reports individual RESPs with these names rather than
    // MANAGED_RESP / SELF_DIRECTED_RESP / MANAGED_PORTFOLIO_*_RESP.
    const individualRespTypes = [
      { type: 'MANAGED_RESP_INDIVIDUAL', displayName: 'Managed RESP' },
      { type: 'MANAGED_RESP_INDIVIDUAL_SELF', displayName: 'Managed RESP' },
      { type: 'MANAGED_RESP_INDIVIDUAL_OTHER', displayName: 'Managed RESP' },
      { type: 'MANAGED_JOINT_RESP_INDIVIDUAL_OTHER', displayName: 'Managed RESP' },
      { type: 'MANAGED_PORTFOLIO_RESP_INDIVIDUAL_SELF', displayName: 'Managed RESP' },
      { type: 'MANAGED_PORTFOLIO_RESP_INDIVIDUAL_OTHER', displayName: 'Managed RESP' },
      { type: 'MANAGED_PORTFOLIO_JOINT_RESP_INDIVIDUAL_OTHER', displayName: 'Managed RESP' },
      { type: 'SELF_DIRECTED_RESP_INDIVIDUAL', displayName: 'Self Directed RESP' },
      { type: 'SELF_DIRECTED_RESP_INDIVIDUAL_SELF', displayName: 'Self Directed RESP' },
      { type: 'SELF_DIRECTED_RESP_INDIVIDUAL_OTHER', displayName: 'Self Directed RESP' },
      { type: 'SELF_DIRECTED_JOINT_RESP_INDIVIDUAL_OTHER', displayName: 'Self Directed RESP' },
    ];

    test.each(individualRespTypes)('$type maps to brokerage resp and has display name', ({ type, displayName }) => {
      expect(getMonarchAccountTypeMapping(type)).toEqual({ type: 'brokerage', subtype: 'resp' });
      expect(getAccountTypeDisplayName(type)).toBe(displayName);
      expect(getWealthsimpleSyncGroup(type)).toBe('investing');
    });

    test.each(individualRespTypes)('$type supports transactions, pending reconciliation, and investment position sync', ({ type }) => {
      expect(WEALTHSIMPLE_TRANSACTION_SUPPORTED_TYPES.has(type)).toBe(true);
      expect(WEALTHSIMPLE_PENDING_RECONCILIATION_TYPES.has(type)).toBe(true);
      expect(isInvestmentAccount(type)).toBe(true);
    });
  });

  describe('BUSINESS_CHEQUING registration', () => {
    test('maps to depository checking with a display name', () => {
      expect(getMonarchAccountTypeMapping('BUSINESS_CHEQUING')).toEqual({ type: 'depository', subtype: 'checking' });
      expect(getAccountTypeDisplayName('BUSINESS_CHEQUING')).toBe('Business Chequing');
      expect(getWealthsimpleSyncGroup('BUSINESS_CHEQUING')).toBe('spendSave');
    });

    test('is treated with cash-account semantics', () => {
      expect(WEALTHSIMPLE_CASH_LIKE_TYPES.has('BUSINESS_CHEQUING')).toBe(true);
      expect(WEALTHSIMPLE_TRANSACTION_SUPPORTED_TYPES.has('BUSINESS_CHEQUING')).toBe(true);
      expect(WEALTHSIMPLE_PENDING_RECONCILIATION_TYPES.has('BUSINESS_CHEQUING')).toBe(true);
      expect(WEALTHSIMPLE_BALANCE_RECONSTRUCTION_TYPES.has('BUSINESS_CHEQUING')).toBe(false);
      expect(isInvestmentAccount('BUSINESS_CHEQUING')).toBe(false);
    });
  });

  describe('isSupportedWealthsimpleAccountType', () => {
    test('is true for mapped types', () => {
      expect(isSupportedWealthsimpleAccountType('CASH')).toBe(true);
      expect(isSupportedWealthsimpleAccountType('MANAGED_TFSA')).toBe(true);
    });

    test('is false for unmapped and empty types', () => {
      expect(isSupportedWealthsimpleAccountType('SOMETHING_NEW')).toBe(false);
      expect(isSupportedWealthsimpleAccountType('')).toBe(false);
    });
  });

  describe('cross-set consistency', () => {
    test('every cash-like type supports transactions', () => {
      for (const type of WEALTHSIMPLE_CASH_LIKE_TYPES) {
        expect(WEALTHSIMPLE_TRANSACTION_SUPPORTED_TYPES.has(type)).toBe(true);
      }
    });

    test('every cash-like type supports pending reconciliation', () => {
      for (const type of WEALTHSIMPLE_CASH_LIKE_TYPES) {
        expect(WEALTHSIMPLE_PENDING_RECONCILIATION_TYPES.has(type)).toBe(true);
      }
    });

    test('no cash-like type needs balance reconstruction', () => {
      for (const type of WEALTHSIMPLE_CASH_LIKE_TYPES) {
        expect(WEALTHSIMPLE_BALANCE_RECONSTRUCTION_TYPES.has(type)).toBe(false);
      }
    });

    test('no cash-like type is treated as an investment account', () => {
      for (const type of WEALTHSIMPLE_CASH_LIKE_TYPES) {
        expect(isInvestmentAccount(type)).toBe(false);
      }
    });

    test('every transaction-supported type has a Monarch type mapping', () => {
      for (const type of WEALTHSIMPLE_TRANSACTION_SUPPORTED_TYPES) {
        expect(getMonarchAccountTypeMapping(type)).not.toBeNull();
      }
    });

    test('every transaction-supported type has an explicit display name', () => {
      for (const type of WEALTHSIMPLE_TRANSACTION_SUPPORTED_TYPES) {
        // A missing entry falls back to returning the raw type unchanged
        expect(getAccountTypeDisplayName(type)).not.toBe(type);
      }
    });

    test('pending reconciliation types are a subset of transaction-supported types', () => {
      for (const type of WEALTHSIMPLE_PENDING_RECONCILIATION_TYPES) {
        expect(WEALTHSIMPLE_TRANSACTION_SUPPORTED_TYPES.has(type)).toBe(true);
      }
    });
  });
});

describe('getWealthsimpleSyncGroup', () => {
  test.each([
    ['CASH'],
    ['CASH_USD'],
    ['YOUTH_CASH'],
    ['HISA_PORTFOLIO_NON_REGISTERED'],
    ['HISA_PORTFOLIO_NON_REGISTERED_USD'],
    ['CREDIT_CARD'],
    ['PORTFOLIO_LINE_OF_CREDIT'],
  ])('puts %s in Spend & Save', (type) => {
    expect(getWealthsimpleSyncGroup(type)).toBe('spendSave');
  });

  test.each([
    ['MANAGED_TFSA'],
    ['MANAGED_PORTFOLIO_RESP'],
    ['SELF_DIRECTED_RRSP'],
    ['SELF_DIRECTED_NON_REGISTERED_MARGIN'],
    ['SELF_DIRECTED_CRYPTO'],
  ])('puts %s in Investing', (type) => {
    expect(getWealthsimpleSyncGroup(type)).toBe('investing');
  });

  test('returns null for unmapped and empty types', () => {
    expect(getWealthsimpleSyncGroup('SOMETHING_NEW')).toBeNull();
    expect(getWealthsimpleSyncGroup('')).toBeNull();
  });

  test('every group has a label', () => {
    expect(WEALTHSIMPLE_SYNC_GROUPS).toEqual(['spendSave', 'investing']);
    for (const group of WEALTHSIMPLE_SYNC_GROUPS) {
      expect(WEALTHSIMPLE_SYNC_GROUP_LABELS[group]).toEqual(expect.any(String));
    }
  });
});

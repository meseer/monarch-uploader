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
  isSupportedWealthsimpleAccountType,
  ACCOUNT_GROUPS,
  compareAccountTypes,
  hasPendingTransactions,
  isCashLikeType,
  isInvestmentType,
  needsBalanceReconstruction,
} from '../../../src/integrations/wealthsimple/accountTypes';
import manifest from '../../../src/integrations/wealthsimple/manifest';

const supportsTransactions = (type) => manifest.capabilitiesForAccount({ type }).hasTransactions !== false;

/** Groups an account of this type is in */
const groupsOf = (type) => ACCOUNT_GROUPS.filter((group) => group.includes({ type })).map((group) => group.id);

/** Every account type the uploader knows */
const KNOWN_TYPES = [
  'MANAGED_RESP_FAMILY',
  'MANAGED_JOINT_RESP_FAMILY',
  'MANAGED_RESP',
  'MANAGED_PORTFOLIO_RESP_FAMILY',
  'MANAGED_PORTFOLIO_JOINT_RESP_FAMILY',
  'MANAGED_PORTFOLIO_RESP',
  'MANAGED_PORTFOLIO_JOINT_RESP',
  'MANAGED_RESP_INDIVIDUAL',
  'MANAGED_RESP_INDIVIDUAL_SELF',
  'MANAGED_RESP_INDIVIDUAL_OTHER',
  'MANAGED_JOINT_RESP_INDIVIDUAL_OTHER',
  'MANAGED_PORTFOLIO_RESP_INDIVIDUAL_SELF',
  'MANAGED_PORTFOLIO_RESP_INDIVIDUAL_OTHER',
  'MANAGED_PORTFOLIO_JOINT_RESP_INDIVIDUAL_OTHER',
  'MANAGED_NON_REGISTERED',
  'MANAGED_TFSA',
  'MANAGED_RRSP',
  'SELF_DIRECTED_RESP_FAMILY',
  'SELF_DIRECTED_JOINT_RESP_FAMILY',
  'SELF_DIRECTED_RESP',
  'SELF_DIRECTED_RESP_INDIVIDUAL',
  'SELF_DIRECTED_RESP_INDIVIDUAL_SELF',
  'SELF_DIRECTED_RESP_INDIVIDUAL_OTHER',
  'SELF_DIRECTED_JOINT_RESP_INDIVIDUAL_OTHER',
  'SELF_DIRECTED_NON_REGISTERED',
  'SELF_DIRECTED_NON_REGISTERED_MARGIN',
  'SELF_DIRECTED_TFSA',
  'SELF_DIRECTED_RRSP',
  'SELF_DIRECTED_CRYPTO',
  'CASH',
  'CASH_USD',
  'YOUTH_CASH',
  'BUSINESS_CHEQUING',
  'HISA_PORTFOLIO_NON_REGISTERED',
  'HISA_PORTFOLIO_NON_REGISTERED_USD',
  'CREDIT_CARD',
  'PORTFOLIO_LINE_OF_CREDIT',
];

describe('Wealthsimple account type mappings', () => {
  describe('getMonarchAccountTypeMapping', () => {
    test('maps managed investment accounts to brokerage', () => {
      expect(getMonarchAccountTypeMapping('MANAGED_TFSA')).toEqual({ type: 'brokerage', subtype: 'tfsa' });
      expect(getMonarchAccountTypeMapping('MANAGED_RRSP')).toEqual({ type: 'brokerage', subtype: 'rrsp' });
      expect(getMonarchAccountTypeMapping('MANAGED_RESP')).toEqual({ type: 'brokerage', subtype: 'resp' });
      expect(getMonarchAccountTypeMapping('MANAGED_NON_REGISTERED')).toEqual({
        type: 'brokerage',
        subtype: 'brokerage',
      });
    });

    test('maps self-directed investment accounts to brokerage', () => {
      expect(getMonarchAccountTypeMapping('SELF_DIRECTED_TFSA')).toEqual({ type: 'brokerage', subtype: 'tfsa' });
      expect(getMonarchAccountTypeMapping('SELF_DIRECTED_CRYPTO')).toEqual({
        type: 'brokerage',
        subtype: 'cryptocurrency',
      });
    });

    test('maps cash accounts to depository checking', () => {
      expect(getMonarchAccountTypeMapping('CASH')).toEqual({ type: 'depository', subtype: 'checking' });
      expect(getMonarchAccountTypeMapping('CASH_USD')).toEqual({ type: 'depository', subtype: 'checking' });
      expect(getMonarchAccountTypeMapping('YOUTH_CASH')).toEqual({ type: 'depository', subtype: 'checking' });
    });

    test('maps credit cards and lines of credit', () => {
      expect(getMonarchAccountTypeMapping('CREDIT_CARD')).toEqual({ type: 'credit', subtype: 'credit_card' });
      expect(getMonarchAccountTypeMapping('PORTFOLIO_LINE_OF_CREDIT')).toEqual({
        type: 'loan',
        subtype: 'line_of_credit',
      });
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
        expect(getAccountTypeDisplayName('SELF_DIRECTED_NON_REGISTERED_MARGIN')).toBe(
          'Self Directed Non-Registered Margin',
        );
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
  describe('isCashLikeType', () => {
    test('contains the deposit-only account types', () => {
      expect(isCashLikeType('CASH')).toBe(true);
      expect(isCashLikeType('CASH_USD')).toBe(true);
      expect(isCashLikeType('YOUTH_CASH')).toBe(true);
      expect(isCashLikeType('HISA_PORTFOLIO_NON_REGISTERED')).toBe(true);
      expect(isCashLikeType('HISA_PORTFOLIO_NON_REGISTERED_USD')).toBe(true);
    });

    test('excludes credit, loan and investment types', () => {
      expect(isCashLikeType('CREDIT_CARD')).toBe(false);
      expect(isCashLikeType('PORTFOLIO_LINE_OF_CREDIT')).toBe(false);
      expect(isCashLikeType('MANAGED_TFSA')).toBe(false);
      expect(isCashLikeType('SELF_DIRECTED_TFSA')).toBe(false);
    });
  });

  describe.each([['HISA_PORTFOLIO_NON_REGISTERED'], ['HISA_PORTFOLIO_NON_REGISTERED_USD']])(
    '%s registration',
    (type) => {
      test('supports transaction upload', () => {
        expect(supportsTransactions(type)).toBe(true);
      });

      test('supports pending reconciliation', () => {
        expect(hasPendingTransactions(type)).toBe(true);
      });

      test('does NOT need balance reconstruction (balance comes from the API)', () => {
        expect(needsBalanceReconstruction(type)).toBe(false);
      });

      test('is NOT an investment account (no holdings or cash sync steps)', () => {
        expect(isInvestmentType(type)).toBe(false);
      });
    },
  );

  describe('YOUTH_CASH registration', () => {
    test('is treated with cash-account semantics', () => {
      expect(isCashLikeType('YOUTH_CASH')).toBe(true);
    });

    test('supports transaction upload', () => {
      expect(supportsTransactions('YOUTH_CASH')).toBe(true);
    });

    test('supports pending reconciliation', () => {
      expect(hasPendingTransactions('YOUTH_CASH')).toBe(true);
    });

    test('does NOT need balance reconstruction (balance comes from the API)', () => {
      expect(needsBalanceReconstruction('YOUTH_CASH')).toBe(false);
    });

    test('is NOT an investment account (no holdings or cash sync steps)', () => {
      expect(isInvestmentType('YOUTH_CASH')).toBe(false);
    });
  });

  describe('SELF_DIRECTED_NON_REGISTERED_MARGIN registration', () => {
    test('supports transaction upload', () => {
      expect(supportsTransactions('SELF_DIRECTED_NON_REGISTERED_MARGIN')).toBe(true);
    });

    test('supports pending reconciliation', () => {
      expect(hasPendingTransactions('SELF_DIRECTED_NON_REGISTERED_MARGIN')).toBe(true);
    });

    test('is an investment account', () => {
      expect(isInvestmentType('SELF_DIRECTED_NON_REGISTERED_MARGIN')).toBe(true);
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

    test.each(jointRespTypes)(
      '$type supports transactions, pending reconciliation, and investment position sync',
      ({ type }) => {
        expect(supportsTransactions(type)).toBe(true);
        expect(hasPendingTransactions(type)).toBe(true);
        expect(isInvestmentType(type)).toBe(true);
      },
    );
  });

  describe('Managed Portfolio RESP registration (MANAGED_PORTFOLIO_* RESP types)', () => {
    const managedPortfolioRespTypes = [
      { type: 'MANAGED_PORTFOLIO_RESP', displayName: 'Managed RESP' },
      { type: 'MANAGED_PORTFOLIO_RESP_FAMILY', displayName: 'Managed Family RESP' },
      { type: 'MANAGED_PORTFOLIO_JOINT_RESP', displayName: 'Managed RESP' },
      { type: 'MANAGED_PORTFOLIO_JOINT_RESP_FAMILY', displayName: 'Managed Family RESP' },
    ];

    test.each(managedPortfolioRespTypes)(
      '$type maps to brokerage resp and has display name',
      ({ type, displayName }) => {
        expect(getMonarchAccountTypeMapping(type)).toEqual({ type: 'brokerage', subtype: 'resp' });
        expect(getAccountTypeDisplayName(type)).toBe(displayName);
      },
    );

    test.each(managedPortfolioRespTypes)(
      '$type supports transactions, pending reconciliation, and investment position sync',
      ({ type }) => {
        expect(supportsTransactions(type)).toBe(true);
        expect(hasPendingTransactions(type)).toBe(true);
        expect(isInvestmentType(type)).toBe(true);
      },
    );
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
      expect(groupsOf(type)).toEqual(['investing']);
    });

    test.each(individualRespTypes)(
      '$type supports transactions, pending reconciliation, and investment position sync',
      ({ type }) => {
        expect(supportsTransactions(type)).toBe(true);
        expect(hasPendingTransactions(type)).toBe(true);
        expect(isInvestmentType(type)).toBe(true);
      },
    );
  });

  describe('BUSINESS_CHEQUING registration', () => {
    test('maps to depository checking with a display name', () => {
      expect(getMonarchAccountTypeMapping('BUSINESS_CHEQUING')).toEqual({ type: 'depository', subtype: 'checking' });
      expect(getAccountTypeDisplayName('BUSINESS_CHEQUING')).toBe('Business Chequing');
      expect(groupsOf('BUSINESS_CHEQUING')).toEqual(['spend-save']);
    });

    test('is treated with cash-account semantics', () => {
      expect(isCashLikeType('BUSINESS_CHEQUING')).toBe(true);
      expect(supportsTransactions('BUSINESS_CHEQUING')).toBe(true);
      expect(hasPendingTransactions('BUSINESS_CHEQUING')).toBe(true);
      expect(needsBalanceReconstruction('BUSINESS_CHEQUING')).toBe(false);
      expect(isInvestmentType('BUSINESS_CHEQUING')).toBe(false);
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
      for (const type of KNOWN_TYPES.filter(isCashLikeType)) {
        expect(supportsTransactions(type)).toBe(true);
      }
    });

    test('every cash-like type supports pending reconciliation', () => {
      for (const type of KNOWN_TYPES.filter(isCashLikeType)) {
        expect(hasPendingTransactions(type)).toBe(true);
      }
    });

    test('no cash-like type needs balance reconstruction', () => {
      for (const type of KNOWN_TYPES.filter(isCashLikeType)) {
        expect(needsBalanceReconstruction(type)).toBe(false);
      }
    });

    test('no cash-like type is treated as an investment account', () => {
      for (const type of KNOWN_TYPES.filter(isCashLikeType)) {
        expect(isInvestmentType(type)).toBe(false);
      }
    });

    test('every transaction-supported type has a Monarch type mapping', () => {
      for (const type of KNOWN_TYPES.filter(supportsTransactions)) {
        expect(getMonarchAccountTypeMapping(type)).not.toBeNull();
      }
    });

    test('every transaction-supported type has an explicit display name', () => {
      for (const type of KNOWN_TYPES.filter(supportsTransactions)) {
        // A missing entry falls back to returning the raw type unchanged
        expect(getAccountTypeDisplayName(type)).not.toBe(type);
      }
    });

    test('pending reconciliation types are a subset of transaction-supported types', () => {
      for (const type of KNOWN_TYPES.filter(hasPendingTransactions)) {
        expect(supportsTransactions(type)).toBe(true);
      }
    });
  });
});

describe('account groups', () => {
  test.each([
    ['CASH'],
    ['CASH_USD'],
    ['YOUTH_CASH'],
    ['HISA_PORTFOLIO_NON_REGISTERED'],
    ['HISA_PORTFOLIO_NON_REGISTERED_USD'],
    ['CREDIT_CARD'],
    ['PORTFOLIO_LINE_OF_CREDIT'],
  ])('puts %s in Spend & Save', (type) => {
    expect(groupsOf(type)).toEqual(['spend-save']);
  });

  test.each([
    ['MANAGED_TFSA'],
    ['MANAGED_PORTFOLIO_RESP'],
    ['SELF_DIRECTED_RRSP'],
    ['SELF_DIRECTED_NON_REGISTERED_MARGIN'],
    ['SELF_DIRECTED_CRYPTO'],
  ])('puts %s in Investing', (type) => {
    expect(groupsOf(type)).toEqual(['investing']);
  });

  test('leaves out unmapped and empty types', () => {
    expect(groupsOf('SOMETHING_NEW')).toEqual([]);
    expect(groupsOf('')).toEqual([]);
  });

  test('the menu lists Spend & Save first', () => {
    expect(ACCOUNT_GROUPS.map((group) => group.label)).toEqual(['Spend & Save', 'Investing']);
  });
});

test('settings list cards, then cash, then investments, then other debts, then unknown types', () => {
  const types = ['SOMETHING_NEW', 'PORTFOLIO_LINE_OF_CREDIT', 'MANAGED_TFSA', 'CASH', 'CREDIT_CARD'];
  expect(
    types
      .map((type) => ({ type }))
      .sort(compareAccountTypes)
      .map(({ type }) => type),
  ).toEqual([...types].reverse());
});

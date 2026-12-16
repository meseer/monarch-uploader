import { describe, it, expect } from 'vitest';
import {
  buildDisplayName,
  monarchSubtypeFor,
  normalizeAccounts,
} from '../../../src/integrations/webull/source/accounts';

describe('webull accounts', () => {
  it('maps customerType to Monarch subtypes', () => {
    expect(monarchSubtypeFor('TFSA')).toBe('tfsa');
    expect(monarchSubtypeFor('rrsp')).toBe('rrsp');
    expect(monarchSubtypeFor('RESP')).toBe('resp');
    expect(monarchSubtypeFor('CASH')).toBe('brokerage');
    expect(monarchSubtypeFor('MARGIN')).toBe('brokerage');
    expect(monarchSubtypeFor('UNKNOWN')).toBe('brokerage');
    expect(monarchSubtypeFor('')).toBe('brokerage');
  });

  it('builds readable display names with last-4 suffix', () => {
    expect(buildDisplayName('CASH', '1000001234')).toBe('Webull Cash (1234)');
    expect(buildDisplayName('TFSA', '1000005678')).toBe('Webull TFSA (5678)');
    expect(buildDisplayName('MARGIN', '99')).toBe('Webull Margin');
    expect(buildDisplayName('CUSTOM', '1000004321')).toBe('Webull CUSTOM (4321)');
    expect(buildDisplayName('', '')).toBe('Webull Brokerage');
  });

  it('normalizes open accounts and filters out unopen or incomplete entries', () => {
    const raw = {
      display: true,
      accountList: [
        {
          secAccountId: '123456789012345678',
          accountNumber: '1000001234',
          accountType: 'CASH',
          customerType: 'CASH',
          status: 'audit_success',
        },
        {
          secAccountId: '987654321098765432',
          accountNumber: '1000005678',
          accountType: 'CASH',
          customerType: 'TFSA',
          status: 'audit_success',
        },
        {
          secAccountId: '111222333444555666',
          accountNumber: '1000009012',
          accountType: 'MARGIN',
          status: 'audit_success',
        },
        {
          customerType: 'MARGIN',
          status: 'unopen',
        },
        {
          secAccountId: '',
          accountNumber: '1000009999',
          status: 'audit_success',
        },
      ],
    };

    expect(normalizeAccounts(raw)).toEqual([
      {
        accountId: '1000001234',
        secAccountId: '123456789012345678',
        customerType: 'CASH',
        accountType: 'CASH',
        status: 'audit_success',
        displayName: 'Webull Cash (1234)',
        currency: 'CAD',
      },
      {
        accountId: '1000005678',
        secAccountId: '987654321098765432',
        customerType: 'TFSA',
        accountType: 'CASH',
        status: 'audit_success',
        displayName: 'Webull TFSA (5678)',
        currency: 'CAD',
      },
      {
        accountId: '1000009012',
        secAccountId: '111222333444555666',
        customerType: 'MARGIN',
        accountType: 'MARGIN',
        status: 'audit_success',
        displayName: 'Webull Margin (9012)',
        currency: 'CAD',
      },
    ]);
  });

  it('returns empty array when accountList is missing and throws on non-object input', () => {
    expect(normalizeAccounts({})).toEqual([]);
    expect(() => normalizeAccounts(null)).toThrow(/unexpected account response/i);
  });
});

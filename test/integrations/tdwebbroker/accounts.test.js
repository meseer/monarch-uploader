import {
  buildDisplayName,
  monarchSubtypeFor,
  normalizeAccounts,
  typeLabelFor,
} from '../../../src/integrations/tdwebbroker/source/accounts';
import { CAD_NO, USD_NO, rawAccounts } from './helpers';

describe('tdwebbroker accounts', () => {
  it('keys each currency side by its printed number and keeps the API id in memory only', () => {
    const accounts = normalizeAccounts(rawAccounts());
    expect(accounts.map((a) => [a.accountId, a.currency, a.apiId])).toEqual([
      [CAD_NO, 'CAD', 'api-id-cad'],
      [USD_NO, 'USD', 'api-id-usd'],
    ]);
    expect(accounts[0]).toMatchObject({
      groupNumber: '12AB34',
      typeCode: 'SDRSP',
      status: 'OPEN',
      nickname: 'Retirement',
    });
  });

  it('names accounts by nickname, else type, always with the currency', () => {
    const accounts = normalizeAccounts(rawAccounts({ usd: { nickName: '' } }));
    expect(accounts.map((a) => a.displayName)).toEqual(['Retirement (CAD)', 'TD RRSP (USD)']);
    expect(buildDisplayName('  ', 'XYZ', '')).toBe('TD XYZ');
    expect(buildDisplayName('', '', 'CAD')).toBe('TD Account (CAD)');
  });

  it('falls back to the type name or description for the type code', () => {
    const [byName, byDescription] = normalizeAccounts([
      { id: 'a', number: '1', type: { name: 'TFSA' } },
      { id: 'b', number: '2', description: 'CASH' },
    ]);
    expect(byName.typeCode).toBe('TFSA');
    expect(byDescription.typeCode).toBe('CASH');
    expect(byDescription.currency).toBe('');
  });

  it('drops entries without an id or number and rejects a non-list', () => {
    expect(normalizeAccounts([{ id: 'x' }, { number: '9' }, null])).toEqual([]);
    expect(() => normalizeAccounts({})).toThrow(/unexpected account list/);
  });

  it('maps type codes to Monarch subtypes and labels', () => {
    expect(['SDRSP', 'RRSP', 'TFSA', 'FAMILY RESP', 'MARGIN', ''].map(monarchSubtypeFor)).toEqual([
      'rrsp',
      'rrsp',
      'tfsa',
      'resp',
      'brokerage',
      'brokerage',
    ]);
    expect(['SDRSP', 'TFSA', 'FHSA', 'RRIF', 'LIRA', 'RESP', 'MARGIN', 'CASH', 'ODD', ''].map(typeLabelFor)).toEqual([
      'RRSP',
      'TFSA',
      'FHSA',
      'RRIF',
      'LIRA',
      'RESP',
      'Margin',
      'Cash',
      'ODD',
      'Account',
    ]);
  });
});

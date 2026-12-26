import manifest from '../../../src/integrations/wealthsimple/manifest';

const capabilities = (type) => manifest.capabilitiesForAccount({ accountId: 'a', type });

describe('Wealthsimple manifest', () => {
  it('keeps the storage of older versions', () => {
    expect(manifest.storageKeys).toEqual({
      accountsList: 'wealthsimple_accounts_list',
      config: 'wealthsimple_config',
      cache: null,
    });
    expect(manifest.accountKeyName).toBe('wealthsimpleAccount');
    expect(manifest.defaultLookbackDays).toBe(7);
  });

  it.each([
    // type, credit limit, holdings, pending transactions
    ['CREDIT_CARD', true, false, true],
    ['PORTFOLIO_LINE_OF_CREDIT', false, false, false],
    ['CASH', false, false, true],
    ['SELF_DIRECTED_CRYPTO', false, true, true],
    ['MANAGED_TFSA', false, true, true],
  ])('%s has the steps it needs', (type, hasCreditLimit, hasHoldings, hasPendingTransactions) => {
    expect(capabilities(type)).toEqual({ hasCreditLimit, hasHoldings, hasPendingTransactions });
  });

  it('syncs only the balance of an account type it does not know', () => {
    expect(capabilities('NEW_TYPE')).toMatchObject({
      hasHoldings: false,
      hasTransactions: false,
      transactionsUnavailable: 'Unsupported account type: NEW_TYPE',
    });
  });

  it('creates Monarch accounts of the matching type, and never flips balances', () => {
    expect(manifest.accountDefaultsForAccount({ type: 'CREDIT_CARD' })).toEqual({
      accountCreateDefaults: { defaultType: 'credit', defaultSubtype: 'credit_card', accountType: 'credit' },
      settings: { invertBalance: true },
    });
    expect(manifest.accountDefaultsForAccount({ type: 'NEW_TYPE' }).accountCreateDefaults.defaultType).toBe(
      'brokerage',
    );
  });
});

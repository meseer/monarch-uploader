import manifest from '../../../src/integrations/tdwebbroker/manifest';

describe('tdwebbroker manifest', () => {
  it('has identity and site matching', () => {
    expect(manifest.id).toBe('tdwebbroker');
    expect(manifest.displayName).toBe('TD Direct Investing');
    expect(manifest.matchDomains).toEqual(['webbroker.td.com']);
    expect(manifest.storageKeys).toMatchObject({
      accountsList: 'tdwebbroker_accounts_list',
      config: 'tdwebbroker_config',
    });
    expect(manifest.accountKeyName).toBe('tdwebbrokerAccount');
    expect(manifest.logoUrl).toMatch(/^data:image\/svg\+xml,/);
    expect(manifest.logoCloudinaryId).toMatch(/^production\/account_logos\/[\w-]+\/\w+$/);
  });

  it('declares holdings, transactions, pending orders and balance history', () => {
    expect(manifest.capabilities).toMatchObject({
      hasTransactions: true,
      hasDeduplication: true,
      hasHoldings: true,
      hasBalanceHistory: true,
      hasBalanceReconstruction: true,
      hasCreditLimit: false,
      hasCategorization: false,
    });
    expect(manifest.configSchema.hasHoldingsMappings).toBe(true);
    expect(manifest.txIdPrefix).toBe('tdwebbroker-tx');
  });

  it('keeps balances positive and settings well formed', () => {
    const settings = Object.fromEntries(manifest.settings.map((s) => [s.key, s.default]));
    expect(settings).toMatchObject({ invertBalance: true, includePendingTransactions: true });
    manifest.settings.forEach((s) => expect(s.default).not.toBeUndefined());
  });

  it('creates investment accounts with a subtype from the TD type', () => {
    expect(manifest.accountDefaultsForAccount({ typeCode: 'SDRSP' }).accountCreateDefaults).toEqual({
      defaultType: 'brokerage',
      defaultSubtype: 'rrsp',
      accountType: 'brokerage',
    });
    expect(manifest.accountDefaultsForAccount({ raw: { typeCode: 'TFSA' } }).accountCreateDefaults.defaultSubtype).toBe(
      'tfsa',
    );
    expect(manifest.accountDefaultsForAccount({}).accountCreateDefaults.defaultSubtype).toBe('brokerage');
    expect(manifest.accountDefaultsForAccount(null).settings).toEqual({ invertBalance: true });
  });
});

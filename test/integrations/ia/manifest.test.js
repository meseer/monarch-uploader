import manifest from '../../../src/integrations/ia/manifest';
import injectionPoint from '../../../src/integrations/ia/source/injectionPoint';
import { AVAILABLE_INTEGRATIONS } from '../../../src/integrations';

describe('iA Financial Group manifest', () => {
  it('has the expected identity and matches both iA hosts', () => {
    expect(manifest.id).toBe('ia');
    expect(manifest.displayName).toBe('iA Financial Group');
    expect(manifest.faviconDomain).toBe('ia.ca');
    expect(manifest.matchDomains).toEqual(['clients.ia.ca', 'iac.secureweb.inalco.com']);
    expect(manifest.matchUrls).toEqual(['https://clients.ia.ca/*', 'https://iac.secureweb.inalco.com/*']);
    expect(manifest.accountKeyName).toBe('iaAccount');
  });

  it('has a short name for the narrow status lines', () => {
    expect(manifest.shortName).toBe('iA');
  });

  it('keeps the display name short enough for the settings tab column', () => {
    expect(manifest.displayName.length).toBeLessThanOrEqual(20);
  });

  it('declares balance, transactions, deduplication and cash-flow balance reconstruction', () => {
    expect(manifest.capabilities).toEqual({
      hasTransactions: true,
      hasDeduplication: true,
      hasBalanceHistory: true,
      hasCreditLimit: false,
      hasHoldings: false,
      hasBalanceReconstruction: true,
      hasCategorization: false,
    });
    expect(manifest.categoryConfig).toBeNull();
  });

  it('does not set txIdPrefix (ids are stored as reference numbers, not pending ids)', () => {
    expect(manifest.txIdPrefix).toBeUndefined();
  });

  it('declares storage keys and per-account settings', () => {
    expect(manifest.storageKeys).toEqual({ accountsList: 'ia_accounts_list', config: 'ia_config', cache: null });
    const keys = manifest.settings.map((s) => s.key);
    expect(keys).toEqual(
      expect.arrayContaining([
        'storeTransactionDetailsInNotes',
        'transactionRetentionDays',
        'transactionRetentionCount',
        'invertBalance',
      ]),
    );
    manifest.settings.forEach((s) => expect(s.default).not.toBeUndefined());
  });

  it('creates RRSP brokerage accounts whose balance stays positive', () => {
    const defaults = {
      defaultType: 'brokerage',
      defaultSubtype: 'rrsp',
      accountType: 'brokerage',
      balanceOnlyTracking: true,
    };
    expect(manifest.accountCreateDefaults).toEqual(defaults);
    expect(manifest.accountDefaultsForAccount({})).toEqual({
      accountCreateDefaults: defaults,
      settings: { invertBalance: true },
    });
    // The shared balance upload negates unless invertBalance is true.
    expect(manifest.settings.find((s) => s.key === 'invertBalance').default).toBe(true);
  });

  it('does not offer the manual holdings account in the creation dialog', () => {
    expect(manifest.accountCreateDefaults.balanceOnlyTracking).toBe(true);
  });

  it('has a Monarch logo for new accounts and a high-resolution logo for the settings UI', () => {
    expect(manifest.logoCloudinaryId).toMatch(/^production\/account_logos\/[0-9a-f-]+\/[a-z0-9]+$/);
    expect(manifest.logoUrl).toMatch(/^data:image\/svg\+xml,/);
    const svg = decodeURIComponent(manifest.logoUrl.replace('data:image/svg+xml,', ''));
    expect(svg).toContain('<svg');
    expect(svg).toContain('#003BA9');
    // The lettermark only: no grey elephant, which is unreadable at small sizes.
    expect(svg).not.toContain('#7C878E');
  });

  it('is registered in the integrations barrel', () => {
    expect(AVAILABLE_INTEGRATIONS.some((m) => m.manifest.id === 'ia')).toBe(true);
  });
});

describe('iA injection point', () => {
  const modeFor = (url) => injectionPoint.pageModes.find((mode) => mode.urlPattern.test(url));

  it('injects above the Shortcuts section on the clients.ia.ca home page', () => {
    const mode = modeFor('/');
    expect(mode.id).toBe('clients-home');
    expect(mode.selectors).toEqual([
      { selector: 'section[data-analytics-scope="Home,ShortcutsBox"]', insertMethod: 'insertBefore' },
    ]);
  });

  it('shows a bar at the top of the portal content on the dashboard for any person and page id', () => {
    ['/RCMWPV18/Participant/1234567/10100/TableauBord', '/RCMWPV18/Participant/7654321/10105/TableauBord'].forEach(
      (path) => {
        const mode = modeFor(path);
        expect(mode.id).toBe('portal-dashboard');
        expect(mode.selectors).toEqual([{ selector: '#content', insertMethod: 'prepend' }]);
        expect(mode.layout).toBe('bar');
      },
    );
  });

  it('shows the same bar on both balance pages for any contract', () => {
    [
      '/RCMWPV18/Participant/1234567/7654321/PART/10110/Solde',
      '/RCMWPV18/Participant/1234567/7654321/PART/10111/Solde',
      '/RCMWPV18/Participant/1/2/ABC/10111/Solde',
    ].forEach((path) => {
      const mode = modeFor(path);
      expect(mode.id).toBe('portal-balance');
      expect(mode.selectors).toEqual([{ selector: '#content', insertMethod: 'prepend' }]);
      expect(mode.layout).toBe('bar');
    });
  });

  it('uses the compact card layout on the narrow clients.ia.ca column', () => {
    expect(modeFor('/').layout).toBe('compact');
  });

  it('matches the blue of both iA sites for the title and the upload button', () => {
    expect(manifest.brandColor.toLowerCase()).toBe('#064dd9');
    injectionPoint.pageModes.forEach((mode) => expect(mode.containerStyle.buttonColor.toLowerCase()).toBe('#064dd9'));
  });

  it('removes the grey border and the width cap so it blends into the host pages', () => {
    injectionPoint.pageModes.forEach((mode) => {
      expect(mode.containerStyle.border).toBe('none');
      expect(mode.containerStyle.maxWidth).toBe('none');
    });
    expect(injectionPoint.containerStyle.background).toBe('#ffffff');
  });

  it('does not match other portal or clients pages', () => {
    [
      '/RCMWPV18/Participant/1234567/7654321/PART/10160/Transaction',
      '/RCMWPV18/Participant/1234567/7654321/PART/10110/Solde/Details',
      '/authorize-callback',
      '/documents',
    ].forEach((path) => expect(modeFor(path)).toBeUndefined());
  });

  it('skips the SSO callback and sign-off pages', () => {
    expect(injectionPoint.skipPatterns.some((p) => p.test('/authorize-callback'))).toBe(true);
    expect(injectionPoint.skipPatterns.some((p) => p.test('/RCMWPV18/Logoff'))).toBe(true);
  });

  it('uses the all-accounts UI everywhere and is flagged as an SPA', () => {
    injectionPoint.pageModes.forEach((mode) => expect(mode.uiType).toBe('all-accounts'));
    expect(injectionPoint.isSPA).toBe(true);
    expect(injectionPoint.containerId).toBe('monarch-uploader-ia');
  });
});

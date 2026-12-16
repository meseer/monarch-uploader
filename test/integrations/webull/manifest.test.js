import { describe, it, expect } from 'vitest';
import * as webullModule from '../../../src/integrations/webull';
import manifest from '../../../src/integrations/webull/manifest';
import injectionPoint from '../../../src/integrations/webull/source/injectionPoint';

describe('webull manifest and module barrel', () => {
  it('exports all required integration module members', () => {
    expect(webullModule.manifest).toBe(manifest);
    expect(typeof webullModule.createApi).toBe('function');
    expect(typeof webullModule.createAuth).toBe('function');
    expect(webullModule.injectionPoint).toBe(injectionPoint);
    expect(webullModule.syncHooks).toBeDefined();
    expect(webullModule.monarchMapper).toBeDefined();
  });

  it('resolves per-account defaults from customerType', () => {
    expect(manifest.accountDefaultsForAccount({ customerType: 'TFSA' })).toEqual({
      accountCreateDefaults: { defaultType: 'brokerage', defaultSubtype: 'tfsa', accountType: 'brokerage' },
      settings: { invertBalance: true },
    });
    expect(manifest.accountDefaultsForAccount({ raw: { customerType: 'RRSP' } })).toEqual({
      accountCreateDefaults: { defaultType: 'brokerage', defaultSubtype: 'rrsp', accountType: 'brokerage' },
      settings: { invertBalance: true },
    });
    expect(manifest.accountDefaultsForAccount(null)).toEqual({
      accountCreateDefaults: { defaultType: 'brokerage', defaultSubtype: 'brokerage', accountType: 'brokerage' },
      settings: { invertBalance: true },
    });
  });

  it('matches /center/ and skips login/profile routes', () => {
    const mode = injectionPoint.pageModes[0];
    expect(mode.urlPattern.test('/center/')).toBe(true);
    expect(mode.urlPattern.test('/center')).toBe(true);
    expect(mode.urlPattern.test('/center/modify-personal-data')).toBe(false);
    expect(injectionPoint.skipPatterns.some((p) => p.test('/center/modify-personal-data'))).toBe(true);
  });
});

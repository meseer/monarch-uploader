/**
 * Registers the Wealthsimple manifest, which is where the shared services find
 * its storage keys. Import it in tests that read stored Wealthsimple accounts
 * or settings.
 */
import { registerIntegration, isRegistered } from '../../src/core/integrationRegistry';
import manifest from '../../src/integrations/wealthsimple/manifest';

if (!isRegistered('wealthsimple')) {
  registerIntegration({ manifest, api: {}, auth: {}, injectionPoint: {} });
}

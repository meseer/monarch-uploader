import { webcrypto } from 'node:crypto';
import { registerIntegration, clearRegistry } from '../../../src/core/integrationRegistry';
import rogersbank from '../../../src/integrations/rogersbank/manifest';
import { startSetupCopy, updateSetupCopy } from '../../../src/services/setup/setupCopy';
import { createSetupLock } from '../../../src/services/setup/setupLock';
import { startSetup } from '../../../src/services/setup/setupStart';
import { createFakeFistful } from '../../helpers/fakeFistful';

beforeAll(() => vi.stubGlobal('crypto', webcrypto));
afterAll(() => vi.unstubAllGlobals());

describe('the setup when a page opens', () => {
  let fistful;
  let lock;
  let laptop;
  let desktop;
  const open = (browser) => {
    fistful.use(browser);
    startSetup();
  };
  const update = async (browser) => {
    open(browser);
    await updateSetupCopy('sam', lock);
  };
  const config = (browser) => JSON.parse(browser.rogersbank_config);
  const account = (browser) => JSON.parse(browser.rogersbank_accounts_list)[0];

  beforeEach(async () => {
    clearRegistry();
    registerIntegration({ manifest: rogersbank, api: {}, auth: {}, injectionPoint: {} });
    fistful = createFakeFistful();
    lock = await createSetupLock('11'.repeat(32));
    // As an old version left it: the sign is converted when the page opens
    laptop = {
      rogersbank_config: '{"settings":{"lookbackDays":9},"categoryMappings":{"GROCERY":"Food"}}',
      rogersbank_accounts_list: '[{"rogersbankAccount":{"id":"1"},"monarchAccount":{"id":"m1"},"invertBalance":false}]',
    };
    desktop = {};
    open(laptop);
    await startSetupCopy('sam', lock);
    open(desktop);
    await startSetupCopy('sam', lock);
  });

  it('converts the sign once, for every browser', async () => {
    await update(desktop);
    await update(laptop);
    expect([account(laptop).invertBalance, account(desktop).invertBalance]).toEqual([true, true]);
  });

  it.each([
    [
      'is gone',
      () => {
        delete laptop.rogersbank_config;
      },
    ],
    [
      'was cut short',
      () => {
        laptop.rogersbank_config = laptop.rogersbank_config.slice(0, 20);
      },
    ],
  ])('brings settings back that a migration would have written over, when the value %s', async (_what, lose) => {
    lose();
    await update(laptop);
    await update(desktop);
    for (const browser of [laptop, desktop]) {
      expect(config(browser)).toMatchObject({ settings: { lookbackDays: 9 }, categoryMappings: { GROCERY: 'Food' } });
      expect(account(browser).invertBalance).toBe(true);
    }
  });

  it('brings them back at a later visit too, when Fistful was out of reach at first', async () => {
    delete laptop.rogersbank_config;
    fistful.state.isDown = true;
    await expect(update(laptop)).rejects.toThrow();
    open(laptop);
    fistful.state.isDown = false;
    await update(laptop);
    await update(desktop);
    for (const browser of [laptop, desktop]) {
      expect(config(browser)).toMatchObject({ settings: { lookbackDays: 9 }, categoryMappings: { GROCERY: 'Food' } });
      expect(account(browser).invertBalance).toBe(true);
    }
  });
});

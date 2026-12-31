/**
 * What a Wealthsimple sync sends to Monarch and stores, for every account type.
 *
 * The snapshot was recorded with the code from before Wealthsimple became a
 * module, so its diff in git history shows every change of behaviour since.
 * Only the network, Monarch and the dialogs are faked.
 */

import { clearRegistry, registerIntegration } from '../../../src/core/integrationRegistry';
import manifest from '../../../src/integrations/wealthsimple/manifest';
import syncHooks from '../../../src/integrations/wealthsimple/sinks/monarch/syncHooks';
import source from '../../../src/integrations/wealthsimple/source/accountSource';
import { createApi } from '../../../src/integrations/wealthsimple/source/client';
import { syncAccountsTogether } from '../../../src/services/common/multiAccountSync';
import { showMonarchAccountSelectorWithCreate } from '../../../src/ui/components/accountSelectorWithCreate';
import {
  showManualTransactionCategorization,
  showMonarchCategorySelector,
} from '../../../src/ui/components/categorySelector';
import { showDatePickerWithOptionsPromise } from '../../../src/ui/components/datePicker';
import { showProgressDialog } from '../../../src/ui/components/progressDialog';
import { showMonarchSecuritySelector } from '../../../src/ui/components/securitySelector';
import { NOW, SCENARIOS } from './parityScenarios';
import { describeOutcome, setUpWorld } from './parityWorld';

vi.mock('../../../src/api/monarch');
vi.mock('../../../src/ui/toast', () => ({ default: { show: vi.fn() } }));
vi.mock('../../../src/api/fistful', async (importOriginal) => ({
  ...(await importOriginal()),
  sendSyncOutcome: vi.fn(),
}));
vi.mock('../../../src/ui/components/fistfulOffer', () => ({
  offerFistfulBeforeFirstSync: vi.fn(),
  showFistfulDuringSync: vi.fn(async () => {}),
}));
vi.mock('../../../src/ui/components/accountSelectorWithCreate', () => ({
  showMonarchAccountSelectorWithCreate: vi.fn(),
}));
vi.mock('../../../src/ui/components/categorySelector', () => ({
  showManualTransactionCategorization: vi.fn(),
  showMonarchCategorySelector: vi.fn(),
}));
vi.mock('../../../src/ui/components/datePicker', () => ({ showDatePickerWithOptionsPromise: vi.fn() }));
vi.mock('../../../src/ui/components/progressDialog', () => ({ showProgressDialog: vi.fn() }));
vi.mock('../../../src/ui/components/securitySelector', () => ({ showMonarchSecuritySelector: vi.fn() }));

/** Answer every dialog and note that it was shown */
function answerDialogs(scenario, log) {
  showMonarchAccountSelectorWithCreate.mockImplementation(async (accounts, done, _close, type, defaults) => {
    log.prompts.push([
      'pick Monarch account',
      type,
      defaults.defaultName,
      defaults.defaultType,
      defaults.defaultSubtype,
      defaults.defaultBalance ?? null,
      defaults.warningMessage ?? null,
    ]);
    done(
      scenario.choice ?? {
        id: 'm-new',
        displayName: 'New Account',
        newlyCreated: true,
        isManual: true,
        manualInvestmentsTrackingMethod: 'holdings',
      },
    );
  });
  showDatePickerWithOptionsPromise.mockImplementation(async (date, _text, options) => {
    log.prompts.push(['pick start date', date, options]);
    return scenario.picker ?? { date, reconstructBalance: options.reconstructCheckedByDefault };
  });
  showManualTransactionCategorization.mockImplementation(async (tx, done) => {
    log.prompts.push(['categorize by hand', tx.externalCanonicalId]);
    done({ merchant: 'Picked Merchant', category: { name: 'Picked Category' } });
  });
  showMonarchCategorySelector.mockImplementation(async (name, done) => {
    log.prompts.push(['pick category', name]);
    done({ name: 'Shopping', assignmentType: 'once' });
  });
  showMonarchSecuritySelector.mockImplementation(async (position, done) => {
    log.prompts.push(['pick security', position.security.symbol]);
    done({ id: `ms-${position.security.symbol}`, name: position.security.symbol });
  });
  showProgressDialog.mockImplementation(() => ({
    initSteps: vi.fn(),
    updateStepStatus: (_id, step, status) => {
      log.steps[step] = status;
    },
    updateProgress: (_id, status) => {
      log.steps.account = status;
    },
    updateBalanceChange: (_id, change) => {
      log.balanceChange = change;
    },
    onCancel: vi.fn(),
    isCancelled: () => false,
    hideCancel: vi.fn(),
    close: vi.fn(),
    showSummary: (summary) => {
      log.summary = summary;
    },
  }));
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date(NOW) });
  Object.defineProperty(document, 'cookie', { writable: true, configurable: true, value: '' });
});
afterEach(() => {
  clearRegistry();
  vi.useRealTimers();
});

/** Sync every account, as the upload button does */
async function syncAll() {
  const api = createApi();
  registerIntegration({ manifest, api, auth: {}, injectionPoint: {}, monarchMapper: {}, syncHooks, source });
  const accounts = await api.getAccounts();
  await syncAccountsTogether({
    integrationId: manifest.id,
    manifest,
    hooks: syncHooks,
    source,
    api,
    accounts: accounts.map((account) => ({ account, accountDisplayName: account.displayName })),
  });
}

it.each(Object.keys(SCENARIOS))('%s', async (name) => {
  const world = setUpWorld(SCENARIOS[name]);
  answerDialogs(SCENARIOS[name], world.log);
  await syncAll();
  expect(describeOutcome(world)).toMatchSnapshot();
});

it('asks once for what the credit limit, the balance and the transactions share', async () => {
  const name = 'credit card: later sync from the checkpoint';
  const { log } = setUpWorld(SCENARIOS[name]);
  answerDialogs(SCENARIOS[name], log);
  await syncAll();
  const count = (operation) => log.requests.filter((request) => request === operation).length;
  expect(count('FetchActivityFeedItems')).toBe(1);
  expect(count('FetchCreditCardAccountSummary')).toBeLessThanOrEqual(2); // naming the card, then the sync
});

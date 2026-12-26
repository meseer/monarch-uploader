/**
 * Generic UI Manager: single-account pages and the inline layout.
 *
 * A page mode may narrow an upload to the accounts its page shows
 * (`selectAccounts`), and may lay the uploader out as one short `inline` row.
 */

import toast from '../../../src/ui/toast';
import { initGenericUI } from '../../../src/ui/generic/uiManager';
import { syncAccountsTogether } from '../../../src/services/common/multiAccountSync';

vi.mock('../../../src/core/utils', () => ({ debugLog: vi.fn() }));
vi.mock('../../../src/ui/toast', () => ({ default: { show: vi.fn() } }));
vi.mock('../../../src/services/common/multiAccountSync', () => ({ syncAccountsTogether: vi.fn() }));
vi.mock('../../../src/ui/components/settingsModal', () => ({ showSettingsModal: vi.fn() }));
vi.mock('../../../src/services/auth', () => ({
  default: { getMonarchCredentials: vi.fn(() => ({ csrfToken: 'test' })) },
}));

const ACCOUNTS = [
  { accountId: 'a', displayName: 'A', page: 'one' },
  { accountId: 'b', displayName: 'B', page: 'two' },
  { accountId: 'c', displayName: 'C', page: 'two' },
];

const pageOf = (url) => /page=(\w+)/.exec(url)?.[1];

function buildEntry(id, api, modeOverrides = {}) {
  return {
    manifest: { id, displayName: 'Page Test', brandColor: '#038203' },
    injectionPoint: {
      containerId: `monarch-uploader-${id}`,
      selectors: [],
      isSPA: true,
      pageModes: [
        {
          id: 'account',
          urlPattern: /^#\/account/,
          uiType: 'single-account',
          selectors: [{ selector: '#content', insertMethod: 'prepend' }],
          selectAccounts: (accounts, url) => accounts.filter((account) => account.page === pageOf(url)),
          ...modeOverrides,
        },
      ],
      skipPatterns: [],
    },
    api,
    syncHooks: {},
  };
}

const button = () => document.getElementById('generic-upload-button');
const syncedIds = () => syncAccountsTogether.mock.calls[0][0].accounts.map((item) => item.account.accountId);

beforeEach(() => {
  document.body.innerHTML = '<div id="content"></div>';
  document.head.querySelectorAll('[id$="-layout-style"]').forEach((el) => el.remove());
  vi.clearAllMocks();
  syncAccountsTogether.mockResolvedValue({ success: 1, failed: 0, skipped: 0, cancelled: false });
});

afterEach(() => {
  window.location.hash = '';
});

describe('single-account pages', () => {
  it('syncs only the accounts the page shows', async () => {
    window.location.hash = '#/account?page=two';
    const api = {
      getAccountsSummary: vi.fn().mockResolvedValue(ACCOUNTS),
      checkConnection: vi.fn().mockResolvedValue(),
    };
    await initGenericUI(buildEntry('page-a', api));

    button().click();
    await vi.waitFor(() => expect(syncAccountsTogether).toHaveBeenCalledTimes(1));
    expect(syncedIds()).toEqual(['b', 'c']);
  });

  it('refreshes the account list once when the page account is not in it', async () => {
    window.location.hash = '#/account?page=two';
    const api = {
      getAccountsSummary: vi.fn().mockResolvedValueOnce([ACCOUNTS[0]]).mockResolvedValue(ACCOUNTS),
      checkConnection: vi.fn().mockResolvedValue(),
    };
    await initGenericUI(buildEntry('page-b', api));

    button().click();
    await vi.waitFor(() => expect(syncAccountsTogether).toHaveBeenCalledTimes(1));
    expect(api.getAccountsSummary).toHaveBeenCalledTimes(2);
    expect(syncedIds()).toEqual(['b', 'c']);
  });

  it('refuses to sync when the page account cannot be found', async () => {
    window.location.hash = '#/account?page=three';
    const api = {
      getAccountsSummary: vi.fn().mockResolvedValue(ACCOUNTS),
      checkConnection: vi.fn().mockResolvedValue(),
    };
    await initGenericUI(buildEntry('page-c', api));

    button().click();
    await vi.waitFor(() =>
      expect(toast.show).toHaveBeenCalledWith(
        'Could not tell which Page Test account this page shows. Please refresh the page.',
        'error',
      ),
    );
    expect(syncAccountsTogether).not.toHaveBeenCalled();
  });

  it('syncs every account on pages without a selection', async () => {
    window.location.hash = '#/account?page=two';
    const api = {
      getAccountsSummary: vi.fn().mockResolvedValue(ACCOUNTS),
      checkConnection: vi.fn().mockResolvedValue(),
    };
    await initGenericUI(buildEntry('page-d', api, { selectAccounts: undefined }));

    button().click();
    await vi.waitFor(() => expect(syncAccountsTogether).toHaveBeenCalledTimes(1));
    expect(syncedIds()).toEqual(['a', 'b', 'c']);
  });
});

describe('inline layout', () => {
  it('lays title, status and button out in one row sized to its content', async () => {
    window.location.hash = '#/account?page=one';
    const api = {
      getAccountsSummary: vi.fn().mockResolvedValue(ACCOUNTS),
      checkConnection: vi.fn().mockResolvedValue(),
    };
    await initGenericUI(buildEntry('page-e', api, { layout: 'inline' }));

    const container = document.getElementById('monarch-uploader-page-e');
    expect(container.dataset.layout).toBe('inline');
    const css = document.getElementById('monarch-uploader-page-e-layout-style').textContent;
    expect(css).toContain('grid-template-areas: "head stat btn"');
    expect(css).toContain('width: auto !important');
    expect(css).toContain('#page-e-ui-header [id$="-version-badge"] { display: none !important; }');
    expect(css).toContain('#page-e-uploader-subtitle { display: none; }');
    expect(css).not.toContain('data-layout="bar"]');
  });
});

import toast from '../../../src/ui/toast';
import { initGenericUI } from '../../../src/ui/generic/uiManager';
import { syncAccountsTogether } from '../../../src/services/common/multiAccountSync';
import { shareSyncOutcome } from '../../../src/services/syncReport';
import { isSetupMissing } from '../../../src/services/setup/setupCopy';
import { showSettingsModal } from '../../../src/ui/components/settingsModal';
import { openSetupBeforeSync } from '../../../src/ui/components/setupCopy';
import { openSetupForSettings } from '../../../src/ui/components/setupHome';

vi.mock('../../../src/core/utils', () => ({
  debugLog: vi.fn(),
}));

vi.mock('../../../src/ui/toast', () => ({
  default: {
    show: vi.fn(),
  },
}));

vi.mock('../../../src/services/common/multiAccountSync', () => ({
  syncAccountsTogether: vi.fn(),
}));

vi.mock('../../../src/services/syncReport', async (original) => ({ ...(await original()), shareSyncOutcome: vi.fn() }));
vi.mock('../../../src/ui/components/settingsModal', () => ({
  showSettingsModal: vi.fn(),
}));

vi.mock('../../../src/ui/components/setupHome', async (original) => ({
  ...(await original()),
  openSetupForSettings: vi.fn(),
}));
vi.mock('../../../src/ui/components/setupCopy', async (original) => ({
  ...(await original()),
  openSetupBeforeSync: vi.fn(),
}));
vi.mock('../../../src/services/setup/setupCopy', async (original) => ({
  ...(await original()),
  isSetupMissing: vi.fn(() => false),
}));

vi.mock('../../../src/services/auth', () => ({
  default: {
    getMonarchCredentials: vi.fn(() => ({ csrfToken: 'test' })),
  },
}));

describe('Generic UI Manager initialization idempotency', () => {
  beforeEach(() => {
    document.body.innerHTML = '<div class="side-menu"><div class="quick-actions-container"></div></div>';
    vi.clearAllMocks();
  });

  it('prevents duplicate Upload to Monarch buttons and toasts when concurrent initializations race', async () => {
    const resolvers = [];
    const api = {
      getAccountsSummary: vi.fn(
        () =>
          new Promise((resolve) => {
            resolvers.push(resolve);
          }),
      ),
    };

    const registryEntry = {
      manifest: {
        id: 'pcfinancial-race-test',
        displayName: 'PC Financial',
        brandColor: '#333333',
      },
      injectionPoint: {
        containerId: 'monarch-uploader-pcfinancial-race-test',
        selectors: [{ selector: 'div.quick-actions-container', insertMethod: 'insertAfter' }],
        isSPA: true,
        pageModes: [
          {
            id: 'banking',
            urlPattern: /\//,
            uiType: 'all-accounts',
            selectors: [{ selector: 'div.quick-actions-container', insertMethod: 'insertAfter' }],
          },
        ],
        skipPatterns: [/login/],
        containerStyle: {
          background: '#e0d9ff',
          border: '2px solid rgba(198, 185, 255, 0.2)',
          borderRadius: '12px',
          boxShadow: 'none',
          padding: '12px',
        },
      },
      api,
      syncHooks: {},
    };

    // Start two overlapping initializations while probeConnection is still awaiting the network
    const init1 = initGenericUI(registryEntry);
    const init2 = initGenericUI(registryEntry);

    resolvers.forEach((resolve) => resolve([{ accountId: 'acc-1', displayName: 'PC Mastercard (5570)' }]));
    await Promise.all([init1, init2]);

    const container = document.getElementById('monarch-uploader-pcfinancial-race-test');
    expect(container).not.toBeNull();
    expect(container.style.borderRadius).toBe('12px');

    const uploadButtonContainers = container.querySelectorAll('#generic-upload-button-container');
    expect(uploadButtonContainers).toHaveLength(1);

    const connectionContainers = container.querySelectorAll('#generic-connection-status');
    expect(connectionContainers).toHaveLength(1);

    const initializedToasts = toast.show.mock.calls.filter(
      ([msg]) => msg === 'PC Financial Balance Uploader initialized',
    );
    expect(initializedToasts).toHaveLength(1);
  });
});

describe('Generic UI Manager per-page-mode style and layout', () => {
  const buildEntry = (modeOverrides = {}) => ({
    manifest: { id: 'style-test', displayName: 'Style Test', brandColor: '#064DD9' },
    injectionPoint: {
      containerId: 'monarch-uploader-style-test',
      selectors: [],
      isSPA: true,
      pageModes: [
        {
          id: 'main',
          urlPattern: /.*/,
          uiType: 'all-accounts',
          selectors: [{ selector: '#content', insertMethod: 'prepend' }],
          ...modeOverrides,
        },
      ],
      skipPatterns: [],
      containerStyle: { background: '#ffffff', borderRadius: '4px', padding: '12px' },
    },
    api: { getAccountsSummary: vi.fn().mockResolvedValue([{ accountId: 'a', displayName: 'A' }]) },
    syncHooks: {},
  });

  beforeEach(() => {
    document.body.innerHTML = '<div id="content"><h1 id="existing-title">Title</h1></div>';
    document.head.querySelectorAll('[id$="-layout-style"]').forEach((el) => el.remove());
    vi.clearAllMocks();
  });

  it('merges the page mode style over the global one', async () => {
    await initGenericUI(
      buildEntry({
        containerStyle: {
          padding: '24px 32px',
          border: 'none',
          maxWidth: 'none',
          width: 'auto',
          fontFamily: 'Open Sans',
          borderLeft: '4px solid #064DD9',
          buttonColor: '#064DD9',
        },
      }),
    );
    const container = document.getElementById('monarch-uploader-style-test');
    expect(container.style.padding).toBe('24px 32px');
    expect(container.style.background).toBe('rgb(255, 255, 255)');
    expect(container.style.borderRadius).toBe('4px');
    expect(container.style.maxWidth).toBe('none');
    expect(container.style.width).toBe('auto');
    expect(container.style.fontFamily).toBe('Open Sans');
    expect(container.style.borderLeft).toContain('4px solid');
    expect(container.querySelector('#generic-upload-button').style.backgroundColor).toBe('rgb(6, 77, 217)');
  });

  it('keeps the defaults for integrations that set nothing', async () => {
    await initGenericUI(buildEntry());
    const container = document.getElementById('monarch-uploader-style-test');
    expect(container.style.maxWidth).toBe('480px');
    expect(container.style.width).toBe('100%');
    expect(container.dataset.layout).toBeUndefined();
    expect(container.querySelector('#generic-upload-button').style.backgroundColor).toBe('rgb(40, 167, 69)');
    expect(document.getElementById('monarch-uploader-style-test-layout-style')).toBeNull();
  });

  it('prepends into the target and lays out as a bar when asked', async () => {
    await initGenericUI(buildEntry({ layout: 'bar' }));
    const content = document.getElementById('content');
    const container = document.getElementById('monarch-uploader-style-test');
    expect(content.firstElementChild).toBe(container);
    expect(container.dataset.layout).toBe('bar');

    const css = document.getElementById('monarch-uploader-style-test-layout-style').textContent;
    expect(css).toContain('#monarch-uploader-style-test[data-layout="bar"]');
    expect(css).toContain('grid-template-areas: "head btn" "stat btn"');
    expect(css).toContain('@media (max-width: 520px)');
  });

  it('lays a compact card out with the title on top and status and button underneath', async () => {
    await initGenericUI(buildEntry({ layout: 'compact' }));
    const container = document.getElementById('monarch-uploader-style-test');
    expect(container.dataset.layout).toBe('compact');

    const css = document.getElementById('monarch-uploader-style-test-layout-style').textContent;
    expect(css).toContain('#monarch-uploader-style-test[data-layout="compact"]');
    expect(css).toContain('grid-template-areas: "head head" "stat btn"');
    expect(css).not.toContain('data-layout="bar"]');
  });

  it('stacks the status lines vertically in both compact layouts', async () => {
    for (const layout of ['bar', 'compact']) {
      document.getElementById('monarch-uploader-style-test')?.remove();
      document.getElementById('monarch-uploader-style-test-layout-style')?.remove();
      await initGenericUI(buildEntry({ layout }));
      const css = document.getElementById('monarch-uploader-style-test-layout-style').textContent;
      expect(css).toContain(
        `[data-layout="${layout}"] > #generic-connection-status {\n      flex-direction: column !important`,
      );
    }
  });

  it('uses the short name in the status lines when the manifest has one', async () => {
    const entry = buildEntry();
    entry.manifest = { ...entry.manifest, displayName: 'A Very Long Institution Name', shortName: 'Short' };
    await initGenericUI(entry);
    const status = document.querySelector('#monarch-uploader-style-test .institution-status');
    expect(status.textContent).toContain('Short: Connected');
    expect(status.textContent).not.toContain('Long');
  });

  it('hides the redundant subtitle in the compact layouts', async () => {
    await initGenericUI(buildEntry({ layout: 'bar' }));
    expect(document.getElementById('style-test-uploader-subtitle')).not.toBeNull();
    const css = document.getElementById('monarch-uploader-style-test-layout-style').textContent;
    expect(css).toContain('#style-test-uploader-subtitle { display: none; }');
  });

  it('adds the bar stylesheet only once', async () => {
    await initGenericUI(buildEntry({ layout: 'bar' }));
    document.getElementById('monarch-uploader-style-test').remove();
    await initGenericUI(buildEntry({ layout: 'bar' }));
    expect(document.querySelectorAll('#monarch-uploader-style-test-layout-style')).toHaveLength(1);
  });
});

describe('Generic UI Manager quick connection check', () => {
  const buildEntry = (api) => ({
    manifest: { id: 'quick-test', displayName: 'Quick Test', brandColor: '#064DD9' },
    injectionPoint: {
      containerId: 'monarch-uploader-quick-test',
      selectors: [{ selector: '#content', insertMethod: 'prepend' }],
      isSPA: true,
      pageModes: [],
      skipPatterns: [],
    },
    api,
    syncHooks: {},
  });

  beforeEach(() => {
    document.body.innerHTML = '<div id="content"></div>';
    vi.clearAllMocks();
  });

  it('shows the upload button before the session check answers, without a false "Connected"', async () => {
    let answer;
    const api = {
      getAccountsSummary: vi.fn(),
      checkConnection: vi.fn(
        () =>
          new Promise((resolve) => {
            answer = resolve;
          }),
      ),
    };
    await initGenericUI(buildEntry(api));

    const container = document.getElementById('monarch-uploader-quick-test');
    expect(container.querySelector('#generic-upload-button')).not.toBeNull();
    expect(container.querySelector('.institution-status').textContent).toContain('Checking...');
    expect(api.getAccountsSummary).not.toHaveBeenCalled();

    answer();
    await vi.waitFor(() => {
      expect(container.querySelector('.institution-status').textContent).toContain('Connected');
    });
    expect(container.querySelector('#generic-upload-button')).not.toBeNull();
    expect(api.getAccountsSummary).not.toHaveBeenCalled();
  });

  it('replaces the button with the waiting message when the check fails', async () => {
    let fail;
    const api = {
      getAccountsSummary: vi.fn(),
      checkConnection: vi.fn(
        () =>
          new Promise((_, reject) => {
            fail = reject;
          }),
      ),
    };
    await initGenericUI(buildEntry(api));
    const container = document.getElementById('monarch-uploader-quick-test');

    fail(new Error('Not signed in'));
    await vi.waitFor(() => {
      expect(container.querySelector('.institution-status').textContent).toContain('Not connected');
    });
    expect(container.querySelector('#generic-upload-button')).toBeNull();
    expect(container.querySelector('#generic-auth-waiting-message')).not.toBeNull();
  });

  it('still waits for full discovery for integrations without a quick check', async () => {
    const api = { getAccountsSummary: vi.fn().mockResolvedValue([{ accountId: 'a', displayName: 'A' }]) };
    await initGenericUI(buildEntry(api));
    const container = document.getElementById('monarch-uploader-quick-test');
    expect(api.getAccountsSummary).toHaveBeenCalledTimes(1);
    expect(container.querySelector('.institution-status').textContent).toContain('Connected');
  });
});

describe('Generic UI Manager upload button while uploading', () => {
  const buildEntry = (id, api) => ({
    manifest: { id, displayName: 'Busy Test', brandColor: '#064DD9' },
    injectionPoint: {
      containerId: `monarch-uploader-${id}`,
      selectors: [{ selector: '#content', insertMethod: 'prepend' }],
      isSPA: true,
      pageModes: [],
      skipPatterns: [],
    },
    api,
    syncHooks: {},
  });
  const button = () => document.getElementById('generic-upload-button');
  const accounts = [{ accountId: 'a', displayName: 'A' }];

  let finishSync;
  beforeEach(() => {
    document.body.innerHTML = '<div id="content"></div>';
    vi.clearAllMocks();
    finishSync = undefined;
    syncAccountsTogether.mockImplementation(
      () =>
        new Promise((resolve) => {
          finishSync = () => resolve({ success: 1, failed: 0, skipped: 0, cancelled: false });
        }),
    );
  });

  it('disables the button and changes its label as soon as it is clicked', async () => {
    const api = {
      getAccountsSummary: vi.fn().mockResolvedValue(accounts),
      checkConnection: vi.fn().mockResolvedValue(),
    };
    await initGenericUI(buildEntry('busy-a', api));
    expect(button().textContent).toBe('Upload to Monarch');

    button().click();
    expect(button().disabled).toBe(true);
    expect(button().textContent).toBe('Fetching...');

    await vi.waitFor(() => expect(button().textContent).toBe('Syncing...'));
    expect(button().disabled).toBe(true);

    finishSync();
    await vi.waitFor(() => expect(button().textContent).toBe('Upload to Monarch'));
    expect(button().disabled).toBe(false);
  });

  it('starts only one sync however often the button is clicked', async () => {
    const api = {
      getAccountsSummary: vi.fn().mockResolvedValue(accounts),
      checkConnection: vi.fn().mockResolvedValue(),
    };
    await initGenericUI(buildEntry('busy-b', api));
    const first = button();

    first.click();
    first.click();
    button().click();
    await vi.waitFor(() => expect(syncAccountsTogether).toHaveBeenCalledTimes(1));
    first.click();

    expect(syncAccountsTogether).toHaveBeenCalledTimes(1);
    expect(api.getAccountsSummary).toHaveBeenCalledTimes(1);
    finishSync();
  });

  it('keeps a rebuilt button disabled while the sync is still running', async () => {
    let answerCheck;
    const api = {
      getAccountsSummary: vi.fn().mockResolvedValue(accounts),
      checkConnection: vi.fn(
        () =>
          new Promise((resolve) => {
            answerCheck = resolve;
          }),
      ),
    };
    await initGenericUI(buildEntry('busy-c', api));

    // Click before the background session check answers, then let it answer: the
    // status refresh replaces the button with a new one in the middle of the sync.
    const original = button();
    original.click();
    await vi.waitFor(() => expect(syncAccountsTogether).toHaveBeenCalledTimes(1));
    answerCheck();
    await vi.waitFor(() => expect(button()).not.toBe(original));

    expect(button().disabled).toBe(true);
    expect(button().textContent).toBe('Syncing...');
    button().click();
    expect(syncAccountsTogether).toHaveBeenCalledTimes(1);

    finishSync();
    await vi.waitFor(() => expect(button().disabled).toBe(false));
    expect(button().textContent).toBe('Upload to Monarch');
  });

  it('allows another upload after a failed one', async () => {
    const api = {
      getAccountsSummary: vi.fn().mockRejectedValueOnce(new Error('Not signed in')).mockResolvedValue(accounts),
      checkConnection: vi.fn().mockResolvedValue(),
    };
    await initGenericUI(buildEntry('busy-d', api));

    button().click();
    await vi.waitFor(() => expect(button()?.disabled).toBe(false));
    expect(syncAccountsTogether).not.toHaveBeenCalled();
    expect(shareSyncOutcome).toHaveBeenCalledWith({
      institution: 'busy-d',
      result: 'failed',
      problem: 'signed_out',
      seconds: 0,
      accounts: 0,
      transactions: 0,
    });

    button().click();
    await vi.waitFor(() => expect(syncAccountsTogether).toHaveBeenCalledTimes(1));
    finishSync();
    expect(shareSyncOutcome).toHaveBeenCalledTimes(1);
  });

  it('keeps the button at its idle width while busy, whatever the label says', async () => {
    const original = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetWidth');
    Object.defineProperty(HTMLElement.prototype, 'offsetWidth', { configurable: true, get: () => 150 });
    try {
      const api = {
        getAccountsSummary: vi.fn().mockResolvedValue(accounts),
        checkConnection: vi.fn().mockResolvedValue(),
      };
      await initGenericUI(buildEntry('busy-e', api));
      expect(button().style.whiteSpace).toBe('nowrap');
      expect(button().style.minWidth).toBe('');

      button().click();
      expect(button().style.minWidth).toBe('150px');
      await vi.waitFor(() => expect(button().textContent).toBe('Syncing...'));
      expect(button().style.minWidth).toBe('150px');

      finishSync();
      await vi.waitFor(() => expect(button().disabled).toBe(false));
      expect(button().style.minWidth).toBe('');
    } finally {
      if (original) Object.defineProperty(HTMLElement.prototype, 'offsetWidth', original);
      else delete HTMLElement.prototype.offsetWidth;
    }
  });
});

describe('Generic UI Manager when this browser stores none of the setup', () => {
  const entry = {
    manifest: { id: 'missing-setup', displayName: 'Missing Setup', brandColor: '#333333' },
    injectionPoint: {
      containerId: 'monarch-uploader-missing-setup',
      selectors: [],
      pageModes: [
        {
          id: 'main',
          urlPattern: /.*/,
          uiType: 'all-accounts',
          selectors: [{ selector: '#content', insertMethod: 'prepend' }],
        },
      ],
      skipPatterns: [],
    },
    api: { getAccountsSummary: vi.fn(async () => [{ accountId: 'a', displayName: 'A' }]) },
    syncHooks: {},
  };

  beforeEach(async () => {
    document.body.innerHTML = '<div id="content"></div>';
    vi.clearAllMocks();
    await initGenericUI(entry);
  });

  it.each([
    [true, 1],
    [false, 0],
  ])('opens the settings only once it is there (%s)', async (isThere, times) => {
    openSetupForSettings.mockResolvedValue(isThere);
    document.getElementById('missing-setup-settings-button').click();
    await vi.waitFor(() => expect(openSetupForSettings).toHaveBeenCalled());
    await Promise.resolve();
    expect(showSettingsModal).toHaveBeenCalledTimes(times);
  });

  it.each([
    [true, 1],
    [false, 0],
  ])('gets it before a sync looks at any account (%s)', async (isThere, times) => {
    isSetupMissing.mockReturnValueOnce(true);
    openSetupBeforeSync.mockResolvedValue(isThere);
    syncAccountsTogether.mockResolvedValue({ success: 1, failed: 0, skipped: 0, closed: 0, cancelled: false });
    const button = () => document.getElementById('generic-upload-button');
    button().click();
    await vi.waitFor(() => expect(button().disabled).toBe(false));
    expect(openSetupBeforeSync).toHaveBeenCalledTimes(1);
    expect(syncAccountsTogether).toHaveBeenCalledTimes(times);
  });
});

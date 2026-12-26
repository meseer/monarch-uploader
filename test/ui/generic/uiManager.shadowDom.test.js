/** Generic UI Manager on a site that renders inside open shadow roots. */

import toast from '../../../src/ui/toast';
import { initGenericUI } from '../../../src/ui/generic/uiManager';
import { queryAllDeep } from '../../../src/ui/generic/shadowDom';
import { syncAccountsTogether } from '../../../src/services/common/multiAccountSync';

vi.mock('../../../src/core/utils', () => ({ debugLog: vi.fn() }));
vi.mock('../../../src/ui/toast', () => ({ default: { show: vi.fn() } }));
vi.mock('../../../src/services/common/multiAccountSync', () => ({ syncAccountsTogether: vi.fn() }));
vi.mock('../../../src/ui/components/settingsModal', () => ({ showSettingsModal: vi.fn() }));
vi.mock('../../../src/services/auth', () => ({
  default: { getMonarchCredentials: vi.fn(() => ({ csrfToken: 'test' })) },
}));

/** A page whose content sits two shadow roots deep; returns the inner root */
function renderPage() {
  document.body.innerHTML = '<div id="shell"></div>';
  const outer = document.getElementById('shell').attachShadow({ mode: 'open' });
  outer.innerHTML = '<div id="trading"></div>';
  return outer.getElementById('trading').attachShadow({ mode: 'open' });
}

let uniqueId = 0;
function buildEntry({ mode = {}, manifest = {} } = {}) {
  uniqueId += 1;
  const id = `shadow-${uniqueId}`;
  return {
    manifest: { id, displayName: 'Shadow Bank', brandColor: '#227c20', ...manifest },
    injectionPoint: {
      containerId: `uploader-${id}`,
      selectors: [],
      isSPA: true,
      shadowDom: true,
      pageModes: [
        {
          id: 'home',
          urlPattern: /.*/,
          uiType: 'all-accounts',
          selectors: [{ selector: '.sidebar', insertMethod: 'insertBefore' }],
          ...mode,
        },
      ],
      skipPatterns: [],
    },
    api: {
      checkConnection: vi.fn(async () => {}),
      getAccountsSummary: vi.fn(async () => [{ accountId: 'a', displayName: 'A' }]),
    },
    syncHooks: {},
  };
}
const flush = () => vi.advanceTimersByTimeAsync(600);
const cards = (entry) => queryAllDeep(`#${entry.injectionPoint.containerId}`);

describe('generic UI inside shadow roots', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    syncAccountsTogether.mockResolvedValue({ success: 1, failed: 0, skipped: 0, closed: 0, cancelled: false });
  });
  afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
  });

  it('finds elements at any shadow depth, outer ones first', () => {
    const inner = renderPage();
    inner.innerHTML = '<p class="x">inner</p>';
    document.body.insertAdjacentHTML('beforeend', '<p class="x">outer</p>');
    expect(queryAllDeep('.x').map((el) => el.textContent)).toEqual(['outer', 'inner']);
  });

  it('injects next to a target in a shadow root, with its styles in the same root', async () => {
    const inner = renderPage();
    inner.innerHTML = '<div class="sidebar"></div>';
    const entry = buildEntry({ mode: { layout: 'compact' } });
    await initGenericUI(entry);
    await flush();
    expect(cards(entry)).toHaveLength(1);
    expect(cards(entry)[0].nextElementSibling.className).toBe('sidebar');
    expect(inner.querySelector('style')).not.toBeNull();
    expect(document.head.querySelector(`#${entry.injectionPoint.containerId}-layout-style`)).toBeNull();
  });

  it('injects once the target renders, and again after a re-render drops the UI', async () => {
    const inner = renderPage();
    const entry = buildEntry();
    const started = initGenericUI(entry);
    await vi.advanceTimersByTimeAsync(60000);
    await started;
    expect(cards(entry)).toHaveLength(0);

    inner.innerHTML = '<div class="sidebar"></div>';
    await flush();
    await flush();
    expect(cards(entry)).toHaveLength(1);

    inner.innerHTML = '<div class="sidebar"></div>';
    await flush();
    await flush();
    expect(cards(entry)).toHaveLength(1);
    expect(cards(entry)[0].querySelectorAll('#generic-upload-button')).toHaveLength(1);
  });

  it('adds the custom stylesheet of an integration next to its card, once', async () => {
    const inner = renderPage();
    inner.innerHTML = '<div class="sidebar"></div>';
    const entry = buildEntry();
    entry.injectionPoint.customCss = '#card { color: red; }';
    await initGenericUI(entry);
    await flush();
    inner.querySelector(`#${entry.injectionPoint.containerId}`).remove();
    await flush();
    await flush();
    expect(cards(entry)).toHaveLength(1);
    const styles = inner.querySelectorAll(`#${entry.injectionPoint.containerId}-custom-style`);
    expect([...styles].map((style) => style.textContent)).toEqual(['#card { color: red; }']);
  });

  async function upload(entry) {
    renderPage().innerHTML = '<div class="sidebar"></div>';
    await initGenericUI(entry);
    await flush();
    cards(entry)[0].querySelector('#generic-upload-button').click();
    await flush();
  }

  it('says why nothing happened when every account is turned off', async () => {
    syncAccountsTogether.mockResolvedValue({ success: 0, failed: 0, skipped: 1, closed: 0, cancelled: false });
    await upload(buildEntry());
    expect(toast.show).toHaveBeenCalledWith(expect.stringContaining('sync is turned off'), 'info');
  });
});

import { renderFistfulSection } from '../../src/ui/components/settingsModalFistful';
import { createSettingsModal } from '../../src/ui/components/settingsModal';
import * as fistful from '../../src/services/fistful';
import toast from '../../src/ui/toast';

vi.mock('../../src/services/fistful', () => ({
  isFistfulEnabled: vi.fn(),
  getFistfulConnection: vi.fn(),
  disconnectFistful: vi.fn(),
  waitForFistfulConnection: vi.fn(),
  countDevice: vi.fn(),
  FistfulUpdateNeededError: class extends Error {},
}));
vi.mock('../../src/ui/toast', () => ({ default: { show: vi.fn() } }));

const CONNECTION = { personName: 'Sam Maple', browserLabel: 'Firefox on Linux', expiresAt: '2026-06-30T12:00:00.000Z' };
const settle = () =>
  new Promise((resolve) => {
    setTimeout(resolve, 0);
  });
const byId = (id) => document.getElementById(id);
const status = () => byId('fistful-status').textContent;

describe('Fistful section of the settings', () => {
  let container;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.restoreAllMocks();
    document.body.innerHTML = '<div id="container"></div>';
    container = byId('container');
    fistful.isFistfulEnabled.mockReturnValue(false);
    fistful.getFistfulConnection.mockResolvedValue(null);
    fistful.disconnectFistful.mockResolvedValue(undefined);
    global.GM_addElement = vi.fn();
  });

  it('comes first on the General tab, and asks Fistful nothing until somebody signs in', async () => {
    document.body.appendChild(createSettingsModal());
    await settle();
    const button = byId('fistful-sign-in-button');
    expect(button.textContent.trim()).toBe('Sign in with Google');
    expect(byId('settings-fistful-container').parentElement.textContent).toContain('Privacy');
    expect(
      button.compareDocumentPosition(byId('settings-log-level-select')) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(fistful.getFistfulConnection).not.toHaveBeenCalled();
  });

  it('keeps the sync settings apart from the account and from privacy', async () => {
    fistful.isFistfulEnabled.mockReturnValue(true);
    fistful.getFistfulConnection.mockResolvedValue({ ...CONNECTION, setupOwner: true });
    renderFistfulSection(container);
    await settle();
    expect(byId('fistful-sync-group').textContent).toMatch(/^Sync.*Settings sync/);
    expect(byId('fistful-sync-settings').contains(byId('fistful-account'))).toBe(false);
    expect(byId('fistful-privacy-settings').contains(byId('sync-sharing-setting'))).toBe(true);
    expect(byId('fistful-privacy-group').getAttribute('aria-labelledby')).toBe('fistful-privacy-title');
  });

  it('has no sync settings without an account', () => {
    renderFistfulSection(container);
    expect(byId('fistful-sync-group')).toBeNull();
    expect(byId('fistful-privacy-group')).not.toBeNull();
  });

  it('shows the logo, and links to what Fistful keeps', () => {
    renderFistfulSection(container);
    expect(container.querySelectorAll('h3 svg rect')).toHaveLength(5);
    expect(container.querySelector('a').href).toBe('https://fistful.app/privacy');
  });

  describe('signing in', () => {
    let finish;
    let fail;
    let signal;
    let popup;

    beforeEach(() => {
      popup = { close: vi.fn() };
      vi.spyOn(window, 'open').mockImplementation(() => popup);
      fistful.waitForFistfulConnection.mockImplementation(
        (given) =>
          new Promise((resolve, reject) => {
            signal = given;
            finish = resolve;
            fail = reject;
            given.addEventListener('abort', () => resolve(null));
          }),
      );
      renderFistfulSection(container);
      byId('fistful-sign-in-button').click();
    });

    it('takes one click here, then names the person', async () => {
      expect(window.open).toHaveBeenCalledWith(
        expect.stringMatching(/^https:\/\/fistful\.app\/connect#[0-9a-f]{64}$/),
        'fistfulConnect',
        expect.any(String),
      );
      expect(status()).toContain('Continue in the new window');
      finish(CONNECTION);
      await settle();
      expect(popup.close).toHaveBeenCalled();
      expect(status()).toBe('Signed in as Sam Maple');
    });

    it('does not mind a window that can no longer be reached', async () => {
      popup.close.mockImplementation(() => {
        throw new Error('cut off');
      });
      finish(CONNECTION);
      await settle();
      expect(status()).toBe('Signed in as Sam Maple');
    });

    it('asks for an update when this version is too old', async () => {
      fail(new fistful.FistfulUpdateNeededError());
      await settle();
      expect(popup.close).toHaveBeenCalled();
      expect(status()).toBe('Update Monarch Uploader to use Fistful');
      expect(container.querySelector('button')).toBeNull();
    });

    it('stops waiting on Cancel', async () => {
      byId('fistful-cancel-button').click();
      await settle();
      expect(signal.aborted).toBe(true);
      expect(byId('fistful-sign-in-button')).not.toBeNull();
    });

    it('stops waiting when the settings are closed', async () => {
      container.remove();
      await new Promise((resolve) => {
        setTimeout(resolve, 1100);
      });
      expect(signal.aborted).toBe(true);
    });
  });

  it('explains a blocked window', () => {
    vi.spyOn(window, 'open').mockReturnValue(null);
    renderFistfulSection(container);
    byId('fistful-sign-in-button').click();
    expect(toast.show).toHaveBeenCalledWith(expect.stringContaining('Popup blocked'), 'error', 5000);
    expect(fistful.waitForFistfulConnection).not.toHaveBeenCalled();
    expect(byId('fistful-sign-in-button')).not.toBeNull();
  });

  describe('after signing in before', () => {
    beforeEach(() => fistful.isFistfulEnabled.mockReturnValue(true));

    it('says who is signed in', async () => {
      fistful.getFistfulConnection.mockResolvedValue(CONNECTION);
      renderFistfulSection(container);
      await settle();
      expect(status()).toBe('Signed in as Sam Maple');
    });

    it('offers to sign in again once the connection has ended', async () => {
      renderFistfulSection(container);
      await settle();
      expect(byId('fistful-sign-in-button')).not.toBeNull();
    });

    it('signs out', async () => {
      fistful.getFistfulConnection.mockResolvedValue(CONNECTION);
      renderFistfulSection(container);
      await settle();
      byId('fistful-sign-out-button').click();
      expect(byId('fistful-sign-out-button').disabled).toBe(true);
      await settle();
      expect(fistful.disconnectFistful).toHaveBeenCalledTimes(1);
      expect(byId('fistful-sign-in-button')).not.toBeNull();
    });

    it('says so when signing out did not work', async () => {
      fistful.getFistfulConnection.mockResolvedValue(CONNECTION);
      fistful.disconnectFistful.mockRejectedValue(new Error('offline'));
      renderFistfulSection(container);
      await settle();
      byId('fistful-sign-out-button').click();
      await settle();
      expect(status()).toBe('Signed in as Sam Maple');
      expect(byId('fistful-sign-out-button').disabled).toBe(false);
      expect(toast.show).toHaveBeenCalledWith(expect.stringContaining("Couldn't sign out"), 'error');
    });

    it('asks for an update when Fistful has retired this version', async () => {
      fistful.getFistfulConnection.mockRejectedValue(new fistful.FistfulUpdateNeededError());
      renderFistfulSection(container);
      await settle();
      expect(status()).toBe('Update Monarch Uploader to use Fistful');
      expect(container.querySelector('button')).toBeNull();
    });

    it('offers another try when Fistful cannot be reached', async () => {
      fistful.getFistfulConnection.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(CONNECTION);
      renderFistfulSection(container);
      await settle();
      expect(status()).toBe("Can't reach Fistful.");
      byId('fistful-retry-button').click();
      await settle();
      expect(status()).toBe('Signed in as Sam Maple');
    });
  });
});

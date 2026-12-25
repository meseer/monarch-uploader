import { renderFistfulTab, renderFistfulToggleSection } from '../../src/ui/components/settingsModalFistful';
import { createSettingsModal, showSettingsModal } from '../../src/ui/components/settingsModal';
import * as fistful from '../../src/services/fistful';
import toast from '../../src/ui/toast';

vi.mock('../../src/services/fistful', () => ({
  isFistfulEnabled: vi.fn(),
  enableFistful: vi.fn(),
  disableFistful: vi.fn(),
  getFistfulConnection: vi.fn(),
  disconnectFistful: vi.fn(),
  waitForFistfulConnection: vi.fn(),
  FistfulUpdateNeededError: class extends Error {},
}));
vi.mock('../../src/ui/toast', () => ({ default: { show: vi.fn() } }));

const CONNECTION = { personName: 'Sam Maple', browserLabel: 'Firefox on Linux', expiresAt: '2026-06-30T12:00:00.000Z' };
const settle = () => new Promise((resolve) => { setTimeout(resolve, 0); });
const byId = (id) => document.getElementById(id);
const dialogButton = (text) => [...document.querySelectorAll('button')].filter((button) => button.textContent === text).at(-1);
const status = () => byId('fistful-status').textContent;

describe('Fistful settings', () => {
  let container;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.restoreAllMocks();
    document.body.innerHTML = '<div id="container"></div>';
    container = byId('container');
    fistful.isFistfulEnabled.mockReturnValue(false);
    fistful.getFistfulConnection.mockResolvedValue(null);
    fistful.disconnectFistful.mockResolvedValue(undefined);
    fistful.disableFistful.mockResolvedValue(true);
    global.GM_addElement = vi.fn();
  });

  describe('in the settings modal', () => {
    const tabNames = (modal) => [...modal.querySelectorAll('.settings-tab-button')].map((tab) => tab.textContent);

    it('shows no Fistful tab and asks Fistful nothing while it is off', async () => {
      const modal = createSettingsModal();
      await settle();
      expect(tabNames(modal).some((name) => name.includes('Fistful'))).toBe(false);
      expect(modal.querySelector('#settings-fistful-container')).not.toBeNull();
      expect(fistful.getFistfulConnection).not.toHaveBeenCalled();
    });

    it('shows the tab when it is on, and asks only once the tab is opened', async () => {
      fistful.isFistfulEnabled.mockReturnValue(true);
      const modal = createSettingsModal();
      document.body.appendChild(modal);
      await settle();
      expect(fistful.getFistfulConnection).not.toHaveBeenCalled();
      [...modal.querySelectorAll('.settings-tab-button')].find((tab) => tab.textContent.includes('Fistful')).click();
      await settle();
      expect(fistful.getFistfulConnection).toHaveBeenCalledTimes(1);
      expect(status()).toBe('This browser is not connected');
    });

    it('opens on the General tab when used as a click listener', () => {
      const button = document.createElement('button');
      button.addEventListener('click', showSettingsModal);
      button.click();
      expect(byId('settings-log-level-select')).not.toBeNull();
    });

    it('reopens on the Fistful tab once turned on', async () => {
      fistful.enableFistful.mockImplementation(() => fistful.isFistfulEnabled.mockReturnValue(true));
      showSettingsModal();
      byId('settings-fistful-toggle').click();
      await settle();
      expect(status()).toBe('This browser is not connected');
      expect(document.querySelectorAll('.settings-modal-backdrop')).toHaveLength(1);
    });
  });

  describe('turning it off', () => {
    beforeEach(() => fistful.isFistfulEnabled.mockReturnValue(true));

    it('ends the connection', async () => {
      const onChange = vi.fn();
      renderFistfulToggleSection(container, onChange);
      byId('settings-fistful-toggle').click();
      await settle();
      expect(fistful.disableFistful).toHaveBeenCalledTimes(1);
      expect(onChange).toHaveBeenCalledWith(false);
      expect(toast.show).not.toHaveBeenCalled();
    });

    it('redraws at once, and never again when Fistful answers later', async () => {
      let finish;
      fistful.disableFistful.mockReturnValue(new Promise((resolve) => { finish = resolve; }));
      const onChange = vi.fn();
      renderFistfulToggleSection(container, onChange);
      byId('settings-fistful-toggle').click();
      expect(onChange).toHaveBeenCalledTimes(1);
      container.remove();
      finish(true);
      await settle();
      expect(onChange).toHaveBeenCalledTimes(1);
    });

    it('does not say it is off when the user turned it on again meanwhile', async () => {
      fistful.disableFistful.mockResolvedValue(false);
      renderFistfulToggleSection(container, vi.fn());
      byId('settings-fistful-toggle').click();
      await settle();
      expect(toast.show).not.toHaveBeenCalled();
    });

    it('says where to disconnect when Fistful could not be reached', async () => {
      fistful.disableFistful.mockResolvedValue(false);
      renderFistfulToggleSection(container, () => fistful.isFistfulEnabled.mockReturnValue(false));
      byId('settings-fistful-toggle').click();
      await settle();
      expect(toast.show).toHaveBeenCalledWith(expect.stringContaining('https://fistful.app'), 'warning', 6000);
    });
  });

  describe('connected', () => {
    beforeEach(async () => {
      fistful.getFistfulConnection.mockResolvedValue(CONNECTION);
      renderFistfulTab(container);
      await settle();
    });

    it('names the person, this browser and the last day', () => {
      expect(status()).toBe('Connected to Fistful as Sam Maple');
      expect(container.textContent).toContain('"Firefox on Linux"');
      expect(container.textContent).toContain('2026');
    });

    it('disconnects after a confirmation', async () => {
      byId('fistful-disconnect-button').click();
      await settle();
      expect(fistful.disconnectFistful).not.toHaveBeenCalled();
      dialogButton('Disconnect').click();
      await settle();
      expect(fistful.disconnectFistful).toHaveBeenCalledTimes(1);
      expect(status()).toBe('This browser is not connected');
    });

    it('takes one click at a time', async () => {
      const button = byId('fistful-disconnect-button');
      button.click();
      button.click();
      await settle();
      expect(button.disabled).toBe(true);
      expect([...document.querySelectorAll('button')].filter((x) => x.textContent === 'Cancel')).toHaveLength(1);
      dialogButton('Cancel').click();
      await settle();
      expect(button.disabled).toBe(false);
    });

    it('stays connected when the confirmation is cancelled', async () => {
      byId('fistful-disconnect-button').click();
      await settle();
      dialogButton('Cancel').click();
      await settle();
      expect(fistful.disconnectFistful).not.toHaveBeenCalled();
      expect(status()).toBe('Connected to Fistful as Sam Maple');
    });

    it('says it is still connected when Fistful did not confirm', async () => {
      fistful.disconnectFistful.mockRejectedValue(new Error('offline'));
      byId('fistful-disconnect-button').click();
      await settle();
      dialogButton('Disconnect').click();
      await settle();
      expect(status()).toBe('Connected to Fistful as Sam Maple');
      expect(toast.show).toHaveBeenCalledWith(expect.stringContaining('still connected'), 'error');
    });
  });

  it('asks for an update when Fistful has retired this version', async () => {
    fistful.getFistfulConnection.mockRejectedValue(new fistful.FistfulUpdateNeededError());
    renderFistfulTab(container);
    await settle();
    expect(status()).toBe('Update Monarch Uploader to use Fistful');
    expect(container.querySelector('button')).toBeNull();
  });

  it('offers another try when Fistful cannot be reached', async () => {
    fistful.getFistfulConnection.mockRejectedValueOnce(new Error('offline'));
    renderFistfulTab(container);
    await settle();
    expect(status()).toBe('Fistful could not be reached');
    byId('fistful-retry-button').click();
    await settle();
    expect(status()).toBe('This browser is not connected');
  });

  describe('connecting', () => {
    let finish;
    let signal;
    let popup;

    beforeEach(async () => {
      popup = { close: vi.fn(), closed: false };
      vi.spyOn(window, 'open').mockImplementation(() => popup);
      fistful.waitForFistfulConnection.mockImplementation((given) => new Promise((resolve) => {
        signal = given;
        finish = resolve;
        given.addEventListener('abort', () => resolve(null));
      }));
      renderFistfulTab(container);
      await settle();
      byId('fistful-connect-button').click();
    });

    it('opens the connect page in its own window, then closes it and names the person', async () => {
      expect(window.open).toHaveBeenCalledWith('https://fistful.app/connect', 'fistfulConnect', expect.any(String));
      expect(status()).toContain('Waiting for you');
      finish(CONNECTION);
      await settle();
      expect(popup.close).toHaveBeenCalled();
      expect(status()).toBe('Connected to Fistful as Sam Maple');
    });

    it('does not mind a window that can no longer be reached', async () => {
      popup.close.mockImplementation(() => { throw new Error('cut off'); });
      popup.closed = true;
      finish(CONNECTION);
      await settle();
      expect(status()).toBe('Connected to Fistful as Sam Maple');
    });

    it('stops waiting on Cancel', async () => {
      byId('fistful-cancel-button').click();
      await settle();
      expect(signal.aborted).toBe(true);
      expect(status()).toBe('This browser is not connected');
    });

    it('stops waiting when the settings are closed', async () => {
      container.remove();
      await new Promise((resolve) => { setTimeout(resolve, 1100); });
      expect(signal.aborted).toBe(true);
    });
  });

  it('explains a blocked window', async () => {
    vi.spyOn(window, 'open').mockReturnValue(null);
    renderFistfulTab(container);
    await settle();
    byId('fistful-connect-button').click();
    expect(toast.show).toHaveBeenCalledWith(expect.stringContaining('Popup blocked'), 'error', 5000);
    expect(fistful.waitForFistfulConnection).not.toHaveBeenCalled();
    expect(status()).toBe('This browser is not connected');
  });
});

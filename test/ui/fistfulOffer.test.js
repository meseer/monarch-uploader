import { offerFistful } from '../../src/ui/components/fistfulOffer';
import { showProgressDialog } from '../../src/ui/components/progressDialog';
import * as fistful from '../../src/services/fistful';
import toast from '../../src/ui/toast';

vi.mock('../../src/services/fistful', () => ({
  isFistfulEnabled: vi.fn(),
  isFistfulOfferSnoozed: vi.fn(),
  snoozeFistfulOffer: vi.fn(),
  getFistfulConnection: vi.fn(),
  waitForFistfulConnection: vi.fn(),
  FistfulUpdateNeededError: class extends Error {},
}));
vi.mock('../../src/ui/toast', () => ({ default: { show: vi.fn() } }));

const settle = () => new Promise((resolve) => { setTimeout(resolve, 0); });
const byId = (id) => document.getElementById(id);
const status = () => byId('fistful-status').textContent;

describe('Fistful offer during a sync', () => {
  let dialog;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.restoreAllMocks();
    document.body.innerHTML = '';
    fistful.isFistfulEnabled.mockReturnValue(false);
    fistful.isFistfulOfferSnoozed.mockReturnValue(false);
    dialog = showProgressDialog([{ key: 'a', name: 'Card' }]);
  });

  const offer = () => offerFistful(dialog.addNotice);

  it('stands above the accounts, and asks Fistful nothing', async () => {
    await offer();
    expect(byId('fistful-offer').compareDocumentPosition(byId('balance-uploader-account-container-a')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(byId('fistful-offer-sign-in').textContent).toBe('Sign in with Google');
    expect(byId('fistful-offer').querySelector('a').href).toBe('https://fistful.app/privacy');
    expect(fistful.getFistfulConnection).not.toHaveBeenCalled();
  });

  it('goes away on "Not now", and stays away while that holds', async () => {
    await offer();
    byId('fistful-offer-not-now').click();
    expect(byId('fistful-offer')).toBeNull();
    expect(fistful.snoozeFistfulOffer).toHaveBeenCalledTimes(1);
    fistful.isFistfulOfferSnoozed.mockReturnValue(true);
    await offer();
    expect(byId('fistful-offer')).toBeNull();
  });

  it('is not shown to somebody who is signed in', async () => {
    fistful.isFistfulEnabled.mockReturnValue(true);
    fistful.getFistfulConnection.mockResolvedValue({ personName: 'Sam Maple' });
    await offer();
    expect(byId('fistful-offer')).toBeNull();
  });

  it('comes back when the account was deleted on fistful.app', async () => {
    fistful.isFistfulEnabled.mockReturnValue(true);
    fistful.getFistfulConnection.mockResolvedValue(null);
    await offer();
    expect(byId('fistful-offer')).not.toBeNull();
  });

  it('stays quiet when Fistful cannot be reached', async () => {
    fistful.isFistfulEnabled.mockReturnValue(true);
    fistful.getFistfulConnection.mockRejectedValue(new Error('offline'));
    await expect(offer()).resolves.toBeUndefined();
    expect(byId('fistful-offer')).toBeNull();
  });

  describe('signing in', () => {
    let finish;
    let fail;
    let popup;

    beforeEach(async () => {
      popup = { close: vi.fn() };
      vi.spyOn(window, 'open').mockImplementation(() => popup);
      fistful.waitForFistfulConnection.mockImplementation((signal) => new Promise((resolve, reject) => {
        finish = resolve;
        fail = reject;
        signal.addEventListener('abort', () => resolve(null));
      }));
      await offer();
      byId('fistful-offer-sign-in').click();
    });

    it('takes one click, then names the person', async () => {
      expect(window.open).toHaveBeenCalledWith('https://fistful.app/connect', 'fistfulConnect', expect.any(String));
      expect(status()).toContain('Your sync goes on');
      finish({ personName: 'Sam Maple' });
      await settle();
      expect(popup.close).toHaveBeenCalled();
      expect(status()).toBe('Signed in as Sam Maple');
      expect(toast.show).not.toHaveBeenCalled();
    });

    it('says so on the page when the dialog was closed first', async () => {
      dialog.close();
      finish({ personName: 'Sam Maple' });
      await settle();
      expect(toast.show).toHaveBeenCalledWith('Signed in as Sam Maple', 'info');
    });

    it('also says on the page that an update is needed', async () => {
      dialog.close();
      fail(new fistful.FistfulUpdateNeededError());
      await settle();
      expect(toast.show).toHaveBeenCalledWith(expect.stringContaining('Update Monarch Uploader'), 'error');
    });

    it('offers again after Cancel, without counting it as "Not now"', async () => {
      byId('fistful-offer-cancel').click();
      await settle();
      expect(byId('fistful-offer-sign-in')).not.toBeNull();
      expect(fistful.snoozeFistfulOffer).not.toHaveBeenCalled();
    });

    it('asks for an update when this version is too old', async () => {
      fail(new fistful.FistfulUpdateNeededError());
      await settle();
      expect(status()).toContain('Update Monarch Uploader');
    });
  });

  it('keeps the offer when the browser blocks the window', async () => {
    vi.spyOn(window, 'open').mockReturnValue(null);
    await offer();
    byId('fistful-offer-sign-in').click();
    await settle();
    expect(toast.show).toHaveBeenCalledWith(expect.stringContaining('Popup blocked'), 'error', 5000);
    expect(byId('fistful-offer-sign-in')).not.toBeNull();
  });
});

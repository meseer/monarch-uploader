import { offerFistfulBeforeFirstSync, showFistfulDuringSync } from '../../src/ui/components/fistfulOffer';
import { showProgressDialog } from '../../src/ui/components/progressDialog';
import * as fistful from '../../src/services/fistful';
import toast from '../../src/ui/toast';

vi.mock('../../src/services/fistful', () => ({
  isFistfulEnabled: vi.fn(),
  isFirstFistfulOfferDone: vi.fn(),
  finishFirstFistfulOffer: vi.fn(),
  getFistfulConnection: vi.fn(),
  waitForFistfulConnection: vi.fn(),
  countDevice: vi.fn(),
  disconnectFistful: vi.fn(),
  FistfulUpdateNeededError: class extends Error {},
}));
vi.mock('../../src/ui/toast', () => ({ default: { show: vi.fn() } }));

const settle = () =>
  new Promise((resolve) => {
    setTimeout(resolve, 0);
  });
const byId = (id) => document.getElementById(id);
const status = () => byId('fistful-status').textContent;
const isMenuOpen = () =>
  !byId('fistful-account-menu').hidden && byId('fistful-account-button').getAttribute('aria-expanded') === 'true';

describe('Fistful offer during a sync', () => {
  let dialog;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.restoreAllMocks();
    document.body.innerHTML = '';
    fistful.isFistfulEnabled.mockReturnValue(false);
    dialog = showProgressDialog([{ key: 'a', name: 'Card' }]);
  });

  it('counts the device, but not before the user could read about it', async () => {
    fistful.isFirstFistfulOfferDone.mockReturnValue(false);
    await offer();
    expect(fistful.countDevice).not.toHaveBeenCalled();
    fistful.isFirstFistfulOfferDone.mockReturnValue(true);
    await offer();
    expect(fistful.countDevice.mock.calls).toEqual([[false]]);
  });

  it('counts nothing when it is not known whether somebody is signed in', async () => {
    fistful.isFistfulEnabled.mockReturnValue(true);
    fistful.getFistfulConnection.mockRejectedValue(new Error('offline'));
    await offer();
    expect(fistful.countDevice).not.toHaveBeenCalled();
  });

  const offer = (askedJustNow = false) => showFistfulDuringSync(dialog.addCorner, askedJustNow);

  it('is one small button beside the title, and asks Fistful nothing', async () => {
    await offer();
    expect(byId('fistful-offer').previousElementSibling.tagName).toBe('H2');
    expect(byId('fistful-offer').textContent.trim()).toBe('Sign in');
    expect(byId('fistful-offer-sign-in').getAttribute('aria-label')).toBe('Sign in with Google');
    expect(fistful.getFistfulConnection).not.toHaveBeenCalled();
  });

  it('comes back at every sync until somebody signs in', async () => {
    await offer();
    byId('fistful-offer').remove();
    await offer();
    expect(byId('fistful-offer-sign-in')).not.toBeNull();
    expect(byId('fistful-offer').querySelectorAll('button')).toHaveLength(1);
  });

  it('does not ask again in the sync that has just waited for an answer', async () => {
    await offer(true);
    expect(byId('fistful-offer')).toBeNull();
  });

  describe('for somebody who is signed in', () => {
    const PICTURE = 'https://lh3.googleusercontent.com/a/x=s96-c';
    const show = async (person) => {
      fistful.isFistfulEnabled.mockReturnValue(true);
      fistful.getFistfulConnection.mockResolvedValue(person);
      await offer(true);
    };

    beforeEach(() => {
      global.GM_addElement = vi.fn((parent, tag, attributes) => {
        const element = document.createElement(tag);
        Object.entries(attributes).forEach(([name, value]) => element.setAttribute(name, value));
        parent.appendChild(element);
        return element;
      });
    });

    it('shows only the picture, which says who it is', async () => {
      await show({ personName: 'Sam Maple', pictureUrl: PICTURE });
      expect(byId('fistful-account-button').getAttribute('aria-label')).toBe('Signed in to Fistful as Sam Maple');
      expect(isMenuOpen()).toBe(false);
      expect(fistful.countDevice).toHaveBeenCalledWith(true);
      const picture = byId('fistful-avatar').querySelector('img');
      expect(picture.getAttribute('src')).toBe(PICTURE);
      expect(picture.getAttribute('referrerpolicy')).toBe('no-referrer');
      expect(byId('fistful-offer-sign-in')).toBeNull();
    });

    it('shows the initial when the picture does not load, or there is none', async () => {
      await show({ personName: 'Sam Maple', pictureUrl: PICTURE });
      byId('fistful-avatar').querySelector('img').dispatchEvent(new Event('error'));
      expect(byId('fistful-avatar').querySelector('img')).toBeNull();
      expect(byId('fistful-avatar').textContent).toBe('S');
      byId('fistful-offer').remove();
      await show({ personName: 'éric' });
      expect(GM_addElement).toHaveBeenCalledTimes(1);
      expect(byId('fistful-avatar').textContent).toBe('É');
    });

    it('does without the picture when the page refuses it', async () => {
      global.GM_addElement = vi.fn(() => {
        throw new Error('refused');
      });
      await show({ personName: 'Sam Maple', pictureUrl: PICTURE });
      expect(byId('fistful-avatar').textContent).toBe('S');
    });

    describe('the menu', () => {
      beforeEach(async () => {
        await show({ personName: 'Sam Maple' });
        byId('fistful-account-button').click();
      });

      it('opens with the name, what is kept, and the way out', () => {
        expect(isMenuOpen()).toBe(true);
        expect(status()).toBe('Signed in as Sam Maple');
        expect(byId('fistful-account-privacy-link').href).toBe('https://fistful.app/privacy');
      });

      it('closes on a second press, a press elsewhere and Escape', () => {
        byId('fistful-account-button').click();
        expect(isMenuOpen()).toBe(false);
        byId('fistful-account-button').click();
        byId('fistful-status').click();
        expect(isMenuOpen()).toBe(true);
        document.body.click();
        expect(isMenuOpen()).toBe(false);
        byId('fistful-account-button').click();
        byId('fistful-sign-out-button').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        expect(isMenuOpen()).toBe(false);
        expect(document.activeElement).toBe(byId('fistful-account-button'));
      });

      it('signs out, and offers to sign in again', async () => {
        byId('fistful-sign-out-button').click();
        await settle();
        expect(fistful.disconnectFistful).toHaveBeenCalledTimes(1);
        expect(byId('fistful-account')).toBeNull();
        expect(byId('fistful-offer-sign-in')).not.toBeNull();
      });

      it('stays when signing out did not work', async () => {
        fistful.disconnectFistful.mockRejectedValueOnce(new Error('offline'));
        byId('fistful-sign-out-button').click();
        await settle();
        expect(byId('fistful-sign-out-button').disabled).toBe(false);
        expect(toast.show).toHaveBeenCalledWith(expect.stringContaining('still signed in'), 'error');
      });
    });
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
      fistful.waitForFistfulConnection.mockImplementation(
        (signal) =>
          new Promise((resolve, reject) => {
            finish = resolve;
            fail = reject;
            signal.addEventListener('abort', () => resolve(null));
          }),
      );
      await offer();
      byId('fistful-offer-sign-in').click();
    });

    it('takes one click, then shows the person', async () => {
      expect(window.open).toHaveBeenCalledWith('https://fistful.app/connect', 'fistfulConnect', expect.any(String));
      finish({ personName: 'Sam Maple' });
      await settle();
      expect(popup.close).toHaveBeenCalled();
      expect(byId('fistful-account-button')).not.toBeNull();
      expect(toast.show).toHaveBeenCalledWith('Signed in as Sam Maple', 'info');
    });

    it('offers again after Cancel', async () => {
      byId('fistful-offer-cancel').click();
      await settle();
      expect(byId('fistful-offer-sign-in')).not.toBeNull();
    });

    it('asks for an update when this version is too old', async () => {
      fail(new fistful.FistfulUpdateNeededError());
      await settle();
      expect(toast.show).toHaveBeenCalledWith(expect.stringContaining('Update Monarch Uploader'), 'error');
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

describe('Fistful offer before the first sync', () => {
  let answered;
  let finish;
  let fail;
  let signals;
  let popup;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.restoreAllMocks();
    document.body.innerHTML = '';
    answered = vi.fn();
    signals = [];
    popup = { close: vi.fn() };
    vi.spyOn(window, 'open').mockImplementation(() => popup);
    fistful.isFistfulEnabled.mockReturnValue(false);
    fistful.isFirstFistfulOfferDone.mockReturnValue(false);
    fistful.waitForFistfulConnection.mockImplementation(
      (signal) =>
        new Promise((resolve, reject) => {
          signals.push(signal);
          finish = resolve;
          fail = reject;
          signal.addEventListener('abort', () => resolve(null));
        }),
    );
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  const ask = async () => {
    offerFistfulBeforeFirstSync().then(answered);
    await settle();
  };
  const press = async (id) => {
    byId(id).click();
    await settle();
  };

  it('holds the sync until the user skips', async () => {
    await ask();
    expect(byId('fistful-first-offer-overlay')).not.toBeNull();
    expect(byId('fistful-first-offer-overlay').querySelector('a').href).toBe('https://fistful.app/privacy');
    expect(byId('fistful-first-offer-overlay').textContent).toContain(
      'Once a day, this device sends Fistful a random number',
    );
    expect(answered).not.toHaveBeenCalled();
    expect(fistful.finishFirstFistfulOffer).not.toHaveBeenCalled();
    await press('fistful-first-offer-skip');
    expect(answered).toHaveBeenCalledWith(true);
    expect(byId('fistful-first-offer-overlay')).toBeNull();
    expect(fistful.finishFirstFistfulOffer).toHaveBeenCalledTimes(1);
  });

  it('takes Escape for Skip', async () => {
    await ask();
    byId('fistful-first-offer-overlay').firstChild.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
    );
    await settle();
    expect(answered).toHaveBeenCalledWith(true);
  });

  it('lets the sync go on once the user has signed in', async () => {
    await ask();
    await press('fistful-first-offer-sign-in');
    expect(answered).not.toHaveBeenCalled();
    finish({ personName: 'Sam Maple' });
    await settle();
    expect(popup.close).toHaveBeenCalled();
    expect(fistful.countDevice).toHaveBeenCalledWith(true);
    expect(answered).toHaveBeenCalledWith(true);
    expect(fistful.finishFirstFistfulOffer).toHaveBeenCalledTimes(1);
  });

  it('can always be skipped while Google is open', async () => {
    await ask();
    await press('fistful-first-offer-sign-in');
    await press('fistful-first-offer-skip');
    expect(signals[0].aborted).toBe(true);
    expect(answered).toHaveBeenCalledWith(true);
  });

  it('opens the window again when it was closed, and waits only for that one', async () => {
    await ask();
    await press('fistful-first-offer-sign-in');
    await press('fistful-first-offer-again');
    expect(window.open).toHaveBeenCalledTimes(2);
    expect(signals.map((signal) => signal.aborted)).toEqual([true, false]);
    expect(byId('fistful-first-offer-again')).not.toBeNull();
    expect(answered).not.toHaveBeenCalled();
    finish({ personName: 'Sam Maple' });
    await settle();
    expect(answered).toHaveBeenCalledWith(true);
  });

  it('goes back to the choice when nobody signed in, or the window is blocked', async () => {
    await ask();
    await press('fistful-first-offer-sign-in');
    finish(null);
    await settle();
    expect(byId('fistful-first-offer-sign-in')).not.toBeNull();
    window.open.mockReturnValue(null);
    await press('fistful-first-offer-sign-in');
    expect(toast.show).toHaveBeenCalledWith(expect.stringContaining('Popup blocked'), 'error', 5000);
    expect(byId('fistful-first-offer-skip')).not.toBeNull();
  });

  it('can be continued when this version is too old', async () => {
    await ask();
    await press('fistful-first-offer-sign-in');
    fail(new fistful.FistfulUpdateNeededError());
    await settle();
    expect(status()).toContain('Update Monarch Uploader');
    await press('fistful-first-offer-skip');
    expect(answered).toHaveBeenCalledWith(true);
  });

  it('is asked once', async () => {
    fistful.isFirstFistfulOfferDone.mockReturnValue(true);
    await ask();
    expect(answered).toHaveBeenCalledWith(false);
  });

  it('is not for somebody who is signed in, but for somebody whose account is gone', async () => {
    fistful.isFistfulEnabled.mockReturnValue(true);
    fistful.getFistfulConnection.mockResolvedValue({ personName: 'Sam Maple' });
    await ask();
    expect(answered).toHaveBeenCalledWith(false);
    expect(fistful.finishFirstFistfulOffer).not.toHaveBeenCalled();
    fistful.getFistfulConnection.mockResolvedValue(null);
    await ask();
    expect(byId('fistful-first-offer-overlay')).not.toBeNull();
  });

  it('does not hold the sync for more than 3 seconds when Fistful does not answer', async () => {
    vi.useFakeTimers();
    fistful.isFistfulEnabled.mockReturnValue(true);
    fistful.getFistfulConnection.mockReturnValue(new Promise(() => {}));
    offerFistfulBeforeFirstSync().then(answered);
    await vi.advanceTimersByTimeAsync(2999);
    expect(answered).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(answered).toHaveBeenCalledWith(false);
  });
});

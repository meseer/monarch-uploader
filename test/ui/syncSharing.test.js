import { createSyncSharingSetting } from '../../src/ui/components/syncSharing';
import { isSyncSharingOn } from '../../src/services/syncReport';

describe('sync sharing', () => {
  it('has a switch in the settings, which is on until the user turns it off', () => {
    const store = {};
    global.GM_getValue = vi.fn((key, fallback) => (key in store ? store[key] : fallback));
    global.GM_setValue = vi.fn((key, value) => {
      store[key] = value;
    });
    document.body.replaceChildren(createSyncSharingSetting());
    const toggle = document.getElementById('sync-sharing-toggle');
    expect(toggle.querySelector('input').checked).toBe(true);
    toggle.click();
    expect(isSyncSharingOn()).toBe(false);
  });

  it('can be switched from the keyboard, and shows where the focus is', () => {
    const store = {};
    global.GM_getValue = vi.fn((key, fallback) => (key in store ? store[key] : fallback));
    global.GM_setValue = vi.fn((key, value) => {
      store[key] = value;
    });
    document.body.replaceChildren(createSyncSharingSetting());
    const input = document.querySelector('#sync-sharing-toggle input');
    const track = input.previousElementSibling;
    vi.spyOn(input, 'matches').mockReturnValue(true);
    input.focus();
    expect(document.activeElement).toBe(input);
    expect(track.style.outline).not.toBe('');
    // What the browser does with Space
    input.click();
    expect(input.checked).toBe(false);
    expect(isSyncSharingOn()).toBe(false);
    input.blur();
    expect(track.style.outline).toBe('');
  });
});

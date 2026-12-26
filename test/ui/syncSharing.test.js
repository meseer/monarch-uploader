import { createSyncSharingSetting, showSyncSharingNote } from '../../src/ui/components/syncSharing';
import { isSyncSharingKnown, isSyncSharingOn, setSyncSharing } from '../../src/services/syncReport';

const byId = (id) => document.getElementById(id);

describe('sync sharing', () => {
  const place = vi.fn((note) => document.body.appendChild(note));
  beforeEach(() => {
    vi.clearAllMocks();
    document.body.innerHTML = '';
    const store = {};
    global.GM_getValue = vi.fn((key, fallback) => (key in store ? store[key] : fallback));
    global.GM_setValue = vi.fn((key, value) => {
      store[key] = value;
    });
  });

  it('says once during a sync what is shared from the next one on', () => {
    showSyncSharingNote(place);
    expect(byId('sync-sharing-note').textContent).toContain('from your next sync on');
    expect(byId('sync-sharing-note').textContent).toContain('Never names or amounts');
    expect(byId('sync-sharing-note').textContent).toContain('once a day now, signed in or not');
    expect(isSyncSharingKnown()).toBe(true);
    showSyncSharingNote(place);
    expect(place).toHaveBeenCalledTimes(1);
  });

  it('can be turned off right there', () => {
    showSyncSharingNote(place);
    byId('sync-sharing-note-off').click();
    expect(isSyncSharingOn()).toBe(false);
    expect(byId('sync-sharing-note').textContent).toContain('Turned off');
  });

  it('says nothing when it is off already, and does not throw', () => {
    setSyncSharing(false);
    showSyncSharingNote(place);
    expect(place).not.toHaveBeenCalled();
    setSyncSharing(true);
    place.mockImplementationOnce(() => {
      throw new Error('no dialog');
    });
    expect(() => showSyncSharingNote(place)).not.toThrow();
    expect(isSyncSharingKnown()).toBe(false);
  });

  it('has a switch in the settings, and only using it counts as having read about it', () => {
    document.body.appendChild(createSyncSharingSetting());
    const toggle = byId('sync-sharing-toggle');
    expect(toggle.checked).toBe(true);
    expect(isSyncSharingKnown()).toBe(false);
    toggle.checked = false;
    toggle.dispatchEvent(new Event('change'));
    expect(isSyncSharingOn()).toBe(false);
    expect(isSyncSharingKnown()).toBe(true);
  });
});

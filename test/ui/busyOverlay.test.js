import { showBusyOverlay, withBusyOverlay } from '../../src/ui/components/busyOverlay';

describe('Busy overlay', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
  });

  afterEach(() => {
    document.getElementById('busy-overlay')?.remove();
  });

  it('shows a status message with a spinner', () => {
    showBusyOverlay('Saving the account...');
    const overlay = document.getElementById('busy-overlay');
    expect(overlay).not.toBeNull();
    expect(overlay.getAttribute('role')).toBe('status');
    expect(document.getElementById('busy-overlay-message').textContent).toBe('Saving the account...');
    expect(document.getElementById('busy-overlay-spinner')).not.toBeNull();
  });

  it('updates the message', () => {
    const busy = showBusyOverlay('One');
    busy.update('Two');
    expect(document.getElementById('busy-overlay-message').textContent).toBe('Two');
  });

  it('removes itself on close, and closing twice is harmless', () => {
    const busy = showBusyOverlay('Working');
    busy.close();
    expect(document.getElementById('busy-overlay')).toBeNull();
    expect(() => busy.close()).not.toThrow();
  });

  it('shows only one overlay at a time and reuses it', () => {
    showBusyOverlay('First');
    showBusyOverlay('Second');
    expect(document.querySelectorAll('#busy-overlay')).toHaveLength(1);
    expect(document.getElementById('busy-overlay-message').textContent).toBe('Second');
  });

  it('does not let a stale handle close a newer overlay', () => {
    const stale = showBusyOverlay('Old');
    stale.close();
    const fresh = showBusyOverlay('New');
    stale.close();
    expect(document.getElementById('busy-overlay')).not.toBeNull();
    fresh.close();
    expect(document.getElementById('busy-overlay')).toBeNull();
  });

  it('stays while work runs, and goes when it succeeds or fails', async () => {
    const shown = () => document.getElementById('busy-overlay-message')?.textContent;
    await expect(withBusyOverlay('Loading...', async () => shown())).resolves.toBe('Loading...');
    expect(shown()).toBeUndefined();
    await expect(
      withBusyOverlay('Loading...', async () => {
        throw new Error('offline');
      }),
    ).rejects.toThrow('offline');
    expect(shown()).toBeUndefined();
  });
});

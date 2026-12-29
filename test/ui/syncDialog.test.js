import { showBusyOverlay, withBusyOverlay } from '../../src/ui/components/busyOverlay';
import { showDatePickerWithOptionsPromise } from '../../src/ui/components/datePicker';
import { openMigrationModal } from '../../src/ui/components/migrationParts';
import { showOfferDialog } from '../../src/ui/components/offerDialog';
import { showProgressDialog } from '../../src/ui/components/progressDialog';
import { attachDialog, openSyncDialog, showSyncStatus, takeSyncDialog } from '../../src/ui/components/syncDialog';

const byId = (id) => document.getElementById(id);
const settle = () =>
  new Promise((resolve) => {
    setTimeout(resolve, 0);
  });
const coveringPage = () => [...document.body.children].filter((element) => element.style.position === 'fixed');

function createDialog(id) {
  const overlay = document.createElement('div');
  overlay.id = id;
  overlay.style.cssText = 'position: fixed; background: black;';
  overlay.appendChild(document.createElement('div')).style.maxWidth = '400px';
  return overlay;
}

describe('Sync dialog', () => {
  afterEach(() => {
    takeSyncDialog();
    document.body.innerHTML = '';
  });

  it('says what is being prepared, in place of the busy overlay', async () => {
    openSyncDialog('Syncing Maple Bank', 2);
    expect(byId('sync-dialog-title').textContent).toBe('Syncing Maple Bank');
    expect(byId('sync-dialog-status').textContent).toBe('Getting ready');

    await withBusyOverlay('Loading accounts', async () => {
      expect(byId('sync-dialog-status').textContent).toBe('Loading accounts');
    });
    const busy = showBusyOverlay('Checking');
    busy.update('Still checking');
    busy.close();
    // Until there is something else to say, so that nothing flickers
    expect(byId('sync-dialog-status').textContent).toBe('Still checking');
    expect(byId('busy-overlay')).toBeNull();
    expect(coveringPage()).toHaveLength(1);
  });

  it('becomes the progress dialog, with the same place and size', () => {
    const dialog = openSyncDialog('Syncing Maple Bank', 2);
    const modal = byId('sync-dialog');
    const { minHeight, maxWidth } = modal.style;

    showProgressDialog([{ key: 'a', nickname: 'Chequing' }], 'Syncing Maple Bank');
    expect(coveringPage()).toHaveLength(1);
    expect(byId('balance-uploader-account-row-a').closest('[role="dialog"]')).toBe(modal);
    expect(modal.style.maxWidth).toBe(maxWidth);
    expect(modal.style.minHeight).toBe(minHeight);
    expect(byId('sync-dialog-status')).toBeNull();
    expect(document.querySelectorAll('h2')).toHaveLength(1);

    // The preparation is over, so its end does not take the progress away
    dialog.close();
    expect(coveringPage()).toHaveLength(1);
    expect(showSyncStatus('Late')).toBe(false);
  });

  it('goes when the sync stops before it began', () => {
    const dialog = openSyncDialog('Syncing Maple Bank', 0);
    dialog.close();
    dialog.close();
    expect(coveringPage()).toHaveLength(0);
  });

  it('is there once, also when the one before was left open', () => {
    const left = openSyncDialog('First', 1);
    openSyncDialog('Second', 1);
    left.close();
    expect(coveringPage()).toHaveLength(1);
    expect(byId('sync-dialog-title').textContent).toBe('Second');
  });

  it('gives its place to one question after the other, and takes it back', async () => {
    openSyncDialog('Syncing Maple Bank', 1);
    const modal = byId('sync-dialog');
    const [first, second] = [createDialog('first'), createDialog('second')];

    attachDialog(first);
    expect(modal.style.visibility).toBe('hidden');
    expect(first.style.backgroundColor).toBe('transparent');
    expect(first.firstElementChild.style.maxWidth).toBe(modal.style.maxWidth);

    attachDialog(second);
    expect([first.style.visibility, second.style.visibility]).toEqual(['hidden', 'visible']);

    second.remove();
    await settle();
    expect([modal.style.visibility, first.style.visibility]).toEqual(['hidden', 'visible']);

    first.remove();
    await settle();
    expect(modal.style.visibility).toBe('visible');
    expect(document.activeElement).toBe(modal);
  });

  it('leaves a dialog as it is when no sync is being prepared', () => {
    const overlay = createDialog('alone');
    attachDialog(overlay);
    expect(overlay.isConnected).toBe(true);
    expect(overlay.style.backgroundColor).toBe('black');
    expect(overlay.firstElementChild.style.maxWidth).toBe('400px');
  });

  it('holds an offer, the migration and a start date', async () => {
    openSyncDialog('Syncing Maple Bank', 1);
    const modal = byId('sync-dialog');
    const isInPlace = (overlay) =>
      modal.style.visibility === 'hidden' &&
      overlay.style.backgroundColor === 'transparent' &&
      overlay.firstElementChild.style.maxWidth === modal.style.maxWidth;

    const offer = showOfferDialog({ id: 'offer', title: 'Offer', text: 'Text' }, ({ show, createSkip }) =>
      show(createSkip()),
    );
    expect(isInPlace(byId('offer-overlay'))).toBe(true);
    byId('offer-skip').click();
    await offer;

    const migration = openMigrationModal();
    migration.show({ onEscape: () => {}, isWide: true });
    expect(isInPlace(byId('migration-overlay'))).toBe(true);
    migration.close();
    await settle();
    expect(modal.style.visibility).toBe('visible');

    const date = showDatePickerWithOptionsPromise('2026-01-01', 'From when?');
    expect(isInPlace(byId('date-picker-overlay'))).toBe(true);
    byId('date-picker-overlay').click();
    expect(await date).toBeNull();
    await settle();
    expect(modal.style.visibility).toBe('visible');
  });
});

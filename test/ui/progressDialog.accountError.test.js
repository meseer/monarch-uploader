/**
 * Progress Dialog - an error raised outside any step reaches the account row.
 *
 * A sync can fail before its first step starts (for example when another sync
 * of the account holds the lock). With steps initialised, the row used to keep
 * its "Pending" summary next to a red mark, hiding the message.
 */

import { showProgressDialog } from '../../src/ui/components/progressDialog';

vi.mock('../../src/core/utils', () => ({
  debugLog: vi.fn(),
}));

describe('Progress Dialog account-level errors', () => {
  let dialog;
  const row = () => document.getElementById('balance-uploader-account-status-acc1');

  beforeEach(() => {
    Element.prototype.scrollTo = vi.fn();
    document.body.innerHTML = '';
    dialog = showProgressDialog([{ key: 'acc1', nickname: 'Joint' }]);
    dialog.initSteps('acc1', [
      { key: 'transactions', name: 'Transactions' },
      { key: 'balance', name: 'Balance' },
    ]);
  });

  afterEach(() => {
    document.body.innerHTML = '';
  });

  it('shows the message when no step reported the error', () => {
    dialog.updateProgress('acc1', 'error', 'Failed: Another sync of this account is already running');
    expect(row().textContent).toContain('Failed: Another sync of this account is already running');
    expect(row().textContent).not.toContain('Pending');
  });

  it('keeps the step summary when a step already shows the error', () => {
    dialog.updateStepStatus('acc1', 'transactions', 'error', 'Upload failed');
    dialog.updateProgress('acc1', 'error', 'Failed: Upload failed');
    expect(row().textContent).toContain('1 error');
    expect(row().textContent).not.toContain('Failed: Upload failed');
  });

  it('leaves the summary alone on success', () => {
    dialog.updateProgress('acc1', 'success', 'Done');
    expect(row().textContent).not.toContain('Done');
  });
});

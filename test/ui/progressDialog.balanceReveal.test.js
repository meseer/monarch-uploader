/**
 * Tests for when the progress dialog shows an account's balance change: once
 * the account's sync is over, not as soon as the balance step reports it.
 */

import { showProgressDialog } from '../../src/ui/components/progressDialog';

vi.mock('../../src/core/utils', () => ({
  debugLog: vi.fn(),
}));

const CHANGE = {
  oldBalance: 1000,
  newBalance: 1100,
  lastUploadDate: '2024-01-15',
  changePercent: 10,
  accountType: 'investment',
};

const banner = () => document.getElementById('balance-uploader-balance-change-acc1');

function openDialog() {
  document.body.innerHTML = '';
  Element.prototype.scrollTo = Element.prototype.scrollTo || vi.fn();
  const dialog = showProgressDialog([{ key: 'acc1', nickname: 'Account 1' }]);
  dialog.initSteps('acc1', [
    { key: 'balance', name: 'Balance upload' },
    { key: 'transactions', name: 'Transaction sync' },
  ]);
  return dialog;
}

describe('progress dialog balance change reveal', () => {
  it('waits for the remaining steps before showing the change', () => {
    const dialog = openDialog();
    dialog.updateStepStatus('acc1', 'balance', 'success', '$1,100.00');
    dialog.updateBalanceChange('acc1', CHANGE);

    expect(banner().style.display).toBe('none');

    dialog.updateStepStatus('acc1', 'transactions', 'success', '2 uploaded');

    expect(banner().style.display).toBe('block');
    expect(banner().textContent).toContain('$1,100.00');
  });

  it('shows the latest report, such as one with the transaction count', () => {
    const dialog = openDialog();
    dialog.updateStepStatus('acc1', 'balance', 'success', '$1,100.00');
    dialog.updateBalanceChange('acc1', CHANGE);
    dialog.updateBalanceChange('acc1', { ...CHANGE, transactionCount: 2 });
    dialog.updateStepStatus('acc1', 'transactions', 'success', '2 uploaded');

    const status = document.getElementById('balance-uploader-account-status-acc1');
    expect(status.textContent).toBe('2 new • +$100.00 / +10.00%');
  });

  it('shows the change right away when the account has already finished', () => {
    const dialog = openDialog();
    dialog.updateStepStatus('acc1', 'balance', 'success', '$1,100.00');
    dialog.updateStepStatus('acc1', 'transactions', 'success', '2 uploaded');
    dialog.updateBalanceChange('acc1', CHANGE);

    expect(banner().style.display).toBe('block');
  });

  it('shows the change when the sync fails outside a step', () => {
    const dialog = openDialog();
    dialog.updateStepStatus('acc1', 'balance', 'success', '$1,100.00');
    dialog.updateBalanceChange('acc1', CHANGE);

    dialog.updateProgress('acc1', 'error', 'Failed: Upload to Monarch failed');

    expect(banner().style.display).toBe('block');
  });

  it('shows the change once the whole sync is summarized', () => {
    const dialog = openDialog();
    dialog.updateStepStatus('acc1', 'balance', 'success', '$1,100.00');
    dialog.updateBalanceChange('acc1', CHANGE);

    dialog.showSummary({ success: 0, failed: 1, total: 1 });

    expect(banner().style.display).toBe('block');
  });

  it('colours a fall in a debt shown as positive as good news', () => {
    const dialog = openDialog();
    dialog.updateStepStatus('acc1', 'balance', 'success', '$900.00');
    dialog.updateStepStatus('acc1', 'transactions', 'success', 'None');
    dialog.updateBalanceChange('acc1', {
      oldBalance: 1000,
      newBalance: 900,
      lastUploadDate: '2024-01-15',
      debtAsPositive: true,
    });

    expect(banner().style.color).toContain('--mu-status-success-text');
  });

  it('works out the percentage when the report has none', () => {
    const dialog = openDialog();
    dialog.updateStepStatus('acc1', 'balance', 'success', '$1,100.00');
    dialog.updateStepStatus('acc1', 'transactions', 'success', 'None');
    dialog.updateBalanceChange('acc1', { oldBalance: 1000, newBalance: 1100, lastUploadDate: '2024-01-15' });

    expect(banner().textContent).toContain('+10.00%');
  });

  it('shows nothing for a report without a balance', () => {
    const dialog = openDialog();
    dialog.updateStepStatus('acc1', 'balance', 'skipped', 'Not available');
    dialog.updateStepStatus('acc1', 'transactions', 'success', 'None');
    dialog.updateBalanceChange('acc1', { accountType: 'cash' });

    expect(banner().style.display).toBe('none');
  });
});

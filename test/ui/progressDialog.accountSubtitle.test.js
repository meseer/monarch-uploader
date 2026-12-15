/**
 * Progress Dialog - account subtitle (type label) and skipped rows
 *
 * Uses the real jsdom document, like progressDialog.statusIcons.test.js, so the
 * rendered text can be read back.
 */

import { showProgressDialog } from '../../src/ui/components/progressDialog';

vi.mock('../../src/core/utils', () => ({
  debugLog: vi.fn(),
}));

describe('Progress Dialog account subtitle', () => {
  const subtitle = (key) => document.getElementById(`balance-uploader-account-subtitle-${key}`);
  const status = (key) => document.getElementById(`balance-uploader-account-status-${key}`);

  beforeEach(() => {
    document.body.innerHTML = '';
  });

  afterEach(() => {
    document.body.innerHTML = '';
  });

  it('shows the type label before the account key', () => {
    showProgressDialog([{ key: 'acc1', nickname: 'Savings', typeLabel: 'HISA Non-Registered USD' }]);

    expect(subtitle('acc1').textContent).toBe('HISA Non-Registered USD · acc1');
  });

  it('shows only the account key without a type label', () => {
    showProgressDialog([{ key: 'acc2', nickname: 'Chequing' }]);

    expect(subtitle('acc2').textContent).toBe('acc2');
  });

  it('shows a skipped account with its reason', () => {
    const dialog = showProgressDialog([{ key: 'acc3', nickname: 'Mystery', typeLabel: 'SOMETHING_NEW' }]);

    dialog.updateProgress('acc3', 'skipped', 'Unsupported account type: SOMETHING_NEW');

    expect(status('acc3').textContent).toBe('Unsupported account type: SOMETHING_NEW');
  });
});

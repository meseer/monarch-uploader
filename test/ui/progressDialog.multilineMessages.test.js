/**
 * Progress Dialog - multi-line step messages
 *
 * The transactions step lists skipped invalid transactions one per line, so
 * step messages keep their line breaks and switch to left alignment when they
 * span several lines. Uses the real jsdom document so styles are observable.
 */

import { showProgressDialog } from '../../src/ui/components/progressDialog';

vi.mock('../../src/core/utils', () => ({
  debugLog: vi.fn(),
}));

describe('Progress Dialog multi-line step messages', () => {
  let dialog;
  const stepMessage = () => document.getElementById('balance-uploader-step-message-acc1-transactions');

  beforeEach(() => {
    Element.prototype.scrollTo = vi.fn();
    document.body.innerHTML = '';
    dialog = showProgressDialog([{ key: 'acc1', nickname: 'Card' }]);
    dialog.initSteps('acc1', [{ key: 'transactions', name: 'Transactions' }]);
  });

  afterEach(() => {
    document.body.innerHTML = '';
  });

  it('preserves line breaks in step messages', () => {
    expect(stepMessage().style.whiteSpace).toBe('pre-line');
  });

  it('left-aligns multi-line messages and right-aligns single-line ones', () => {
    dialog.updateStepStatus('acc1', 'transactions', 'error', 'No new\n1 transaction skipped, will retry next sync:');
    expect(stepMessage().textContent).toBe('No new\n1 transaction skipped, will retry next sync:');
    expect(stepMessage().style.textAlign).toBe('left');

    dialog.updateStepStatus('acc1', 'transactions', 'success', '2 settled uploaded');
    expect(stepMessage().style.textAlign).toBe('right');
  });
});

/**
 * @vitest-environment jsdom
 */
import { createUploadButton } from '../../../src/ui/generic/components/uploadButton';

const GROUPS = [
  { id: 'cash', label: 'Cash', description: 'Chequing', includes: () => true },
  { id: 'investing', label: 'Investing', description: 'Brokerage', includes: () => true },
];

const byId = (id) => document.getElementById(id);
const toggle = () => byId('generic-account-group-toggle');
const menu = () => byId('generic-account-group-menu');

function render(options = {}) {
  const onGroupClick = vi.fn();
  document.body.innerHTML = '<div id="monarch-uploader-test" style="font-family: TestFont"></div>';
  byId('monarch-uploader-test').appendChild(
    createUploadButton({
      isAuthenticated: true,
      institutionName: 'Test',
      onUploadClick: vi.fn(),
      accountGroups: GROUPS,
      onGroupClick,
      ...options,
    }),
  );
  return onGroupClick;
}

describe('account group menu', () => {
  test('is only there for an integration with groups', () => {
    render({ accountGroups: undefined });
    expect(toggle()).toBeNull();
    expect(byId('generic-upload-split-button')).toBeNull();

    render();
    expect(byId('generic-upload-split-button').contains(toggle())).toBe(true);
    expect(menu()).toBeNull();
  });

  test('opens outside the card, in its font, and lists the groups in order', () => {
    render();
    toggle().click();

    expect(menu().parentElement).toBe(document.body);
    expect(menu().style.position).toBe('fixed');
    expect(menu().style.fontFamily).toBe('TestFont');
    expect(toggle().getAttribute('aria-expanded')).toBe('true');
    expect([...menu().querySelectorAll('[role="menuitem"]')].map((item) => item.id)).toEqual([
      'generic-account-group-item-cash',
      'generic-account-group-item-investing',
    ]);
    expect(byId('generic-account-group-label-cash').textContent).toBe('Sync Cash only');
    expect(byId('generic-account-group-description-investing').textContent).toBe('Brokerage');
  });

  test.each([
    ['a second click', () => toggle().click()],
    ['a click elsewhere', () => document.body.click()],
    ['Escape', () => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))],
    ['scrolling', () => window.dispatchEvent(new Event('scroll'))],
    ['resizing', () => window.dispatchEvent(new Event('resize'))],
  ])('closes on %s', (_label, action) => {
    render();
    toggle().click();
    action();
    expect(menu()).toBeNull();
    expect(toggle().getAttribute('aria-expanded')).toBe('false');
  });

  test('stays open on other keys', () => {
    render();
    toggle().click();
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
    expect(menu()).not.toBeNull();
    document.body.click();
  });

  test('reports the chosen group and closes', () => {
    const onGroupClick = render();
    toggle().click();
    byId('generic-account-group-item-investing').click();
    expect(onGroupClick).toHaveBeenCalledExactlyOnceWith(GROUPS[1]);
    expect(menu()).toBeNull();
  });

  test('is disabled while an upload runs', () => {
    render({ busyLabel: 'Syncing...' });
    expect(toggle().disabled).toBe(true);
  });

  test('takes the place of nothing while signed out', () => {
    render({ isAuthenticated: false });
    expect(toggle()).toBeNull();
  });
});

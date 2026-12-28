/**
 * Migration Accounts
 * The accounts in Monarch under their institutions, to pick from
 */

import type { MonarchHistoryAccount } from '../../services/migration/monarchAccounts';
import { createPlainButton } from './fistfulSignIn';
import { formatCount, LINE, make, nameTransactions, SOFT } from './migrationParts';

const CHECKBOX =
  'appearance: auto; position: static; opacity: 1; flex-shrink: 0; width: 18px; height: 18px; margin: 0; accent-color: #0073b1; cursor: pointer;';
const ROW =
  'display: flex; align-items: center; gap: 12px; flex: 1; min-width: 0; min-height: 44px; margin: 0; cursor: pointer;';
const SMALL = `font-size: 13px; font-weight: 400; white-space: nowrap; ${SOFT}`;
/** On a phone, the numbers speak for themselves */
const NARROW = '(max-width: 520px)';
/** The rest opens with a press */
const OPEN_AT_FIRST = 2;

interface Institution {
  name: string;
  accounts: MonarchHistoryAccount[];
}

/** What this script syncs comes first */
function groupByInstitution(accounts: MonarchHistoryAccount[]): Institution[] {
  const groups = new Map<string, MonarchHistoryAccount[]>();
  for (const account of accounts) {
    groups.set(account.institution, [...(groups.get(account.institution) ?? []), account]);
  }
  const isForeign = ({ accounts: list }: Institution): number =>
    Number(list.every(({ isHistoryOnly }) => isHistoryOnly));
  return [...groups].map(([name, list]) => ({ name, accounts: list })).sort((a, b) => isForeign(a) - isForeign(b));
}

/** What is typed in the filter stands out */
function highlight(text: string, filter: string): Array<Node | string> {
  const start = filter ? text.toLowerCase().indexOf(filter) : -1;
  if (start < 0) return [text];
  const end = start + filter.length;
  const mark = make('mark', 'border-radius: 2px; background: #ffe9a3; color: #212121;', text.slice(start, end));
  return [text.slice(0, start), mark, text.slice(end)];
}

function createCheckbox(id: string, onChange: (isOn: boolean) => void): HTMLInputElement {
  const box = make('input', CHECKBOX);
  box.type = 'checkbox';
  box.id = id;
  box.addEventListener('change', () => onChange(box.checked));
  return box;
}

/**
 * @param isMigrated - Those stay ticked, and can't be copied twice
 * @param selected - Ids, changed in place
 * @param onChange - After every change
 */
export function createAccountPicker(
  accounts: MonarchHistoryAccount[],
  isMigrated: (account: MonarchHistoryAccount) => boolean,
  selected: Set<string>,
  onChange: () => void,
): HTMLElement[] {
  const institutions = groupByInstitution(accounts);
  const open = new Set(institutions.slice(0, OPEN_AT_FIRST).map(({ name }) => name));
  const isNarrow = window.matchMedia?.(NARROW).matches ?? false;
  let filter = '';

  const search = make(
    'input',
    `width: 100%; height: 42px; box-sizing: border-box; margin: 16px 0 6px 0; padding: 0 14px; border: 1px solid var(--mu-input-border, #ccc); border-radius: 6px; background: var(--mu-input-bg, white); color: var(--mu-input-text, #333); font: inherit;`,
  );
  search.id = 'migration-filter';
  search.type = 'search';
  search.autocomplete = 'off';
  search.placeholder = 'Filter accounts';
  search.setAttribute('aria-label', 'Filter accounts');
  search.addEventListener('input', () => {
    filter = search.value.toLowerCase().replaceAll('*', '').trim();
    draw();
  });

  const findShown = ({ name, accounts: list }: Institution): MonarchHistoryAccount[] =>
    list.filter((account) => {
      const words = [name, account.name, account.last4 ?? '', ...findTags(account)].join(' ').toLowerCase();
      return filter.split(/\s+/).every((word) => words.includes(word));
    });

  function findTags(account: MonarchHistoryAccount): string[] {
    if (isMigrated(account)) return ['Migrated'];
    return [...(account.isClosed ? ['Closed'] : []), ...(account.isHistoryOnly ? ['History only'] : [])];
  }

  function pick(some: MonarchHistoryAccount[], isOn: boolean): void {
    for (const account of some) {
      if (isMigrated(account)) continue;
      if (isOn) selected.add(account.id);
      else selected.delete(account.id);
    }
    draw();
    onChange();
  }

  const everything = createCheckbox('migration-all', (isOn) => pick(institutions.flatMap(findShown), isOn));
  const everythingText = make('span', 'font-weight: 600;');
  const count = make('span', `${SMALL} padding-right: 32px;`);
  count.id = 'migration-count';
  count.setAttribute('role', 'status');
  const tree = make(
    'div',
    `flex: 1 1 330px; min-height: 130px; max-height: 366px; overflow: auto; border-top: ${LINE}; border-bottom: ${LINE};`,
  );
  tree.id = 'migration-accounts';

  /** Ticked, empty, or in between */
  function describe(box: HTMLInputElement, some: MonarchHistoryAccount[]): void {
    const left = some.filter((account) => !isMigrated(account));
    const on = left.filter(({ id }) => selected.has(id)).length;
    box.checked = left.length > 0 ? on === left.length : some.length > 0;
    box.indeterminate = on > 0 && on < left.length;
    box.disabled = left.length === 0;
  }

  function createAccount(account: MonarchHistoryAccount): HTMLElement {
    const box = createCheckbox(`migration-account-${account.id}`, (isOn) => pick([account], isOn));
    describe(box, [account]);
    const name = make('span', 'flex: 1; min-width: 0; line-height: 1.35;', ...highlight(account.name, filter));
    if (account.last4) {
      const digits = make('small', SMALL, '*', ...highlight(account.last4, filter));
      digits.setAttribute('aria-label', `ending in ${account.last4}`);
      name.append(' ', digits);
    }
    for (const tag of findTags(account)) {
      name.append(
        ' ',
        make(
          'span',
          `display: inline-block; padding: 1px 7px; border-radius: 9px; background: var(--mu-bg-secondary, #f5f5f5); ${SMALL} font-size: 12px;`,
          tag,
        ),
      );
    }
    const amount = make(
      'span',
      `${SMALL} font-variant-numeric: tabular-nums; padding-right: 32px;`,
      isNarrow ? formatCount(account.transactions) : nameTransactions(account.transactions),
    );
    amount.setAttribute('aria-label', nameTransactions(account.transactions));
    return make('li', 'margin: 0;', make('label', ROW, box, name, amount));
  }

  function createInstitution(institution: Institution, index: number): HTMLElement[] {
    const { name, accounts: list } = institution;
    const shown = findShown(institution);
    if (shown.length === 0) return [];
    const isOpen = filter !== '' || open.has(name);
    const box = createCheckbox(`migration-institution-${index}`, (isOn) => pick(shown, isOn));
    describe(box, shown);
    const on = list.filter((account) => selected.has(account.id) || isMigrated(account)).length;
    const label = make(
      'label',
      `${ROW} font-weight: 600;`,
      box,
      make('span', 'flex: 1; min-width: 0;', ...highlight(name, filter)),
      make('span', SMALL, `${on} of ${list.length}`),
    );
    const toggle = make(
      'button',
      'width: 32px; height: 44px; padding: 0; border: none; background: none; color: inherit; font-size: 18px; line-height: 1; cursor: pointer;',
      isOpen ? '▾' : '▸',
    );
    toggle.id = `migration-institution-${index}-toggle`;
    toggle.type = 'button';
    toggle.disabled = filter !== '';
    toggle.setAttribute('aria-expanded', String(isOpen));
    toggle.setAttribute('aria-label', `Show ${name} accounts`);
    toggle.addEventListener('click', () => {
      if (!open.delete(name)) open.add(name);
      draw();
    });
    const rows = make(
      'ul',
      'list-style: none; margin: 0; padding: 0 0 6px 30px;',
      ...(isOpen ? shown.map(createAccount) : []),
    );
    return [
      make(
        'li',
        `margin: 0; ${index > 0 ? `border-top: ${LINE};` : ''}`,
        make('div', 'display: flex; align-items: center;', label, toggle),
        ...(isOpen ? [rows] : []),
      ),
    ];
  }

  function draw(): void {
    const { scrollTop } = tree;
    const focused = document.activeElement?.id;
    const rows = institutions.flatMap(createInstitution);
    if (rows.length > 0) tree.replaceChildren(make('ul', 'list-style: none; margin: 0; padding: 0;', ...rows));
    else {
      const clear = createPlainButton('migration-filter-clear', 'Clear filter', () => {
        search.value = '';
        filter = '';
        draw();
        search.focus();
      });
      tree.replaceChildren(
        make('div', `padding: 32px 0; text-align: center; ${SOFT}`, make('div', '', 'No accounts match.'), clear),
      );
    }
    describe(everything, institutions.flatMap(findShown));
    everythingText.textContent = filter ? 'All matching' : 'All accounts';
    const transactions = accounts
      .filter(({ id }) => selected.has(id))
      .reduce((sum, account) => sum + account.transactions, 0);
    count.textContent = transactions > 0 ? nameTransactions(transactions) : 'None selected';
    tree.scrollTop = scrollTop;
    // The one that was pressed was drawn anew
    if (focused?.startsWith('migration-')) document.getElementById(focused)?.focus({ preventScroll: true });
  }

  draw();
  return [
    search,
    make('div', 'display: flex; align-items: center;', make('label', ROW, everything, everythingText), count),
    tree,
  ];
}

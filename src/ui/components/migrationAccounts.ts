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
const TAG = `display: inline-block; padding: 1px 7px; border-radius: 9px; background: var(--mu-bg-secondary, #f5f5f5); ${SMALL} font-size: 12px;`;
const SEARCH =
  'width: 100%; height: 42px; flex-shrink: 0; box-sizing: border-box; margin: 16px 0 6px 0; padding: 0 14px; border: 1px solid var(--mu-input-border, #ccc); border-radius: 6px; background: var(--mu-input-bg, white); color: var(--mu-input-text, #333); font: inherit;';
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

/** What is shown, and what was picked */
interface Picker {
  /** Those stay ticked, and can't be copied twice */
  isMigrated: (account: MonarchHistoryAccount) => boolean;
  /** Ids, changed in place */
  selected: Set<string>;
  /** Names of institutions */
  open: Set<string>;
  filter: string;
  isNarrow: boolean;
  pick(some: MonarchHistoryAccount[], isOn: boolean): void;
  /** Empty the filter */
  clear(): void;
  draw(): void;
}

function findTags({ isMigrated }: Picker, account: MonarchHistoryAccount): string[] {
  if (isMigrated(account)) return ['Migrated'];
  return [...(account.isClosed ? ['Closed'] : []), ...(account.isHistoryOnly ? ['History only'] : [])];
}

const findShown = (picker: Picker, { name, accounts }: Institution): MonarchHistoryAccount[] =>
  accounts.filter((account) => {
    const words = [name, account.name, account.last4 ?? '', ...findTags(picker, account)].join(' ').toLowerCase();
    return picker.filter.split(/\s+/).every((word) => words.includes(word));
  });

/** Ticked, empty, or in between */
function tick({ isMigrated, selected }: Picker, box: HTMLInputElement, some: MonarchHistoryAccount[]): void {
  const left = some.filter((account) => !isMigrated(account));
  const on = left.filter(({ id }) => selected.has(id)).length;
  box.checked = left.length > 0 ? on === left.length : some.length > 0;
  box.indeterminate = on > 0 && on < left.length;
  box.disabled = left.length === 0;
}

function createAccount(picker: Picker, account: MonarchHistoryAccount): HTMLElement {
  const { id, last4, transactions } = account;
  const box = createCheckbox(`migration-account-${id}`, (isOn) => picker.pick([account], isOn));
  tick(picker, box, [account]);
  const name = make('span', 'flex: 1; min-width: 0; line-height: 1.35;', ...highlight(account.name, picker.filter));
  if (last4) {
    const digits = make('small', SMALL, '*', ...highlight(last4, picker.filter));
    digits.setAttribute('aria-label', `ending in ${last4}`);
    name.append(' ', digits);
  }
  for (const tag of findTags(picker, account)) name.append(' ', make('span', TAG, tag));
  const amount = make(
    'span',
    `${SMALL} font-variant-numeric: tabular-nums; padding-right: 32px;`,
    picker.isNarrow ? formatCount(transactions) : nameTransactions(transactions),
  );
  amount.setAttribute('aria-label', nameTransactions(transactions));
  return make('li', 'margin: 0;', make('label', ROW, box, name, amount));
}

function createToggle(picker: Picker, name: string, id: string, isOpen: boolean): HTMLElement {
  const toggle = make(
    'button',
    'width: 32px; height: 44px; padding: 0; border: none; background: none; color: inherit; font-size: 18px; line-height: 1; cursor: pointer;',
    isOpen ? '▾' : '▸',
  );
  toggle.id = id;
  toggle.type = 'button';
  toggle.disabled = picker.filter !== '';
  toggle.setAttribute('aria-expanded', String(isOpen));
  toggle.setAttribute('aria-label', `Show ${name} accounts`);
  toggle.addEventListener('click', () => {
    if (!picker.open.delete(name)) picker.open.add(name);
    picker.draw();
  });
  return toggle;
}

/** @returns Nothing when the filter leaves none of its accounts */
function createInstitution(picker: Picker, institution: Institution, index: number): HTMLElement[] {
  const { name, accounts } = institution;
  const shown = findShown(picker, institution);
  if (shown.length === 0) return [];
  const id = `migration-institution-${index}`;
  const isOpen = picker.filter !== '' || picker.open.has(name);
  const box = createCheckbox(id, (isOn) => picker.pick(shown, isOn));
  tick(picker, box, shown);
  const on = accounts.filter((account) => picker.selected.has(account.id) || picker.isMigrated(account)).length;
  const label = make(
    'label',
    `${ROW} font-weight: 600;`,
    box,
    make('span', 'flex: 1; min-width: 0;', ...highlight(name, picker.filter)),
    make('span', SMALL, `${on} of ${accounts.length}`),
  );
  const line = make(
    'div',
    'display: flex; align-items: center;',
    label,
    createToggle(picker, name, `${id}-toggle`, isOpen),
  );
  const rows = isOpen ? shown.map((account) => createAccount(picker, account)) : [];
  return [
    make(
      'li',
      `margin: 0; ${index > 0 ? `border-top: ${LINE};` : ''}`,
      line,
      ...(isOpen ? [make('ul', 'list-style: none; margin: 0; padding: 0 0 6px 30px;', ...rows)] : []),
    ),
  ];
}

function createSearch(onChange: (text: string) => void): HTMLInputElement {
  const search = make('input', SEARCH);
  search.id = 'migration-filter';
  search.type = 'search';
  search.autocomplete = 'off';
  search.placeholder = 'Filter accounts';
  search.setAttribute('aria-label', 'Filter accounts');
  search.addEventListener('input', () => onChange(search.value));
  return search;
}

const createNoMatch = (onClear: () => void): HTMLElement =>
  make(
    'div',
    `padding: 32px 0; text-align: center; ${SOFT}`,
    make('div', '', 'No accounts match.'),
    createPlainButton('migration-filter-clear', 'Clear filter', onClear),
  );

/** The box for all accounts, or for all that the filter leaves, and how much is picked */
function createSummary(picker: Picker, institutions: Institution[]): { element: HTMLElement; update(): void } {
  const findAll = (): MonarchHistoryAccount[] => institutions.flatMap((one) => findShown(picker, one));
  const box = createCheckbox('migration-all', (isOn) => picker.pick(findAll(), isOn));
  const name = make('span', 'font-weight: 600;');
  const count = make('span', `${SMALL} padding-right: 32px;`);
  count.id = 'migration-count';
  count.setAttribute('role', 'status');
  return {
    element: make('div', 'display: flex; align-items: center;', make('label', ROW, box, name), count),
    update() {
      tick(picker, box, findAll());
      name.textContent = picker.filter ? 'All matching' : 'All accounts';
      const transactions = institutions
        .flatMap(({ accounts }) => accounts)
        .filter(({ id }) => picker.selected.has(id))
        .reduce((sum, account) => sum + account.transactions, 0);
      count.textContent = transactions > 0 ? nameTransactions(transactions) : 'None selected';
    },
  };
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
  const tree = make(
    'div',
    `flex: 1 1 330px; min-height: 130px; max-height: 366px; overflow: auto; border-top: ${LINE}; border-bottom: ${LINE};`,
  );
  tree.id = 'migration-accounts';

  const picker: Picker = {
    isMigrated,
    selected,
    open: new Set(institutions.slice(0, OPEN_AT_FIRST).map(({ name }) => name)),
    filter: '',
    isNarrow: window.matchMedia?.(NARROW).matches ?? false,
    pick(some, isOn) {
      for (const account of some) {
        if (isMigrated(account)) continue;
        if (isOn) selected.add(account.id);
        else selected.delete(account.id);
      }
      picker.draw();
      onChange();
    },
    clear: () => {},
    draw() {
      const { scrollTop } = tree;
      const focused = document.activeElement?.id;
      const rows = institutions.flatMap((one, index) => createInstitution(picker, one, index));
      tree.replaceChildren(
        rows.length > 0 ? make('ul', 'list-style: none; margin: 0; padding: 0;', ...rows) : createNoMatch(picker.clear),
      );
      tree.scrollTop = scrollTop;
      // The one that was pressed was drawn anew
      if (focused?.startsWith('migration-')) document.getElementById(focused)?.focus({ preventScroll: true });
    },
  };
  const summary = createSummary(picker, institutions);
  const drawTree = picker.draw;
  picker.draw = () => {
    drawTree();
    summary.update();
  };
  const search = createSearch((text) => {
    picker.filter = text.toLowerCase().replaceAll('*', '').trim();
    picker.draw();
  });
  picker.clear = () => {
    search.value = '';
    picker.filter = '';
    picker.draw();
    search.focus();
  };
  picker.draw();
  return [search, summary.element, tree];
}

/**
 * Migration Progress
 * The accounts under way, under their institutions: the one being copied is
 * open, a few that come next are named, and what is done is folded away
 */

import type { AccountProgress } from '../../services/migration/migrate';
import { createTick, formatCount, LINE, make, nameAccounts, SOFT } from './migrationParts';

/** Institutions that are named before the rest is folded */
const NEXT_SHOWN = 2;
/** Height of the row under way and the one after it */
const ROW_AND_NEXT = 64;
const FIGURES = 'margin-left: auto; font-size: 13px; font-variant-numeric: tabular-nums; white-space: nowrap;';

interface Group {
  name: string;
  accounts: AccountProgress[];
}

const countRows = (accounts: AccountProgress[]): string =>
  formatCount(accounts.reduce((sum, { account }) => sum + account.transactions, 0));
const describeGroup = ({ accounts }: Group): string => `${nameAccounts(accounts.length)}, ${countRows(accounts)}`;

function groupByInstitution(progress: AccountProgress[]): Group[] {
  const groups = new Map<string, AccountProgress[]>();
  for (const one of progress) {
    const { institution } = one.account;
    groups.set(institution, [...(groups.get(institution) ?? []), one]);
  }
  return [...groups].map(([name, accounts]) => ({ name, accounts }));
}

/** Institutions one after the other, so that only one is under way */
export const sortByInstitution = <T extends { institution: string }>(accounts: T[]): T[] => {
  const order = [...new Set(accounts.map(({ institution }) => institution))];
  return [...accounts].sort((a, b) => order.indexOf(a.institution) - order.indexOf(b.institution));
};

const createDot = (size: number, color: string): HTMLElement =>
  make('span', `width: ${size}px; height: ${size}px; border-radius: 50%; background: ${color};`);
const createWaiting = (): HTMLElement => createDot(8, 'var(--mu-border, #ddd)');
const createCurrent = (): HTMLElement => createDot(12, '#f5b700');

function createRow(mark: HTMLElement, name: Node | string, figures: string, isInside = false): HTMLElement {
  return make(
    'li',
    `display: flex; align-items: center; gap: 12px; min-height: ${isInside ? 32 : 38}px; margin: 0;${isInside ? ' padding-left: 30px;' : ''}`,
    make('span', 'display: grid; place-items: center; flex-shrink: 0; width: 18px;', mark),
    make('span', 'min-width: 0; overflow-wrap: anywhere;', name),
    make('span', `${FIGURES} ${SOFT}`, figures),
  );
}

const createHeading = (text: string): HTMLElement =>
  make('li', `margin: 0; padding-top: 10px; font-size: 13px; ${SOFT}`, text);

/** Several institutions in one line, that opens */
function createFold(id: string, text: string, groups: Group[], isOpen: boolean, onToggle: () => void): HTMLElement {
  const button = make(
    'button',
    'display: flex; align-items: center; gap: 6px; border: 0; padding: 0; background: none; font: inherit; font-weight: 600; color: inherit; cursor: pointer;',
    text,
    make('span', `font-size: 11px; ${SOFT}`, isOpen ? '▲' : '▼'),
  );
  button.id = id;
  button.type = 'button';
  button.setAttribute('aria-expanded', String(isOpen));
  button.addEventListener('click', onToggle);
  const accounts = groups.flatMap((group) => group.accounts);
  return createRow(
    id === 'migration-done' ? createTick() : createWaiting(),
    button,
    describeGroup({ name: '', accounts }),
  );
}

const nameInstitutions = (count: number, more = ''): string => `${count} ${more}institution${count === 1 ? '' : 's'}`;

export function createProgressList(progress: AccountProgress[]): { element: HTMLElement; update(): void } {
  const groups = groupByInstitution(progress);
  const open = new Set<string>();
  const element = make(
    'ul',
    `list-style: none; margin: 0; padding: 0 4px 8px 0; flex: 0 1 auto; min-height: 84px; max-height: 320px; overflow: auto; border-top: ${LINE}; border-bottom: ${LINE};`,
  );
  element.id = 'migration-list';
  let shown: AccountProgress | undefined;
  let count: Element | null = null;

  const fold = (id: string, text: string, inside: Group[]): HTMLElement[] => {
    const isOpen = open.has(id);
    const toggle = (): void => {
      if (!open.delete(id)) open.add(id);
      draw();
      element.querySelector<HTMLElement>(`#${id}`)?.focus();
    };
    const mark = id === 'migration-done' ? createTick : createWaiting;
    return [
      createFold(id, text, inside, isOpen, toggle),
      ...(isOpen ? inside.map((group) => createRow(mark(), group.name, describeGroup(group), true)) : []),
    ];
  };

  function drawCurrent({ name, accounts }: Group): HTMLElement[] {
    const position = accounts.findIndex(({ isFinished }) => !isFinished);
    return [
      createHeading('Now'),
      createRow(createCurrent(), make('strong', '', name), `${position + 1} of ${nameAccounts(accounts.length)}`),
      ...accounts.map((one, index) => {
        const { account, isFinished } = one;
        const mark = isFinished ? createTick() : index === position ? createCurrent() : createWaiting();
        const digits = account.last4 ? make('small', SOFT, ` *${account.last4}`) : '';
        const row = createRow(mark, make('span', '', account.name, digits), formatCount(account.transactions), true);
        if (index === position) row.id = 'migration-current';
        return row;
      }),
    ];
  }

  function draw(): void {
    const isDone = ({ accounts }: Group): boolean => accounts.every(({ isFinished }) => isFinished);
    const current = groups.find((group) => !isDone(group));
    const next = groups.filter((group) => group !== current && !isDone(group));
    const done = groups.filter(isDone);
    const rest = next.slice(NEXT_SHOWN);
    element.replaceChildren(
      ...(current ? drawCurrent(current) : []),
      ...(next.length > 0 ? [createHeading('Next')] : []),
      ...next.slice(0, NEXT_SHOWN).map((group) => createRow(createWaiting(), group.name, describeGroup(group))),
      ...(rest.length > 0 ? fold('migration-rest', nameInstitutions(rest.length, 'more '), rest) : []),
      ...(done.length > 0
        ? [createHeading('Done'), ...fold('migration-done', nameInstitutions(done.length), done)]
        : []),
    );
    count = element.querySelector('#migration-current > :last-child');
    updateCount();
  }

  function updateCount(): void {
    if (!shown || !count) return;
    count.textContent = `${formatCount(shown.copied)} of ${formatCount(shown.account.transactions)}`;
  }

  return {
    element,
    update() {
      const now = progress.find(({ isFinished }) => !isFinished);
      if (now && now === shown) {
        updateCount();
        return;
      }
      shown = now;
      draw();
      const row = element.querySelector<HTMLElement>('#migration-current');
      if (!row) return;
      // From the top, unless the row would be out of sight there
      const top = row.offsetTop - element.offsetTop;
      element.scrollTop = top + ROW_AND_NEXT > element.clientHeight ? top - element.clientHeight / 2 : 0;
    },
  };
}

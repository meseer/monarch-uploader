/**
 * Migration Parts
 * The window that the migration from Monarch runs in, and what several of its screens show
 */

import { addModalKeyboardHandlers } from '../keyboardNavigation';
import { createPlainButton, FISTFUL_LOGO } from './fistfulSignIn';
import { attachDialog, isSyncBeingPrepared } from './syncDialog';

export const SOFT = 'color: var(--mu-text-secondary, #666);';
export const LINE = '1px solid var(--mu-border, #e0e0e0)';

/** An element with its style and what is in it */
export function make<Tag extends keyof HTMLElementTagNameMap>(
  tag: Tag,
  style: string,
  ...content: Array<Node | string>
): HTMLElementTagNameMap[Tag] {
  const element = document.createElement(tag);
  element.style.cssText = style;
  element.append(...content);
  return element;
}

export const formatCount = (count: number): string => count.toLocaleString('en-CA');
export const nameAccounts = (count: number): string => `${formatCount(count)} account${count === 1 ? '' : 's'}`;
export const nameTransactions = (count: number): string => `${formatCount(count)} transaction${count === 1 ? '' : 's'}`;

export const createTitle = (text: string): HTMLElement => {
  const title = make('h2', 'margin: 0; font-size: 1.3em; line-height: 1.25;', text);
  title.id = 'migration-title';
  return title;
};

export const createDetail = (text: string, id?: string): HTMLElement => {
  const detail = make('p', `margin: 6px 0 0 0; line-height: 1.5; ${SOFT}`, text);
  if (id) detail.id = id;
  return detail;
};

export const createHint = (text: string): HTMLElement =>
  make('p', `margin: 10px 0 0 0; font-size: 13px; line-height: 1.4; ${SOFT}`, text);

/** The logo beside a title and a line about it */
export function createHeader(title: string, detail: string): HTMLElement {
  const logo = make('span', 'flex-shrink: 0;');
  logo.innerHTML = FISTFUL_LOGO.replace('width="18" height="18"', 'width="40" height="40"');
  return make(
    'div',
    'display: flex; gap: 14px; align-items: flex-start;',
    logo,
    make('div', 'min-width: 0;', createTitle(title), createDetail(detail)),
  );
}

export function createTick(): HTMLElement {
  const tick = make('span', 'display: inline-flex; flex-shrink: 0; color: var(--mu-status-success-text, #2e7d32);');
  tick.innerHTML =
    '<svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 7.5 5.5 11 12 3.5"/></svg>';
  return tick;
}

/** What is certain, one line each */
export function createChecklist(...lines: Array<Array<Node | string>>): HTMLElement {
  return make(
    'ul',
    'list-style: none; margin: 18px 0 0 0; padding: 14px 16px; border-radius: 8px; display: grid; gap: 9px; line-height: 1.4; background: var(--mu-bg-secondary, #f5f5f5);',
    ...lines.map((line) =>
      make(
        'li',
        'display: flex; gap: 10px; align-items: baseline; margin: 0;',
        createTick(),
        make('span', '', ...line),
      ),
    ),
  );
}

export function createOutlinedButton(id: string, text: string, onClick: () => unknown): HTMLButtonElement {
  const button = createPlainButton(id, text, onClick);
  button.style.border = LINE;
  return button;
}

/** Buttons in a row: what is on the left, and the others on the right */
export function createActions(left: HTMLElement[], right: HTMLElement[]): HTMLElement {
  return make(
    'div',
    'display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin-top: 20px;',
    ...left,
    make('span', 'flex: 1;'),
    ...right,
  );
}

const BARS = [
  { x: 2, y: 24, height: 22 },
  { x: 11.25, y: 10, height: 36 },
  { x: 20.5, y: 2, height: 44 },
  { x: 29.75, y: 7, height: 39 },
  { x: 39, y: 17, height: 29 },
];

/** Fistful's logo, filling up one bar after the other */
export function createLogoProgress(size: number): { element: HTMLElement; fill(part: number): void } {
  const rect = (x: number, y: number, height: number, more: string): string =>
    `<rect x="${x}" y="${y}" width="7" height="${height}" rx="3.5" ${more}/>`;
  const element = make('span', 'display: inline-flex; flex-shrink: 0;');
  element.innerHTML = `<svg viewBox="0 0 48 48" width="${size}" height="${size}" aria-hidden="true">${BARS.map(
    ({ x, y, height }, index) =>
      rect(x, y, height, 'fill="currentColor" opacity="0.14"') +
      rect(x, y + height, 0, `data-bar="${index}" fill="${index === BARS.length - 1 ? '#f5b700' : '#35488f'}"`),
  ).join('')}</svg>`;
  return {
    element,
    fill(part) {
      BARS.forEach(({ y, height }, index) => {
        const filled = height * Math.max(0, Math.min(1, part * BARS.length - index));
        const bar = element.querySelector(`[data-bar="${index}"]`);
        bar?.setAttribute('y', String(y + height - filled));
        bar?.setAttribute('height', String(filled));
      });
    },
  };
}

export interface MigrationModal {
  /** The next screen, and what Escape does there */
  show(screen: { onEscape: () => void; isWide?: boolean }, ...elements: HTMLElement[]): void;
  close(): void;
  isOpen(): boolean;
}

export function openMigrationModal(): MigrationModal {
  let onEscape = (): void => {};
  const overlay = make(
    'div',
    'position: fixed; inset: 0; z-index: 10001; display: flex; align-items: center; justify-content: center; padding: 16px 0; box-sizing: border-box; background: var(--mu-overlay-bg, rgba(0, 0, 0, 0.7));',
  );
  overlay.id = 'migration-overlay';
  const modal = make(
    'div',
    'width: 92%; max-height: 100%; box-sizing: border-box; padding: 25px; border-radius: 8px; outline: none; display: flex; flex-direction: column; overflow: auto; font-size: 15px; background: var(--mu-bg-primary, white); color: var(--mu-text-primary, #333); font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;',
  );
  modal.id = 'migration-dialog';
  modal.setAttribute('role', 'dialog');
  modal.setAttribute('aria-modal', 'true');
  modal.setAttribute('aria-labelledby', 'migration-title');
  modal.tabIndex = -1;
  overlay.append(modal);
  // Goes away together with the overlay
  addModalKeyboardHandlers(overlay, () => onEscape());
  attachDialog(overlay);
  return {
    show(screen, ...elements) {
      ({ onEscape } = screen);
      if (!isSyncBeingPrepared()) modal.style.maxWidth = screen.isWide ? '580px' : '500px';
      modal.replaceChildren(...elements);
      modal.focus();
    },
    close: () => overlay.remove(),
    isOpen: () => overlay.isConnected,
  };
}

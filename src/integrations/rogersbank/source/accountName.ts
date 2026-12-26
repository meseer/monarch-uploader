/**
 * Rogers Bank account name
 *
 * The Rogers Bank API calls this script makes do not return a product name,
 * so the name is read from the card title the bank page shows.
 *
 * @module integrations/rogersbank/source/accountName
 */

import { debugLog } from '../../../core/utils';

/** Used when the page does not show the card title */
export const DEFAULT_ACCOUNT_NAME = 'Rogers Mastercard';

/**
 * Read the card name from the page, e.g. "Rogers World Elite Mastercard".
 * @returns The card name, or DEFAULT_ACCOUNT_NAME when the title is missing
 */
export function readAccountNameFromPage(): string {
  const titleElement = document.querySelector('#mastercard-title');
  const name = titleElement
    ? Array.from(titleElement.querySelectorAll('span'))
        .map((span) => (span.textContent || '').trim())
        .filter(Boolean)
        .join(' ')
    : '';

  if (!name) {
    debugLog('[rogersbank] Card title not found on the page, using the default account name');
    return DEFAULT_ACCOUNT_NAME;
  }
  return name;
}

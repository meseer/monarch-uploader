/**
 * Portal entry and contract discovery.
 *
 * `{pid}` (the person-level id in portal URLs) comes from the redirect target of
 * `/RCMWPV18/participant/acces`; contracts come from the contract `<select>` in
 * the tax-receipt overlay fragment, with sidebar links as a fallback.
 *
 * @module integrations/ia/source/contracts
 */

import type { IaContract } from './types';

/**
 * Extract the person-level id from portal HTML.
 *
 * @param html - Any authenticated portal page
 * @returns The id, or null when the page carries no portal links (signed out)
 */
export function parsePid(html: string): string | null {
  const match = (html || '').match(/\/RCMWPV18\/Participant\/(\d+)\//i);
  return match ? match[1] : null;
}

/**
 * Parse contracts from the `#ddlContratrecus` select of the overlay fragment.
 * Option values end in `-{no}-{type}`; the option text is the plan label.
 *
 * @param html - Overlay fragment HTML
 * @returns Contracts, in document order, without duplicates
 */
export function parseContractsFromOverlay(html: string): IaContract[] {
  const doc = new DOMParser().parseFromString(html || '', 'text/html');
  const seen = new Set<string>();
  const contracts: IaContract[] = [];

  doc.querySelectorAll('#ddlContratrecus option').forEach((option) => {
    const match = (option as HTMLOptionElement).value.match(/-(\d+)-([A-Za-z]+)$/);
    if (!match) return;
    const key = `${match[1]}-${match[2]}`;
    if (seen.has(key)) return;
    seen.add(key);
    contracts.push({ no: match[1], type: match[2], label: (option.textContent || '').trim() || match[2] });
  });

  return contracts;
}

/**
 * Fallback: derive contracts from `/Participant/{pid}/{no}/{type}/…` links.
 *
 * @param html - Portal page HTML with the sidebar
 * @returns Contracts with the type code as label
 */
export function parseContractsFromLinks(html: string): IaContract[] {
  const seen = new Set<string>();
  const contracts: IaContract[] = [];
  const pattern = /\/RCMWPV18\/Participant\/\d+\/(\d+)\/([A-Za-z]+)\/\d+\//gi;
  let match = pattern.exec(html || '');
  while (match) {
    const key = `${match[1]}-${match[2]}`;
    if (!seen.has(key)) {
      seen.add(key);
      contracts.push({ no: match[1], type: match[2], label: match[2] });
    }
    match = pattern.exec(html || '');
  }
  return contracts;
}

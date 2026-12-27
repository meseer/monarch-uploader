/**
 * Setup Differences
 * After a browser with its own setup joins the one on Fistful: what it had
 * chosen differently, and the way to use that instead
 */

import { getDifferences, settleDifferences, type Difference } from '../../services/setup/setupCopy';
import { describePart, type Contents } from '../../services/setup/setupParts';
import { saveSetup } from '../../services/setup/setupSession';
import { createButton, createPlainButton } from './fistfulSignIn';
import { showOfferDialog } from './offerDialog';

const BLUE = '#0073b1';

const nameOfMonarchAccount = (contents: Contents): string => {
  const account = contents.monarchAccount as { displayName?: string } | null | undefined;
  return account ? (account.displayName ?? 'an unnamed account') : 'no account';
};

function describe({ name, theirs, mine }: Difference): string | null {
  const part = describePart(name, theirs);
  if (!part) return null;
  if (part.kind === 'settings') return `${part.institution}: settings`;
  if (part.kind === 'categories') return `${part.institution}: category mappings`;
  if (part.kind === 'others') return `${part.institution}: other mappings`;
  const [now, before] = [nameOfMonarchAccount(theirs), nameOfMonarchAccount(mine)];
  const account = `${part.institution}, ${part.account}`;
  return now === before ? `${account}: settings` : `${account}: ${now} (synced), ${before} (this browser)`;
}

/**
 * Show what was different, and wait for the user to choose
 * @returns Whether to use this browser's choices instead
 */
async function askAboutDifferences(differences: Difference[]): Promise<boolean> {
  const lines = differences.map(describe).filter((line) => line !== null);
  if (lines.length === 0) return false;
  let useMine = false;
  await showOfferDialog(
    {
      id: 'setup-differences',
      title: 'Settings conflict',
      text: 'Your synced settings differ from this browser:',
    },
    ({ show, finish }) => {
      const list = document.createElement('ul');
      list.id = 'setup-differences-list';
      list.style.cssText =
        'margin: 0 0 10px 0; padding-left: 20px; max-height: 200px; overflow-y: auto; line-height: 1.5;';
      list.append(
        ...lines.map((line) => {
          const item = document.createElement('li');
          item.textContent = line;
          return item;
        }),
      );
      show(
        list,
        createButton('setup-differences-keep', 'Use synced', BLUE, finish),
        createPlainButton('setup-differences-use-mine', "Use this browser's", () => {
          useMine = true;
          finish();
        }),
      );
    },
  );
  return useMine;
}

/** Let the user choose where the two setups differed. An answer that never came is asked for again. */
export async function askWhoseChoices(): Promise<void> {
  const differences = getDifferences();
  if (differences.length === 0) return;
  const useMine = await askAboutDifferences(differences);
  settleDifferences(useMine);
  if (useMine) await saveSetup();
}

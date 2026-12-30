/**
 * Monarch Sign-In
 * A sync can do nothing without Monarch, so it asks for that before anything else
 */

import { createButton } from './fistfulSignIn';
import { isMonarchConnected, signInToMonarch } from './monarchLoginLink';
import { createDialogStatus, showOfferDialog } from './offerDialog';
import { FINISH_IN_WINDOW } from './setupDialog';

const BLUE = '#0073b1';

/**
 * Wait until somebody is signed in to Monarch
 * @param institution - Whose accounts are about to sync
 * @returns Whether to go on. Not when the user cancelled.
 */
export async function askForMonarchSignIn(institution: string): Promise<boolean> {
  if (isMonarchConnected()) return true;
  await showOfferDialog(
    {
      id: 'monarch-sign-in',
      title: 'Sign in to Monarch',
      text: `Your ${institution} accounts sync to Monarch.`,
      logo: '',
    },
    ({ show, createSkip, finish, nextWait }) => {
      const showChoice = (): void =>
        show(createButton('monarch-sign-in-start', 'Sign in', BLUE, start), createSkip('Cancel'));

      async function start(): Promise<void> {
        const signal = nextWait();
        const isDone = signInToMonarch(signal);
        show(
          createDialogStatus(FINISH_IN_WINDOW, 'neutral'),
          createButton('monarch-sign-in-again', 'Reopen window', BLUE, start),
          createSkip('Cancel'),
        );
        const isSignedIn = await isDone;
        if (signal.aborted) return;
        if (isSignedIn) finish();
        else showChoice();
      }

      showChoice();
    },
  );
  return isMonarchConnected();
}

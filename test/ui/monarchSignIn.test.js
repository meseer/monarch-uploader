import { isMonarchConnected, signInToMonarch } from '../../src/ui/components/monarchLoginLink';
import { askForMonarchSignIn } from '../../src/ui/components/monarchSignIn';
import { openSyncDialog } from '../../src/ui/components/syncDialog';

vi.mock('../../src/ui/components/monarchLoginLink', () => ({ isMonarchConnected: vi.fn(), signInToMonarch: vi.fn() }));

const byId = (id) => document.getElementById(id);
const press = (id) => byId(id).click();
const settle = () =>
  new Promise((resolve) => {
    setTimeout(resolve, 0);
  });

describe('Monarch sign-in before a sync', () => {
  let finishWindow;

  beforeEach(() => {
    document.body.innerHTML = '';
    isMonarchConnected.mockReset().mockReturnValue(false);
    signInToMonarch.mockReset().mockImplementation(
      () =>
        new Promise((resolve) => {
          finishWindow = (isSignedIn) => {
            isMonarchConnected.mockReturnValue(isSignedIn);
            resolve(isSignedIn);
          };
        }),
    );
  });

  it('asks nothing when somebody is signed in', async () => {
    isMonarchConnected.mockReturnValue(true);
    expect(await askForMonarchSignIn('Maple Bank')).toBe(true);
    expect(document.querySelector('[role=dialog]')).toBeNull();
  });

  it('goes on once the user has signed in', async () => {
    const mayGoOn = askForMonarchSignIn('Maple Bank');
    expect(document.querySelector('[role=dialog]').textContent).toContain('Your Maple Bank accounts sync to Monarch.');
    press('monarch-sign-in-start');
    expect(byId('monarch-sign-in-again')).not.toBeNull();
    finishWindow(true);
    expect(await mayGoOn).toBe(true);
    expect(document.querySelector('[role=dialog]')).toBeNull();
  });

  it('asks again when the window was closed, and listens only to the last one', async () => {
    const mayGoOn = askForMonarchSignIn('Maple Bank');
    press('monarch-sign-in-start');
    finishWindow(false);
    await settle();
    press('monarch-sign-in-start');
    const finishFirst = finishWindow;
    press('monarch-sign-in-again');
    expect(signInToMonarch.mock.calls[1][0].aborted).toBe(true);
    finishFirst(false);
    await settle();
    expect(byId('monarch-sign-in-again')).not.toBeNull();
    press('monarch-sign-in-skip');
    expect(await mayGoOn).toBe(false);
  });

  it('is in the middle of the dialog of a sync', async () => {
    const dialog = openSyncDialog('Syncing Maple Bank', 1);
    const mayGoOn = askForMonarchSignIn('Maple Bank');
    expect(byId('monarch-sign-in-title').style.textAlign).toBe('center');
    expect(byId('monarch-sign-in-title').parentElement.style.margin).toBe('auto');
    press('monarch-sign-in-skip');
    await mayGoOn;
    dialog.close();
  });
});

/**
 * Tests for the generic account mapping resolver
 */

import { resolveAccountMapping } from '../../../src/services/common/accountMappingResolver';

// ── Mocks ───────────────────────────────────────────────────

vi.mock('../../../src/core/utils', () => ({
  debugLog: vi.fn(),
}));

vi.mock('../../../src/api/monarch', () => ({
  default: {
    setAccountLogo: vi.fn().mockResolvedValue(true),
  },
}));

vi.mock('../../../src/services/common/accountService', () => ({
  default: {
    getMonarchAccountMapping: vi.fn(),
    getAccountData: vi.fn(),
    updateAccountInList: vi.fn(),
    upsertAccount: vi.fn(() => true),
  },
}));

vi.mock('../../../src/ui/toast', () => ({
  default: {
    show: vi.fn(),
  },
}));

vi.mock('../../../src/ui/components/accountSelectorWithCreate', () => ({
  showMonarchAccountSelectorWithCreate: vi.fn(),
}));

import monarchApi from '../../../src/api/monarch';
import accountService from '../../../src/services/common/accountService';
import { showMonarchAccountSelectorWithCreate } from '../../../src/ui/components/accountSelectorWithCreate';

// ── Test data ───────────────────────────────────────────────

const SAMPLE_MANIFEST = {
  id: 'test-integration',
  displayName: 'Test',
  accountKeyName: 'testAccount',
  logoCloudinaryId: 'production/logos/test-logo',
  accountCreateDefaults: {
    defaultType: 'credit',
    defaultSubtype: 'credit_card',
    accountType: 'credit',
  },
};

const SAMPLE_ACCOUNT = {
  accountId: 'acc-123',
  endingIn: '4201',
  cardName: 'Test Card',
  displayName: 'Test Card (4201)',
};

const buildAccountEntry = (account) => ({
  id: account.accountId,
  endingIn: account.endingIn,
  cardName: account.cardName,
  nickname: account.displayName,
});

// ── Tests ───────────────────────────────────────────────────

beforeEach(() => {
  vi.clearAllMocks();
});

describe('resolveAccountMapping', () => {
  it('should return existing mapping when one exists', async () => {
    const existingMapping = { id: 'monarch-1', displayName: 'Existing Card' };
    accountService.getMonarchAccountMapping.mockReturnValue(existingMapping);

    const result = await resolveAccountMapping({
      integrationId: 'test',
      manifest: SAMPLE_MANIFEST,
      account: SAMPLE_ACCOUNT,
      accountDisplayName: 'Test Card (4201)',
      buildAccountEntry,
    });

    expect(result).toEqual({ monarchAccount: existingMapping });
    expect(showMonarchAccountSelectorWithCreate).not.toHaveBeenCalled();
  });

  it('should fill in the balance sign default when an existing mapping has none stored', async () => {
    accountService.getMonarchAccountMapping.mockReturnValue({ id: 'monarch-1', displayName: 'Neo Savings' });
    accountService.getAccountData.mockReturnValue({ syncEnabled: true });
    accountService.updateAccountInList.mockReturnValue(true);
    const account = { ...SAMPLE_ACCOUNT, accountType: 'depository', category: 'HISA' };
    const manifest = {
      ...SAMPLE_MANIFEST,
      accountDefaultsForAccount: () => ({ settings: { invertBalance: true } }),
    };

    await resolveAccountMapping({
      integrationId: 'neo',
      manifest,
      account,
      accountDisplayName: 'Neo Savings',
      buildAccountEntry,
    });

    expect(accountService.updateAccountInList).toHaveBeenCalledWith('neo', 'acc-123', { invertBalance: true });
  });

  it.each([true, false])('should keep a stored balance sign of %s that differs from the default', async (stored) => {
    accountService.getMonarchAccountMapping.mockReturnValue({ id: 'monarch-1', displayName: 'TD Margin' });
    accountService.getAccountData.mockReturnValue({ invertBalance: stored });
    const manifest = {
      ...SAMPLE_MANIFEST,
      accountDefaultsForAccount: () => ({ settings: { invertBalance: !stored } }),
    };

    const result = await resolveAccountMapping({
      integrationId: 'tdwebbroker',
      manifest,
      account: SAMPLE_ACCOUNT,
      accountDisplayName: 'TD Margin',
      buildAccountEntry,
    });

    expect(result).toEqual({ monarchAccount: { id: 'monarch-1', displayName: 'TD Margin' } });
    expect(accountService.updateAccountInList).not.toHaveBeenCalled();
  });

  it('should stop syncing when an existing account balance direction cannot be updated', async () => {
    accountService.getMonarchAccountMapping.mockReturnValue({ id: 'monarch-1', displayName: 'Neo Savings' });
    accountService.getAccountData.mockReturnValue({ syncEnabled: true });
    accountService.updateAccountInList.mockReturnValue(false);
    const manifest = {
      ...SAMPLE_MANIFEST,
      accountDefaultsForAccount: () => ({ settings: { invertBalance: true } }),
    };

    await expect(resolveAccountMapping({
      integrationId: 'neo',
      manifest,
      account: SAMPLE_ACCOUNT,
      accountDisplayName: 'Neo Savings',
      buildAccountEntry,
    })).rejects.toThrow('Failed to update balance direction for neo account acc-123');
  });

  it('should return skipped when account was previously skipped', async () => {
    accountService.getMonarchAccountMapping.mockReturnValue(null);
    accountService.getAccountData.mockReturnValue({ syncEnabled: false });

    const result = await resolveAccountMapping({
      integrationId: 'test',
      manifest: SAMPLE_MANIFEST,
      account: SAMPLE_ACCOUNT,
      accountDisplayName: 'Test Card (4201)',
      buildAccountEntry,
    });

    expect(result).toEqual({ skipped: true });
    expect(showMonarchAccountSelectorWithCreate).not.toHaveBeenCalled();
  });

  it('should skip a mapped account whose sync was turned off in settings', async () => {
    accountService.getMonarchAccountMapping.mockReturnValue({ id: 'monarch-1', displayName: 'Mapped' });
    accountService.getAccountData.mockReturnValue({ syncEnabled: false });

    const result = await resolveAccountMapping({
      integrationId: 'test',
      manifest: SAMPLE_MANIFEST,
      account: SAMPLE_ACCOUNT,
      accountDisplayName: 'Test Card (4201)',
      buildAccountEntry,
    });

    expect(result).toEqual({ skipped: true });
  });

  it('should return cancelled when user cancels selector (null)', async () => {
    accountService.getMonarchAccountMapping.mockReturnValue(null);
    accountService.getAccountData.mockReturnValue(null);

    showMonarchAccountSelectorWithCreate.mockImplementation((_accts, callback) => {
      callback(null);
    });

    const result = await resolveAccountMapping({
      integrationId: 'test',
      manifest: SAMPLE_MANIFEST,
      account: SAMPLE_ACCOUNT,
      accountDisplayName: 'Test Card (4201)',
      buildAccountEntry,
    });

    expect(result).toEqual({ cancelled: true });
  });

  it('should return cancelled when user clicks cancel button', async () => {
    accountService.getMonarchAccountMapping.mockReturnValue(null);
    accountService.getAccountData.mockReturnValue(null);

    showMonarchAccountSelectorWithCreate.mockImplementation((_accts, callback) => {
      callback({ cancelled: true });
    });

    const result = await resolveAccountMapping({
      integrationId: 'test',
      manifest: SAMPLE_MANIFEST,
      account: SAMPLE_ACCOUNT,
      accountDisplayName: 'Test Card (4201)',
      buildAccountEntry,
    });

    expect(result).toEqual({ cancelled: true });
  });

  it('should save skipped account when user clicks skip', async () => {
    accountService.getMonarchAccountMapping.mockReturnValue(null);
    accountService.getAccountData.mockReturnValue(null);

    showMonarchAccountSelectorWithCreate.mockImplementation((_accts, callback) => {
      callback({ skipped: true });
    });

    const result = await resolveAccountMapping({
      integrationId: 'test',
      manifest: SAMPLE_MANIFEST,
      account: SAMPLE_ACCOUNT,
      accountDisplayName: 'Test Card (4201)',
      buildAccountEntry,
    });

    expect(result).toEqual({ skipped: true });
    expect(accountService.upsertAccount).toHaveBeenCalledWith('test', {
      testAccount: {
        id: 'acc-123',
        endingIn: '4201',
        cardName: 'Test Card',
        nickname: 'Test Card (4201)',
      },
      monarchAccount: null,
      syncEnabled: false,
      lastSyncDate: null,
    });
  });

  it('should save mapping when user selects an account', async () => {
    accountService.getMonarchAccountMapping.mockReturnValue(null);
    accountService.getAccountData.mockReturnValue(null);

    const selectedAccount = { id: 'monarch-2', displayName: 'My Card' };
    showMonarchAccountSelectorWithCreate.mockImplementation((_accts, callback) => {
      callback(selectedAccount);
    });

    const result = await resolveAccountMapping({
      integrationId: 'test',
      manifest: SAMPLE_MANIFEST,
      account: SAMPLE_ACCOUNT,
      accountDisplayName: 'Test Card (4201)',
      buildAccountEntry,
    });

    expect(result).toEqual({ monarchAccount: selectedAccount });
    expect(accountService.upsertAccount).toHaveBeenCalledWith('test', {
      testAccount: {
        id: 'acc-123',
        endingIn: '4201',
        cardName: 'Test Card',
        nickname: 'Test Card (4201)',
      },
      monarchAccount: { id: 'monarch-2', displayName: 'My Card' },
      syncEnabled: true,
      lastSyncDate: null,
    });
  });

  it('should set logo on newly created accounts', async () => {
    accountService.getMonarchAccountMapping.mockReturnValue(null);
    accountService.getAccountData.mockReturnValue(null);

    const newAccount = { id: 'monarch-new', displayName: 'New Card', newlyCreated: true };
    showMonarchAccountSelectorWithCreate.mockImplementation((_accts, callback) => {
      callback(newAccount);
    });

    await resolveAccountMapping({
      integrationId: 'test',
      manifest: SAMPLE_MANIFEST,
      account: SAMPLE_ACCOUNT,
      accountDisplayName: 'Test Card (4201)',
      buildAccountEntry,
    });

    expect(monarchApi.setAccountLogo).toHaveBeenCalledWith('monarch-new', 'production/logos/test-logo');
  });

  it('should show a busy overlay while saving and setting the logo, then remove it', async () => {
    accountService.getMonarchAccountMapping.mockReturnValue(null);
    accountService.getAccountData.mockReturnValue(null);
    showMonarchAccountSelectorWithCreate.mockImplementation((_accts, callback) => {
      callback({ id: 'monarch-new', displayName: 'New Card', newlyCreated: true });
    });

    let duringLogo = null;
    monarchApi.setAccountLogo.mockImplementationOnce(async () => {
      duringLogo = document.getElementById('busy-overlay-message')?.textContent ?? null;
    });

    await resolveAccountMapping({
      integrationId: 'test', manifest: SAMPLE_MANIFEST, account: SAMPLE_ACCOUNT, accountDisplayName: 'Test Card (4201)', buildAccountEntry,
    });

    expect(duringLogo).toBe('Saving "New Card"...');
    expect(document.getElementById('busy-overlay')).toBeNull();
  });

  it('should remove the busy overlay when saving the mapping throws', async () => {
    accountService.getMonarchAccountMapping.mockReturnValue(null);
    accountService.getAccountData.mockReturnValue(null);
    accountService.upsertAccount.mockImplementationOnce(() => { throw new Error('storage failed'); });
    showMonarchAccountSelectorWithCreate.mockImplementation((_accts, callback) => {
      callback({ id: 'monarch-new', displayName: 'New Card' });
    });

    await expect(resolveAccountMapping({
      integrationId: 'test', manifest: SAMPLE_MANIFEST, account: SAMPLE_ACCOUNT, accountDisplayName: 'Test Card (4201)', buildAccountEntry,
    })).rejects.toThrow('storage failed');
    expect(document.getElementById('busy-overlay')).toBeNull();
  });

  it('should not set logo when logoCloudinaryId is null', async () => {
    accountService.getMonarchAccountMapping.mockReturnValue(null);
    accountService.getAccountData.mockReturnValue(null);

    const noLogoManifest = { ...SAMPLE_MANIFEST, logoCloudinaryId: null };
    const newAccount = { id: 'monarch-new', displayName: 'New Card', newlyCreated: true };
    showMonarchAccountSelectorWithCreate.mockImplementation((_accts, callback) => {
      callback(newAccount);
    });

    await resolveAccountMapping({
      integrationId: 'test',
      manifest: noLogoManifest,
      account: SAMPLE_ACCOUNT,
      accountDisplayName: 'Test Card (4201)',
      buildAccountEntry,
    });

    expect(monarchApi.setAccountLogo).not.toHaveBeenCalled();
  });

  it('should not set logo when account is not newly created', async () => {
    accountService.getMonarchAccountMapping.mockReturnValue(null);
    accountService.getAccountData.mockReturnValue(null);

    const existingAccount = { id: 'monarch-existing', displayName: 'Existing Card' };
    showMonarchAccountSelectorWithCreate.mockImplementation((_accts, callback) => {
      callback(existingAccount);
    });

    await resolveAccountMapping({
      integrationId: 'test',
      manifest: SAMPLE_MANIFEST,
      account: SAMPLE_ACCOUNT,
      accountDisplayName: 'Test Card (4201)',
      buildAccountEntry,
    });

    expect(monarchApi.setAccountLogo).not.toHaveBeenCalled();
  });

  it('should handle logo set failure gracefully', async () => {
    accountService.getMonarchAccountMapping.mockReturnValue(null);
    accountService.getAccountData.mockReturnValue(null);

    const newAccount = { id: 'monarch-new', displayName: 'New Card', newlyCreated: true };
    showMonarchAccountSelectorWithCreate.mockImplementation((_accts, callback) => {
      callback(newAccount);
    });
    monarchApi.setAccountLogo.mockRejectedValue(new Error('Logo upload failed'));

    const result = await resolveAccountMapping({
      integrationId: 'test',
      manifest: SAMPLE_MANIFEST,
      account: SAMPLE_ACCOUNT,
      accountDisplayName: 'Test Card (4201)',
      buildAccountEntry,
    });

    // Should still return success — logo is non-fatal
    expect(result).toEqual({ monarchAccount: newAccount });
  });

  it('should pass manifest accountCreateDefaults to account selector', async () => {
    accountService.getMonarchAccountMapping.mockReturnValue(null);
    accountService.getAccountData.mockReturnValue(null);

    showMonarchAccountSelectorWithCreate.mockImplementation((_accts, callback) => {
      callback(null);
    });

    await resolveAccountMapping({
      integrationId: 'test',
      manifest: SAMPLE_MANIFEST,
      account: SAMPLE_ACCOUNT,
      accountDisplayName: 'Test Card (4201)',
      buildAccountEntry,
    });

    expect(showMonarchAccountSelectorWithCreate).toHaveBeenCalledWith(
      [],
      expect.any(Function),
      null,
      'credit',
      expect.objectContaining({
        defaultName: 'Test Card (4201)',
        defaultType: 'credit',
        defaultSubtype: 'credit_card',
        accountType: 'credit',
      }),
    );
  });

  it('should use account-specific creation defaults', async () => {
    accountService.getMonarchAccountMapping.mockReturnValue(null);
    accountService.getAccountData.mockReturnValue(null);
    showMonarchAccountSelectorWithCreate.mockImplementation((_accts, callback) => {
      callback(null);
    });

    const account = { ...SAMPLE_ACCOUNT, accountType: 'depository', category: 'EVERYDAY' };
    const manifest = {
      ...SAMPLE_MANIFEST,
      accountDefaultsForAccount: () => ({
        accountCreateDefaults: {
          defaultType: 'depository',
          defaultSubtype: 'checking',
          accountType: 'depository',
        },
        settings: { invertBalance: true },
      }),
    };

    await resolveAccountMapping({
      integrationId: 'test',
      manifest,
      account,
      accountDisplayName: 'Everyday Account',
      buildAccountEntry,
    });

    expect(showMonarchAccountSelectorWithCreate).toHaveBeenCalledWith(
      [],
      expect.any(Function),
      null,
      'depository',
      expect.objectContaining({
        defaultType: 'depository',
        defaultSubtype: 'checking',
        accountType: 'depository',
      }),
    );
  });

  it('should save account-specific setting defaults with a new mapping', async () => {
    accountService.getMonarchAccountMapping.mockReturnValue(null);
    accountService.getAccountData.mockReturnValue(null);
    showMonarchAccountSelectorWithCreate.mockImplementation((_accts, callback) => {
      callback({ id: 'monarch-deposit', displayName: 'Neo Everyday' });
    });

    const manifest = {
      ...SAMPLE_MANIFEST,
      accountDefaultsForAccount: () => ({
        settings: { invertBalance: true },
      }),
    };

    await resolveAccountMapping({
      integrationId: 'test',
      manifest,
      account: SAMPLE_ACCOUNT,
      accountDisplayName: 'Neo Everyday',
      buildAccountEntry,
    });

    expect(accountService.upsertAccount).toHaveBeenCalledWith('test', expect.objectContaining({
      invertBalance: true,
      monarchAccount: { id: 'monarch-deposit', displayName: 'Neo Everyday' },
    }));
  });

  it('should use buildAccountEntry hook for storage shape', async () => {
    accountService.getMonarchAccountMapping.mockReturnValue(null);
    accountService.getAccountData.mockReturnValue(null);

    const customBuildEntry = vi.fn((account) => ({
      id: account.accountId,
      custom: 'field',
    }));

    showMonarchAccountSelectorWithCreate.mockImplementation((_accts, callback) => {
      callback({ skipped: true });
    });

    await resolveAccountMapping({
      integrationId: 'test',
      manifest: SAMPLE_MANIFEST,
      account: SAMPLE_ACCOUNT,
      accountDisplayName: 'Test Card (4201)',
      buildAccountEntry: customBuildEntry,
    });

    expect(customBuildEntry).toHaveBeenCalledWith(SAMPLE_ACCOUNT);
    expect(accountService.upsertAccount).toHaveBeenCalledWith('test', expect.objectContaining({
      testAccount: { id: 'acc-123', custom: 'field' },
    }));
  });

  it('should persist isManual and manualInvestmentsTrackingMethod on the saved mapping', async () => {
    accountService.getMonarchAccountMapping.mockReturnValue(null);
    accountService.getAccountData.mockReturnValue(null);

    showMonarchAccountSelectorWithCreate.mockImplementation((_accts, callback) => {
      callback({
        id: 'monarch-rrsp',
        displayName: 'TD RRSP',
        isManual: true,
        manualInvestmentsTrackingMethod: null,
      });
    });

    await resolveAccountMapping({
      integrationId: 'tdwebbroker',
      manifest: SAMPLE_MANIFEST,
      account: SAMPLE_ACCOUNT,
      accountDisplayName: 'TD RRSP',
      buildAccountEntry,
    });

    expect(accountService.upsertAccount).toHaveBeenCalledWith('tdwebbroker', expect.objectContaining({
      monarchAccount: {
        id: 'monarch-rrsp',
        displayName: 'TD RRSP',
        isManual: true,
        manualInvestmentsTrackingMethod: null,
      },
    }));
  });
});

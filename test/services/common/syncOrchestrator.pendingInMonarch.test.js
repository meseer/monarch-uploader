/**
 * Tests for skipping pending transactions that Monarch already holds
 *
 * The dedup store can silently miss entries: Violentmonkey drops the writes of a
 * tab loaded before its service worker restarted. A
 * pending transaction whose ID is already on one of Monarch's pending rows must
 * not be uploaded again, and its ID is written back to the dedup store.
 *
 * As in syncOrchestrator.pendingTrust.test.js, the reconciliation module runs
 * for real apart from the Phase 1 Monarch fetch.
 */

import { syncAccount } from '../../../src/services/common/syncOrchestrator';

vi.mock('../../../src/core/utils', () => ({
  // Used by the dedup store's retention
  parseLocalDate: vi.fn((s) => {
    const [y, m, d] = s.split('-').map(Number);
    return new Date(y, m - 1, d);
  }),
  debugLog: vi.fn(),
  getTodayLocal: vi.fn(() => '2024-01-15'),
  getLastUpdateDate: vi.fn(() => '2024-01-10'),
  calculateFromDateWithLookback: vi.fn(() => '2024-01-01'),
  formatDaysAgoLocal: vi.fn(() => '2024-01-01'),
  computeExtendedFromDate: vi.fn((from) => from),
  formatDate: vi.fn((d) => d.toISOString().split('T')[0]),
}));

vi.mock('../../../src/api/monarch', () => ({
  default: {
    getTagByName: vi.fn(),
    getTransactionsList: vi.fn(),
    updateTransaction: vi.fn(() => Promise.resolve({})),
    setTransactionTags: vi.fn(() => Promise.resolve({})),
    deleteTransaction: vi.fn(() => Promise.resolve({})),
  },
}));

vi.mock('../../../src/core/state', () => ({ default: { setAccount: vi.fn() } }));

vi.mock('../../../src/core/integrationCapabilities', () => ({
  ACCOUNT_SETTINGS: {
    INCLUDE_PENDING_TRANSACTIONS: 'includePendingTransactions',
    CARDHOLDER_OWNER_MODE: 'cardholderOwnerMode',
    CARDHOLDER_TAG_MODE: 'cardholderTagMode',
  },
}));

vi.mock('../../../src/services/common/accountService', () => ({
  default: {
    getAccountData: vi.fn(() => ({
      includePendingTransactions: true,
      transactionRetentionDays: 91,
      uploadedTransactions: [],
    })),
    updateAccountInList: vi.fn(),
    incrementSyncCount: vi.fn(() => 1),
    isReadyForLegacyCleanup: vi.fn(() => false),
    cleanupLegacyStorage: vi.fn(),
  },
}));

vi.mock('../../../src/services/common/accountMappingResolver', () => ({
  resolveAccountMapping: vi.fn(),
}));
vi.mock('../../../src/services/common/creditLimitSync', () => ({ syncCreditLimit: vi.fn() }));
vi.mock('../../../src/services/common/balanceUpload', () => ({
  executeBalanceUploadStep: vi.fn(() => Promise.resolve({ success: true, message: '$0', monarchBalance: 0 })),
}));
vi.mock('../../../src/services/common/transactionUpload', () => ({
  uploadTransactionsAndSaveRefs: vi.fn(() => Promise.resolve(true)),
  formatTransactionUploadMessage: vi.fn(() => '1 settled uploaded'),
}));
vi.mock('../../../src/services/setup/accountTurn', () => ({ startAccountTurn: vi.fn(() => Promise.resolve(null)) }));
vi.mock('../../../src/services/common/deduplication', () => ({
  filterDuplicateSettledTransactions: vi.fn((i, a, txs) => ({ newTransactions: txs, duplicateCount: 0 })),
  filterDuplicatePendingTransactions: vi.fn((i, a, txs) => ({ newTransactions: txs, duplicateCount: 0 })),
}));

// Phase 1 is stubbed (it only talks to Monarch); everything else — Phase 2, the
// hash maps, the deletion decision — is the real implementation behind a spy.
vi.mock('../../../src/services/common/pendingReconciliation', async () => {
  const actual = await vi.importActual('../../../src/services/common/pendingReconciliation');
  return {
    ...actual,
    fetchMonarchPendingTransactions: vi.fn(),
    reconcileFetchedPendingTransactions: vi.fn(actual.reconcileFetchedPendingTransactions),
  };
});

vi.mock('../../../src/utils/csv', () => ({
  convertToCSV: vi.fn(() => 'Date,Merchant\n2024-01-15,Amazon'),
  MONARCH_CSV_COLUMNS: [
    'Date',
    'Merchant',
    'Category',
    'Account',
    'Original Statement',
    'Notes',
    'Amount',
    'Tags',
    'Owner',
  ],
  MONARCH_CSV_COLUMNS_WITHOUT_ID: ['Date', 'Merchant'],
  buildMonarchTags: vi.fn(() => ''),
  resolveNotesTransactionId: vi.fn(() => ''),
}));
vi.mock('../../../src/ui/components/progressDialog', () => ({ showProgressDialog: vi.fn() }));
vi.mock('../../../src/ui/components/datePicker', () => ({ showDatePickerWithOptionsPromise: vi.fn() }));
vi.mock('../../../src/ui/components/cardholderSelector', () => ({ showCardholderSelector: vi.fn() }));
vi.mock('../../../src/services/common/cardholders', () => ({
  syncCardholders: vi.fn(() => Promise.resolve({ cardholders: {}, shouldTag: false, shouldMapOwner: false })),
  applyCardholderFields: vi.fn((txs) => txs),
  collectOwnerAssignments: vi.fn(() => new Map()),
  getOwnerMode: vi.fn(() => 'off'),
}));

// ── Setup ───────────────────────────────────────────────────

import accountService from '../../../src/services/common/accountService';
import { startAccountTurn } from '../../../src/services/setup/accountTurn';
import { uploadTransactionsAndSaveRefs } from '../../../src/services/common/transactionUpload';
import { fetchMonarchPendingTransactions } from '../../../src/services/common/pendingReconciliation';
import * as cryptoModule from 'crypto';
import { generatePendingTransactionId } from '../../../src/core/transactionIds';

beforeAll(() => {
  if (typeof globalThis.crypto === 'undefined' || !globalThis.crypto.subtle) {
    const { webcrypto } = cryptoModule;
    globalThis.crypto = webcrypto;
  }
});

const TX_ID_PREFIX = 'test-tx';
const PENDING_TAG = { id: 'tag-pending', name: 'Pending' };

/** Pending at the source, and already uploaded to Monarch as a pending row */
const UPLOADED_PENDING_TX = { date: '2024-01-11', description: 'PARKING', amount: 1, merchant: 'Parking' };
/** Pending at the source, never uploaded */
const NEW_PENDING_TX = { date: '2024-01-14', description: 'COFFEE', amount: 4.5, merchant: 'Coffee' };

const getPendingIdFields = (tx) => [tx.date, tx.description, String(tx.amount)];

const createProgressDialog = () => ({
  initSteps: vi.fn(),
  updateStepStatus: vi.fn(),
  updateProgress: vi.fn(),
  updateBalanceChange: vi.fn(),
  onCancel: vi.fn(),
  hideCancel: vi.fn(),
  showSummary: vi.fn(),
});

const hooks = () => ({
  fetchTransactions: vi.fn(() =>
    Promise.resolve({
      settled: [],
      pending: [UPLOADED_PENDING_TX, NEW_PENDING_TX],
      metadata: null,
      sourceDataComplete: true,
    }),
  ),
  processTransactions: vi.fn((settled, pending) => ({
    settled,
    pending: pending.map((tx) => ({ ...tx, isPending: true, pendingId: tx.generatedId })),
  })),
  getSettledRefId: vi.fn((tx) => tx.referenceNumber),
  getPendingRefId: vi.fn((tx) => tx.pendingId || ''),
  resolveCategories: vi.fn((txs) => Promise.resolve(txs)),
  buildTransactionNotes: vi.fn((tx) => tx.pendingId || ''),
  getPendingIdFields: vi.fn(getPendingIdFields),
  getSettledAmount: vi.fn((tx) => -tx.amount),
});

const manifest = {
  id: 'test',
  displayName: 'Test',
  txIdPrefix: TX_ID_PREFIX,
  capabilities: { hasTransactions: true, hasCreditLimit: false, hasCardholders: false },
};

const run = async () =>
  syncAccount({
    integrationId: 'test',
    manifest,
    hooks: hooks(),
    api: { getBalance: vi.fn(() => Promise.resolve({ currentBalance: 0 })) },
    account: { accountId: 'acc-1' },
    accountDisplayName: 'Test Card',
    monarchAccount: { id: 'monarch-1' },
    fromDate: '2024-01-01',
    progressDialog: createProgressDialog(),
  });

const monarchPendingRow = (notes) => ({
  id: 'mtx-1',
  notes,
  amount: -1,
  date: '2024-01-11',
  tags: [PENDING_TAG],
  ownedByUser: null,
});

const uploadedPendingIds = () => uploadTransactionsAndSaveRefs.mock.calls[0][0].transactions.map((tx) => tx.pendingId);

const savedDedupIds = () =>
  accountService.updateAccountInList.mock.calls
    .map(([, , updates]) => updates.uploadedTransactions)
    .filter(Boolean)
    .flatMap((list) => list.map((ref) => ref.id));

let uploadedId;
let newId;

beforeAll(async () => {
  uploadedId = await generatePendingTransactionId(TX_ID_PREFIX, getPendingIdFields(UPLOADED_PENDING_TX));
  newId = await generatePendingTransactionId(TX_ID_PREFIX, getPendingIdFields(NEW_PENDING_TX));
});

beforeEach(() => {
  vi.clearAllMocks();
});

// ── Tests ───────────────────────────────────────────────────

describe('pending transactions already in Monarch', () => {
  it('skips a pending transaction whose ID is on a Monarch pending row, even if the dedup store lost it', async () => {
    fetchMonarchPendingTransactions.mockResolvedValue({
      pendingTag: PENDING_TAG,
      monarchPendingTransactions: [monarchPendingRow(uploadedId)],
      oldestPendingDate: '2024-01-11',
    });

    await run();

    expect(uploadedPendingIds()).toEqual([newId]);
  });

  it('writes the skipped ID back to the dedup store', async () => {
    fetchMonarchPendingTransactions.mockResolvedValue({
      pendingTag: PENDING_TAG,
      monarchPendingTransactions: [monarchPendingRow(`Paid at the meter\n${uploadedId}`)],
      oldestPendingDate: '2024-01-11',
    });

    await run();

    expect(savedDedupIds()).toContain(uploadedId);
    expect(accountService.updateAccountInList).toHaveBeenCalledWith('test', 'acc-1', {
      uploadedTransactions: expect.arrayContaining([
        expect.objectContaining({ id: uploadedId, date: '2024-01-11', merchant: 'Parking' }),
      ]),
    });
  });

  it('uploads every pending transaction when Monarch holds none of them', async () => {
    fetchMonarchPendingTransactions.mockResolvedValue({
      pendingTag: PENDING_TAG,
      monarchPendingTransactions: [],
      oldestPendingDate: null,
      noPendingTransactions: true,
    });

    await run();

    expect(uploadedPendingIds()).toEqual([uploadedId, newId]);
    expect(savedDedupIds()).not.toContain(uploadedId);
  });

  it('uploads normally when the Monarch pending fetch fails', async () => {
    fetchMonarchPendingTransactions.mockRejectedValue(new Error('Monarch unavailable'));

    await run();

    expect(uploadedPendingIds()).toEqual([uploadedId, newId]);
  });
});

describe('a turn shared with other browsers', () => {
  const turn = {
    recordUpload: vi.fn(),
    shareKnown: vi.fn(() => Promise.resolve()),
    finish: vi.fn(() => Promise.resolve()),
  };

  beforeEach(() => {
    fetchMonarchPendingTransactions.mockResolvedValue({ noPendingTag: true });
  });

  it('is held for the whole sync, and given to the upload', async () => {
    startAccountTurn.mockResolvedValueOnce(turn);
    await run();
    expect(startAccountTurn).toHaveBeenCalledWith('test', 'acc-1');
    expect(uploadTransactionsAndSaveRefs.mock.calls[0][0].turn).toBe(turn);
    expect(turn.finish).toHaveBeenCalledTimes(1);
  });

  it('is given back when the sync fails', async () => {
    startAccountTurn.mockResolvedValueOnce(turn);
    uploadTransactionsAndSaveRefs.mockRejectedValueOnce(new Error('refused'));
    expect(await run()).toMatchObject({ success: false });
    expect(turn.finish).toHaveBeenCalledTimes(1);
  });

  it('stops the sync before anything is read or uploaded when another browser has it', async () => {
    startAccountTurn.mockRejectedValueOnce(new Error('Another browser is syncing this account'));
    expect(await run()).toMatchObject({ success: false, message: 'Another browser is syncing this account' });
    expect(fetchMonarchPendingTransactions).not.toHaveBeenCalled();
    expect(uploadTransactionsAndSaveRefs).not.toHaveBeenCalled();
  });
});

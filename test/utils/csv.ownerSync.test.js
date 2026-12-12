/**
 * Tests for the CSV-side half of the owner sync feature
 *
 * Two things must be emitted for a row that needs a post-upload owner update:
 *
 *  1. the `pendingOwnerUpdate` marker tag — how the pass FINDS the row
 *  2. the `{prefix}:{hash}` id in the notes — how the pass IDENTIFIES the row
 *
 * Equally important is the negative case: a user who has not enabled owner
 * mapping must see byte-identical output to before the feature existed.
 *
 * Note on scope: the "no id" assertions below check the **Notes** column
 * specifically, not the whole CSV. The `Id` column carries the same hash by
 * design (Monarch's importer can match on it — see
 * docs/design/monarch-native-transaction-ids.md), so a whole-CSV substring check
 * would now conflate two separate mechanisms. What must stay unchanged for
 * users who have not opted in is the **notes**, which is what these assert.
 */

import {
  buildMonarchTags,
  convertMbnaTransactionsToMonarchCSV,
} from '../../src/utils/csv';

vi.mock('../../src/core/utils', () => ({
  debugLog: vi.fn(),
}));

vi.mock('../../src/mappers/merchant', () => ({
  applyMerchantMapping: vi.fn((m) => m || 'Unknown Merchant'),
}));

vi.mock('../../src/mappers/category', () => ({
  applyCategoryMapping: vi.fn((c) => c || 'Uncategorized'),
}));

const OWNER_ID = '162625044845828370';

/**
 * Parse a CSV into rows of field values.
 *
 * Must be quote-aware for BOTH commas and newlines: the Notes column legitimately
 * contains embedded newlines (FX details and the transaction id sit on their own
 * lines), so naively splitting on '\n' would tear a single row apart.
 */
const parseCsv = (csv) => {
  const rows = [];
  let values = [];
  let current = '';
  let inQuotes = false;

  for (let i = 0; i < csv.length; i += 1) {
    const ch = csv[i];

    if (ch === '"') {
      if (inQuotes && csv[i + 1] === '"') {
        current += '"';
        i += 1; // escaped quote
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === ',' && !inQuotes) {
      values.push(current);
      current = '';
    } else if (ch === '\n' && !inQuotes) {
      values.push(current);
      rows.push(values);
      values = [];
      current = '';
    } else {
      current += ch;
    }
  }

  values.push(current);
  rows.push(values);

  return { header: rows[0], rows: rows.slice(1) };
};

/** Read one named column out of a data row */
const field = (csv, rowIndex, columnName) => {
  const { header, rows } = parseCsv(csv);
  return rows[rowIndex][header.indexOf(columnName)];
};

describe('buildMonarchTags — owner marker', () => {
  it('emits no marker when no owner update is queued', () => {
    expect(buildMonarchTags({ isPending: false })).toBe('');
  });

  it('emits the marker when an owner update is queued', () => {
    expect(buildMonarchTags({ ownerSyncPending: true })).toBe('pendingOwnerUpdate');
  });

  it('emits both markers for a pending row that also needs an owner', () => {
    expect(buildMonarchTags({ isPending: true, ownerSyncPending: true }))
      .toBe('Pending,pendingOwnerUpdate');
  });

  it('keeps the cardholder tag alongside both markers', () => {
    expect(buildMonarchTags({
      isPending: true,
      ownerSyncPending: true,
      cardholderTag: 'Mykhailo Delegan',
    })).toBe('Pending,pendingOwnerUpdate,Mykhailo Delegan');
  });

  it('keeps currency and other extra tags alongside the markers', () => {
    expect(buildMonarchTags({ ownerSyncPending: true, extraTags: ['EUR'] }))
      .toBe('pendingOwnerUpdate,EUR');
  });

  it('does not duplicate the marker', () => {
    expect(buildMonarchTags({ ownerSyncPending: true, extraTags: ['pendingOwnerUpdate'] }))
      .toBe('pendingOwnerUpdate');
  });
});

describe('MBNA CSV — owner sync emission', () => {
  const mbnaTx = (overrides = {}) => ({
    date: '2026-05-05',
    merchant: 'Grocery Store',
    originalStatement: 'GROCERY STORE',
    amount: -42.10,
    referenceNumber: '00000406124000533681201',
    resolvedMonarchCategory: 'Groceries',
    txHashId: 'mbna-tx:abcdef0123456789',
    ...overrides,
  });

  it('emits no marker and no id when owner mapping is off', () => {
    const csv = convertMbnaTransactionsToMonarchCSV([mbnaTx()], 'MBNA Card');

    expect(field(csv, 0, 'Tags')).toBe('');
    expect(field(csv, 0, 'Notes')).toBe('');
  });

  it('emits the marker and the id for an owned settled row', () => {
    const csv = convertMbnaTransactionsToMonarchCSV(
      [mbnaTx({ cardholderOwnerUserId: OWNER_ID })],
      'MBNA Card',
    );

    expect(field(csv, 0, 'Tags')).toBe('pendingOwnerUpdate');
    expect(field(csv, 0, 'Notes')).toBe('mbna-tx:abcdef0123456789');
  });

  it('emits both markers for an owned pending row', () => {
    const csv = convertMbnaTransactionsToMonarchCSV(
      [mbnaTx({ isPending: true, pendingId: 'mbna-tx:abcdef0123456789', cardholderOwnerUserId: OWNER_ID })],
      'MBNA Card',
    );

    expect(field(csv, 0, 'Tags')).toBe('Pending,pendingOwnerUpdate');
  });

  it('emits no marker for a Shared cardholder', () => {
    const csv = convertMbnaTransactionsToMonarchCSV(
      [mbnaTx({ cardholderOwner: 'Shared', cardholderOwnerUserId: null })],
      'MBNA Card',
    );

    expect(field(csv, 0, 'Tags')).toBe('');
  });
});
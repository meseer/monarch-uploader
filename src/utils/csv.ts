/**
 * CSV Conversion Utilities
 * Handles conversion of data to CSV format
 */

import { debugLog } from '../core/utils';
import {
  STORAGE,
  MARKER_TAGS,
  MONARCH_CSV_FIELD_KEYS,
  MONARCH_CSV_OWNER_FIELD_KEY,
  MONARCH_CSV_ID_FIELD_KEY,
} from '../core/config';
// The notes-id rule lives with the retention rule it mirrors so the two halves
// of the marker-tag invariant cannot drift apart.
import { resolveNotesTransactionId } from '../core/markerTags';
// The Id column carries the same string as the notes id; one module owns the rule.
import { resolveMonarchTransactionId } from '../core/transactionIds';
import { browserStorage } from '../core/storageAdapter';

// ============================================================================
// Types
// ============================================================================

/** A generic row for CSV conversion */
type CSVRow = Record<string, string | number | null | undefined>;

/** Inputs for building the Monarch `Tags` column value */
export interface MonarchTagInputs {
  /** Adds the "Pending" tag, required for pending reconciliation */
  isPending?: boolean;
  /** Cardholder label (see services/common/cardholders) */
  cardholderTag?: string | null;
  /**
   * Adds the "pendingOwnerUpdate" marker tag, which queues this row for the
   * post-upload owner sync pass (see services/common/ownerSync).
   */
  ownerSyncPending?: boolean;
  /** Any additional tags, e.g. a foreign currency code */
  extraTags?: Array<string | null | undefined>;
}

/** Options for MBNA CSV conversion */
interface MbnaCSVOptions {
  storeTransactionDetailsInNotes?: boolean;
}

/** MBNA transaction shape */
interface MbnaTransaction {
  date?: string;
  merchant?: string;
  originalStatement?: string;
  amount?: number;
  referenceNumber?: string;
  isPending?: boolean;
  pendingId?: string;
  /** Stable hash id present on settled rows too, for post-upload correlation */
  txHashId?: string | null;
  resolvedMonarchCategory?: string | null;
  autoCategory?: string | null;
  /** Monarch household member name — informational only (see MONARCH_CSV_COLUMNS) */
  cardholderOwner?: string | null;
  /** Cardholder label for the Tags column */
  cardholderTag?: string | null;
  /** Monarch user id to assign after upload; presence queues the owner marker */
  cardholderOwnerUserId?: string | null;
  [key: string]: unknown;
}

// ============================================================================
// Core CSV Functions
// ============================================================================

/**
 * Escape a CSV field value
 */
function escapeCSVField(value: string | number | null | undefined): string {
  if (value === null || value === undefined) {
    return '';
  }

  const stringValue = String(value);

  // Check if escaping is needed
  if (
    stringValue.includes(',') ||
    stringValue.includes('"') ||
    stringValue.includes('\n') ||
    stringValue.includes('\r')
  ) {
    // Escape double quotes by doubling them
    const escaped = stringValue.replace(/"/g, '""');
    return `"${escaped}"`;
  }

  return stringValue;
}

/**
 * Convert an array of objects to CSV string
 */
export function convertToCSV(data: CSVRow[], columns: string[] | null = null): string {
  if (!data || !Array.isArray(data) || data.length === 0) {
    debugLog('No data to convert to CSV');
    return '';
  }

  // Determine columns from first object if not provided
  const columnNames = columns || Object.keys(data[0]);

  // Create header row
  const headerRow = columnNames.map(escapeCSVField).join(',');

  // Create data rows
  const dataRows = data.map((row) =>
    columnNames
      .map((col) => {
        const value = row[col];
        return escapeCSVField(value);
      })
      .join(','),
  );

  // Combine header and data rows
  const csvContent = [headerRow, ...dataRows].join('\n');

  debugLog('CSV generated:', {
    rows: data.length,
    columns: columnNames.length,
    sizeBytes: csvContent.length,
  });

  return csvContent;
}

// ============================================================================
// Institution-Specific CSV Converters
// ============================================================================

/**
 * Monarch CSV column order.
 *
 * `Owner` is **never read by Monarch** — its importer has no owner column and
 * rejects any attempt to map one (see `MONARCH_CSV_OWNER_FIELD_KEY`). The
 * column is retained purely so a human inspecting the generated CSV can see the
 * intended owner; the value is actually applied after upload by
 * `services/common/ownerSync`.
 *
 * Exported so `syncOrchestrator` reuses this single definition rather than
 * duplicating the column list.
 */
export const MONARCH_CSV_COLUMNS = [
  'Date',
  'Merchant',
  'Category',
  'Account',
  'Original Statement',
  'Notes',
  'Amount',
  'Tags',
  'Owner',
  'Id',
];

/**
 * Column order for integrations that have no stable per-transaction id.
 *
 * Questrade, for one, has nothing to put in `Id`. Emitting the column with an empty value
 * would hand Monarch a blank match key on every row — behaviour we have not
 * verified — so the column is omitted entirely instead. Because the
 * `columnMapping` is derived from the uploaded CSV's own header row, omitting
 * the column also omits it from the mapping, with no index drift.
 */
export const MONARCH_CSV_COLUMNS_WITHOUT_ID = MONARCH_CSV_COLUMNS.filter((column) => column !== 'Id');

/**
 * Read a `columnMapping` key that can be overridden at runtime.
 *
 * The override exists so a key can be changed or a column dropped entirely
 * without a rebuild — which matters because Monarch validates keys strictly
 * (an invalid key fails the whole upload) and its accepted names are only
 * partially documented.
 *
 * Storage failures fall back to the compiled-in default rather than throwing,
 * since a broken override must not be able to break every upload.
 *
 * @param defaultKey - Compiled-in key
 * @param storageKey - GM storage key holding the override
 * @param label - Column name, for logging
 * @returns The key to use ('' means "omit this column")
 */
function resolveOverridableFieldKey(defaultKey: string, storageKey: string, label: string): string {
  try {
    const override = browserStorage.get(storageKey, undefined) as string | undefined;
    if (override !== undefined) {
      return override;
    }
  } catch (error) {
    debugLog(`Could not read ${label} column key override, using default:`, error);
  }

  return defaultKey;
}

/**
 * Extract the column headers from a CSV string's first line.
 *
 * @param csvData - Full CSV content
 * @returns Header column names, or null when the header cannot be read
 */
export function extractCSVHeaderColumns(csvData: string | null | undefined): string[] | null {
  if (!csvData || typeof csvData !== 'string') return null;

  const headerLine = csvData.split('\n')[0];
  if (!headerLine || headerLine.trim() === '') return null;

  const parsed = parseCSV(headerLine, false) as string[][];
  const columns = parsed[0];

  return columns && columns.length > 0 ? columns.map((c) => c.trim()) : null;
}

/**
 * Build the `columnMapping` payload for Monarch's statement parser.
 *
 * Monarch reads ONLY the columns named in this mapping — an unmapped column is
 * silently ignored rather than rejected — and the mapping is **index-based**, so
 * it must describe the columns of the CSV actually being uploaded.
 *
 * That is why `columns` is a parameter. Not every CSV uses
 * `MONARCH_CSV_COLUMNS`: `integrations/mbna/.../csvFormatter` emits its own shorter column list, so a
 * mapping derived from the canonical list would point at indices that file does
 * not have. Passing the uploaded CSV's own header row makes that class of drift
 * impossible instead of merely unlikely.
 *
 * Owner and Id are resolved separately because their keys are overridable at
 * runtime:
 *
 *   GM_setValue('monarch_csv_owner_key', 'owner')   // try a different key
 *   GM_setValue('monarch_csv_id_key', '')           // stop sending Id entirely
 *
 * @param columns - Columns of the CSV being uploaded (defaults to the canonical list)
 * @returns JSON string of {monarchFieldName: columnIndex}
 */
export function buildMonarchColumnMapping(columns: string[] = MONARCH_CSV_COLUMNS): string {
  const csvColumns = columns && columns.length > 0 ? columns : MONARCH_CSV_COLUMNS;
  const mapping: Record<string, number> = {};

  csvColumns.forEach((column, index) => {
    const fieldKey = MONARCH_CSV_FIELD_KEYS[column];
    if (fieldKey) {
      mapping[fieldKey] = index;
    }
  });

  // Columns whose key is resolved at runtime rather than from the static map.
  const overridableColumns = [
    { column: 'Owner', defaultKey: MONARCH_CSV_OWNER_FIELD_KEY, storageKey: STORAGE.MONARCH_CSV_OWNER_KEY },
    { column: 'Id', defaultKey: MONARCH_CSV_ID_FIELD_KEY, storageKey: STORAGE.MONARCH_CSV_ID_KEY },
  ];

  overridableColumns.forEach(({ column, defaultKey, storageKey }) => {
    const index = csvColumns.indexOf(column);
    if (index === -1) return;

    const fieldKey = resolveOverridableFieldKey(defaultKey, storageKey, column);

    // An empty key intentionally omits the column from the mapping.
    if (fieldKey) {
      mapping[fieldKey] = index;
    } else {
      debugLog(`${column} column key is empty — omitting ${column} from columnMapping`);
    }
  });

  return JSON.stringify(mapping);
}

/**
 * Build the Monarch `Tags` column value.
 *
 * Monarch's CSV importer reads multiple tags as a comma-separated list within
 * the quoted Tags field; `escapeCSVField` adds the quoting. Empty/duplicate
 * values are dropped so callers can pass optional values unconditionally.
 *
 * Note on reconciliation: `computeSettledTagIds` removes only the "Pending"
 * tag when a transaction settles, so cardholder and currency tags survive the
 * pending → settled transition without any extra work.
 *
 * `ownerSyncPending` adds the `pendingOwnerUpdate` marker, which is how the
 * post-upload owner pass finds these rows again (the CSV upload returns no
 * per-transaction ids, and no statement-id filter exists on the transaction
 * query, so a tag is the only available correlation handle).
 *
 * @returns Comma-separated tag list (empty string when there are no tags)
 */
export function buildMonarchTags({
  isPending = false,
  cardholderTag = null,
  ownerSyncPending = false,
  extraTags = [],
}: MonarchTagInputs = {}): string {
  const tags: string[] = [];

  if (isPending) {
    tags.push(MARKER_TAGS.PENDING);
  }

  if (ownerSyncPending) {
    tags.push(MARKER_TAGS.PENDING_OWNER_UPDATE);
  }

  if (cardholderTag) {
    tags.push(cardholderTag);
  }

  extraTags.forEach((tag) => {
    if (tag) tags.push(tag);
  });

  // De-duplicate while preserving order
  return [...new Set(tags)].join(',');
}

/**
 * Convert MBNA transactions to Monarch CSV format
 *
 * Supports both settled and pending transactions:
 * - Settled transactions: standard CSV row with no tags
 * - Pending transactions: "Pending" tag and generated hash ID in notes (for reconciliation)
 */
export function convertMbnaTransactionsToMonarchCSV(
  transactions: MbnaTransaction[],
  accountName: string,
  options: MbnaCSVOptions = {},
): string {
  if (!transactions || transactions.length === 0) {
    return '';
  }

  const { storeTransactionDetailsInNotes = false } = options;

  // Transform transactions to Monarch format
  const monarchRows: CSVRow[] = transactions.map((transaction) => {
    const isPending = transaction.isPending === true;

    // Build notes field
    const notesParts: string[] = [];

    // Include reference number if setting is enabled (for settled transactions)
    if (storeTransactionDetailsInNotes && !isPending && transaction.referenceNumber) {
      notesParts.push(transaction.referenceNumber);
    }

    // Pending rows always carry their hash for reconciliation; settled rows
    // carry it only when they still need a post-upload owner update.
    const ownerSyncPending = Boolean(transaction.cardholderOwnerUserId);
    const notesTxId = resolveNotesTransactionId({
      isPending,
      pendingId: transaction.pendingId,
      txHashId: transaction.txHashId,
      ownerSyncPending,
    });
    if (notesTxId) {
      notesParts.push(notesTxId);
    }

    const notes = notesParts.join('\n');

    // Use resolved category, auto-category, or default to Uncategorized
    const category = transaction.resolvedMonarchCategory ?? transaction.autoCategory ?? 'Uncategorized';

    return {
      Date: transaction.date || '',
      Merchant: transaction.merchant || '',
      Category: category,
      Account: accountName,
      'Original Statement': transaction.originalStatement || '',
      Notes: notes,
      // Amount signs already inverted in transaction processing (MBNA charge → negative, payment → positive)
      Amount: transaction.amount || 0,
      Tags: buildMonarchTags({ isPending, cardholderTag: transaction.cardholderTag, ownerSyncPending }),
      Owner: transaction.cardholderOwner || '',
      Id: resolveMonarchTransactionId({
        txHashId: transaction.txHashId,
        pendingId: transaction.pendingId,
      }),
    };
  });

  debugLog('Transformed MBNA transactions for CSV:', {
    originalCount: transactions.length,
    transformedCount: monarchRows.length,
    pendingCount: transactions.filter((t) => t.isPending).length,
    autoCategorizedCount: transactions.filter((t) => t.autoCategory).length,
    sample: monarchRows[0],
  });

  return convertToCSV(monarchRows, MONARCH_CSV_COLUMNS);
}

// ============================================================================
// CSV Parser
// ============================================================================

/**
 * Parse CSV string to array of objects
 */
export function parseCSV(csvString: string, hasHeader: boolean = true): Record<string, string>[] | string[][] {
  if (!csvString) {
    return [];
  }

  const lines = csvString.split('\n').filter((line) => line.trim());
  if (lines.length === 0) {
    return [];
  }

  // Simple CSV parser (doesn't handle all edge cases)
  const parseRow = (row: string): string[] => {
    const result: string[] = [];
    let current = '';
    let inQuotes = false;

    for (let i = 0; i < row.length; i += 1) {
      const char = row[i];

      if (char === '"') {
        if (inQuotes && row[i + 1] === '"') {
          current += '"';
          i += 1; // Skip next quote
        } else {
          inQuotes = !inQuotes;
        }
      } else if (char === ',' && !inQuotes) {
        result.push(current);
        current = '';
      } else {
        current += char;
      }
    }

    result.push(current);
    return result;
  };

  const rows = lines.map(parseRow);

  if (!hasHeader) {
    return rows;
  }

  // Convert to objects using header
  const header = rows[0];
  const dataRows = rows.slice(1);

  return dataRows.map((row) => {
    const obj: Record<string, string> = {};
    header.forEach((col, index) => {
      obj[col] = row[index] || '';
    });
    return obj;
  });
}

export default {
  convertToCSV,
  buildMonarchTags,
  buildMonarchColumnMapping,
  extractCSVHeaderColumns,
  parseCSV,
  escapeCSVField,
};

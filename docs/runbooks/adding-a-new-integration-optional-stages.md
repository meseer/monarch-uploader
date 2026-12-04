# Adding a New Integration — Optional Stages

> **Status:** Active  
> **Updated:** 2026-12-04  
> **Author:** @meseer  
> **Note:** Stages 7–9 of [Adding a New Integration](adding-a-new-integration.md), split out to keep the runbook readable. Do Stages 0–6 first.  

---

## Stage 7 — Balance reconstruction *(optional)*

**Goal:** On first sync, the date picker suggests the earliest available date, and historical daily balance values upload to populate Monarch's balance history chart.

Skip this stage if the institution does not provide historical statement closing balances.

### 7.1 Enable the capability

```js
capabilities: { hasBalanceReconstruction: true },
```

### 7.2 Create `source/balanceReconstruction.js`

```js
/**
 * Reconstruct daily balance history from statement closing balances.
 *
 * @param {Object} params
 * @param {number} params.currentBalance - Current account balance
 * @param {Array} params.statements - Array of { closingDate: string, statementBalance: number }
 * @param {Array} params.currentCycleSettled - Current cycle settled transactions (used for intra-cycle reconstruction)
 * @param {string} params.startDate - Earliest date to include (YYYY-MM-DD)
 * @returns {Array<{date: string, amount: number}>}
 */
export function buildBalanceHistory({ currentBalance, statements, currentCycleSettled = [], startDate }) {
  const entries = [];

  entries.push({ date: new Date().toISOString().split('T')[0], amount: currentBalance });

  for (const stmt of (statements || [])) {
    if (!stmt.closingDate || stmt.statementBalance == null) continue;
    if (startDate && stmt.closingDate < startDate) continue;
    entries.push({ date: stmt.closingDate, amount: stmt.statementBalance });
  }

  return entries.sort((a, b) => b.date.localeCompare(a.date));
}
```

See `src/integrations/mbna/source/balanceReconstruction.js` for the full MBNA implementation, which handles intra-cycle reconstruction from individual transactions.

### 7.3 Create `sinks/monarch/balanceFormatter.js`

Credit card balances are liabilities — Monarch stores them as negative:

```js
/**
 * Negate balance history for credit card liability convention.
 * For debit/investment accounts, return as-is (no negation needed).
 */
export function formatBalanceHistoryForMonarch(history) {
  return history.map((entry) => ({ date: entry.date, amount: -entry.amount }));
}
```

### 7.4 Implement balance history syncHooks

Add to `sinks/monarch/syncHooks.js`:

```js
import { buildBalanceHistory } from '../../source/balanceReconstruction';
import { formatBalanceHistoryForMonarch } from './balanceFormatter';

// In syncHooks object:
buildBalanceHistory({ currentBalance, metadata, fromDate, invertBalance }) {
  const rawHistory = buildBalanceHistory({
    currentBalance,
    statements: metadata.statements || [],
    currentCycleSettled: metadata.currentCycle?.settled || [],
    startDate: fromDate,
  });

  if (!rawHistory || rawHistory.length === 0) return null;

  // If invertBalance is on, the user wants to flip the sign (asset vs liability).
  return invertBalance ? rawHistory : formatBalanceHistoryForMonarch(rawHistory);
},

async suggestStartDate(api, accountId) {
  try {
    const closingDates = await api.getClosingDates(accountId); // sorted newest first
    if (closingDates.length > 0) {
      const oldest = closingDates[closingDates.length - 1];
      const d = new Date(`${oldest}T00:00:00`);
      d.setDate(d.getDate() - 30);
      const suggestedDate = d.toISOString().split('T')[0];
      return { date: suggestedDate, description: '30 days before oldest statement' };
    }
  } catch (e) {
    // Fall through to default
  }
  return null;
},
```

Also update `fetchTransactions` to return statement data in `metadata`:

```js
async fetchTransactions(api, accountId, fromDate, { onProgress }) {
  onProgress('Fetching transactions...');
  const result = await api.getTransactions(accountId, fromDate, {
    onProgress: (current, total) => onProgress(`Loading statement ${current}/${total}...`),
  });
  return {
    settled: result.allSettled,
    pending: result.allPending,
    metadata: {
      statements: result.statements || [],
      currentCycle: result.currentCycle || null,
    },
  };
},
```

### 7.5 Hook parameters and the cash-flow pattern

`buildBalanceHistory` also receives:

- `firstSync` — true on the account's first sync.
- `previousBalance` — `{ date, amount }`: the balance the previous sync uploaded, in the source's own sign (not adjusted by `invertBalance`), or `null` on the first sync and for accounts synced before the date was recorded. The orchestrator saves `lastSyncBalance` and `lastSyncBalanceDate` after every balance upload.
- `today` — injectable for tests.

On later syncs the orchestrator always calls the hook (when it exists and `metadata` is set), so return at least today's real balance: an empty result uploads no balance at all.

**When there is no balance history source** (iA), reconstruct from cash flows only — never invent market value. The first sync starts at 0 on the start date; later syncs start the day after `previousBalance.date` from `previousBalance.amount`, so the real value recorded then is never overwritten. Each day adds contributions and subtracts withdrawals (and fees); fund buys and sells inside the account are ignored, since they would double count. The last entry is today's real balance. See `src/integrations/ia/sinks/monarch/balanceHistory.ts`.

### ✅ Milestone 7 validation

1. Clear stored accounts so the integration treats this as a first sync
2. Click upload — the date picker should appear with a suggested date
3. Accept the suggestion and upload
4. In Monarch, the account's balance history chart should show historical values
5. For credit cards, balances should be negative (liability convention)
6. On subsequent syncs (not first sync), the date picker should show the normal lookback-period default, not the "suggest earliest" dialog

---

## Stage 8 — Pending transaction support *(optional)*

**Goal:** Pending (unposted) transactions upload to Monarch tagged as "Pending". When they settle on the next sync, the pending version is removed and the settled version is uploaded without duplication.

Skip this stage if the institution does not return pending transactions, or if pending transactions lack stable identifying data for hashing.

### 8.1 Update the manifest

```js
// Add txIdPrefix — required for pending transaction ID generation
txIdPrefix: 'mybank-tx',  // ← ADD (format: '{id}-tx')

settings: [
  // ... existing settings ...
  { key: 'includePendingTransactions', default: true },  // ← ADD
],
```

`txIdPrefix` is combined with a SHA-256 hash of stable transaction fields to create a deterministic ID like `mybank-tx:a1b2c3d4e5f67890`. This ID is stored in the Monarch transaction notes and used by the reconciliation service to match pending→settled transitions.

### 8.2 Implement `getPendingIdFields` in syncHooks

This hook returns the ordered field values that get hashed into the pending transaction ID. Choose fields that are:
- **Stable**: the same values every time the pending transaction is fetched
- **Unique enough**: combination distinguishes this pending transaction from others on the same day
- **Available before settlement**: all fields must be present while the transaction is still pending

```js
getPendingIdFields(tx) {
  // Strip any variable suffix from the description for stable hashing.
  // e.g., "Amazon.ca*RA6HH70U3 TORONTO ON" → "Amazon.ca"
  let sanitizedDesc = (tx.description || '').trim();
  const asteriskIdx = sanitizedDesc.indexOf('*');
  if (asteriskIdx > 0) sanitizedDesc = sanitizedDesc.substring(0, asteriskIdx).trim();

  return [
    tx.transactionDate || '',  // date the transaction occurred
    sanitizedDesc,             // sanitized merchant description
    String(tx.amount || 0),    // amount (as string)
    tx.endingIn || '',         // card last 4 (if available, adds uniqueness for multi-card accounts)
  ];
},
```

### 8.3 Implement `getSettledAmount` in syncHooks

Required for pending reconciliation — used to match a settled transaction's amount against what was stored for the pending version:

```js
getSettledAmount(settledTx) {
  // Return the Monarch-normalized amount for a raw settled transaction.
  // Must use the same sign convention as processTransactions.
  const rawAmount = parseFloat(settledTx.amount) || 0;
  return -rawAmount; // negate: institution positive = charge → Monarch negative
},
```

### 8.4 Return pending transactions from the API

Update `getTransactions()` to include pending transactions:

```js
async getTransactions(accountId, startDate, { onProgress } = {}) {
  const [settledData, pendingData] = await Promise.all([
    mybankGet(`/accounts/${accountId}/transactions?from=${startDate}`),
    mybankGet(`/accounts/${accountId}/pending-transactions`),
  ]);
  return {
    allSettled: settledData.transactions || [],
    allPending: pendingData.pendingTransactions || [],
  };
},
```

### 8.5 Generate pending IDs in `processTransactions`

Update `processMybankTransactions` in `transactions.js` to generate pending IDs:

```js
import { generatePendingTransactionId } from './pendingTransactions';

function processOne(tx, isPending = false) {
  const pendingId = isPending
    ? generatePendingTransactionId('mybank-tx', syncHooks.getPendingIdFields(tx))
    : null;

  return {
    date: tx.transactionDate || tx.postedDate || '',
    merchant: applyMerchantMapping(tx.description || ''),
    originalStatement: tx.description || '',
    amount: -(tx.amount || 0),
    referenceNumber: tx.referenceNumber || '',
    isPending,
    pendingId,
    autoCategory: applyAutoCategory(tx.description || ''),
  };
}
```

### 8.6 Update `getPendingRefId` and `buildTransactionNotes`

```js
getPendingRefId(tx) {
  return tx.pendingId;
},

buildTransactionNotes(tx, { storeTransactionDetailsInNotes = false } = {}) {
  const parts = [];
  // Always include pendingId for pending transactions (needed for reconciliation)
  if (tx.isPending && tx.pendingId) {
    parts.push(tx.pendingId);
  }
  if (storeTransactionDetailsInNotes && !tx.isPending && tx.referenceNumber) {
    parts.push(`Ref: ${tx.referenceNumber}`);
  }
  return parts.join('\n');
},
```

### 8.7 Create `sinks/monarch/pendingTransactions.js`

This module provides the `generatePendingTransactionId` utility (the orchestrator's reconciliation service also uses this internally, but you need it available in your sink for `processTransactions`):

```js
import { createHash } from '../../../../../core/utils'; // or use a local SHA-256 impl

/**
 * Generate a deterministic pending transaction ID.
 *
 * @param {string} prefix - Integration prefix (e.g., 'mybank-tx')
 * @param {Array<string>} fields - Ordered field values to hash
 * @returns {string} ID in format 'mybank-tx:a1b2c3d4e5f67890'
 */
export function generatePendingTransactionId(prefix, fields) {
  const input = fields.join('|');
  // SHA-256, first 16 hex chars
  const hash = Array.from(
    new Uint8Array(
      crypto.subtle
        ? new TextEncoder().encode(input)
        : []
    )
  ).map((b) => b.toString(16).padStart(2, '0')).join('').slice(0, 16) || input.slice(0, 16);
  return `${prefix}:${hash}`;
}
```

In practice, re-use the existing `generatePendingTransactionId` from the common reconciliation service rather than reimplementing it. Check how MBNA imports it from the common service in `src/services/common/pendingReconciliation.js`.

### ✅ Milestone 8 validation

1. Navigate to the institution site when there are pending transactions on the account
2. Run an upload — pending transactions appear in Monarch tagged "Pending"
3. Wait for one or more pending transactions to settle (or simulate by checking the next day)
4. Run another upload — the pending transaction should disappear and the settled version should appear
5. No duplicate transactions appear
6. Check that pending transaction notes contain the generated hash ID (e.g., `mybank-tx:a1b2c3d4`)

---

## Stage 9 — Category mappings *(optional)*

**Goal:** A category mapping UI appears in the integration's settings tab. When users map institution categories to Monarch categories, subsequent uploads apply those mappings automatically.

Skip this stage if the institution does not provide per-transaction category data.

### 9.1 Update the manifest

```js
configSchema: {
  hasCategoryMappings: true,  // ← enable
},
capabilities: {
  hasCategorization: true,    // ← enable
},
categoryConfig: {
  sourceLabel: 'Bank Category',  // ← ADD: label shown in mapping UI
},
settings: [
  // ... existing settings ...
  { key: 'skipCategorization', default: false },  // ← ADD
],
```

### 9.2 Include category data in transaction processing

Update `processMybankTransactions` to pass through the institution's category:

```js
function processOne(tx, isPending = false) {
  return {
    // ... existing fields ...
    institutionCategory: tx.category || tx.merchantCategory || null, // raw bank category
    autoCategory: applyAutoCategory(tx.description || ''),
  };
}
```

### 9.3 Use category mappings in `resolveCategories`

The `resolveCategoriesForIntegration` function in the common service handles:
1. Auto-categorized transactions (keep their `autoCategory`)
2. Stored merchant→Monarch mappings (apply from stored config)
3. High-confidence similarity matching (auto-apply)
4. Manual prompts for unresolved merchants (show dialog to user)
5. `skipCategorization` per-account setting (skip dialog if enabled)

Your `resolveCategories` hook already calls this function (set up in Stage 6). The category mapping UI appears automatically in the settings tab once `hasCategorization: true` and `configSchema.hasCategoryMappings: true`.

### ✅ Milestone 9 validation

1. Open the settings modal → "My Bank" tab — a "Category Mappings" section should appear
2. Run an upload with transactions that have institution categories
3. For unrecognized categories, a mapping dialog should appear
4. Map a category to a Monarch category and save
5. Run the upload again — the mapped category is applied automatically without prompting

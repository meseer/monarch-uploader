# Adding a New Integration — Optional Stages

> **Status:** Active  
> **Updated:** 2026-12-31  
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

// In the source, `source/accountSource.ts`:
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

Also return the statement data in the `metadata` of the source's `rows()`, cut to the same days:

```js
rows(from) {
  const { allSettled, allPending, statements, currentCycle } = list();
  return {
    settled: allSettled.filter((tx) => tx.transactionDate >= from),
    pending: allPending,
    metadata: { statements: statementsFrom(statements, from), currentCycle },
  };
},
```

When the institution has the history itself, give the source a `balanceHistory(from)` instead, and no hook is needed. When only the Monarch sink knows where a rebuilt history starts, use the hook `rebuildBalances` (Wealthsimple's credit cards).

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

**Goal:** Pending (authorized, not yet settled) transactions upload to Monarch tagged "Pending". When one settles, a later sync updates **that same Monarch row** in place: the Pending tag and the ID in its notes are removed, the amount is corrected if it changed, and the user's edits (category, notes, splits) are kept. A pending transaction that disappears without settling (cancelled) is deleted from Monarch.

Pending support is only as good as the matching between a pending transaction and its settled version. Spend most of this stage on discovery (8.1) and on testing with real transactions (8.6); the code is small.

### 8.1 Discover the lifecycle and the matching key

A purchase can look different at every stage, and stages can overlap. Seen so far:

- **More than two stages.** PC Financial has three: pending (`/authorized-transactions`), freshly posted (no stable transaction number yet, type `UNCATEGORIZED`, time reduced to a date) and settled (stable number, real time). IDs, timestamps and types change between them.
- **Both lists at once.** Rogers Bank shows a freshly settled transaction in pending and settled together for a while. The orchestrator drops a pending transaction whose ID equals a settled one's, so this is harmless *if the IDs match*.
- **No shared ID.** Pending transactions often carry no ID at all (MBNA's `referenceNumber` is `TEMP`; Rogers has neither `activityId` nor `referenceNumber`), or an ID the settled version doesn't keep. Then the key is built from identifying fields: a shared authorization code if there is one (PC Financial), otherwise date, amount, merchant and card (MBNA, Rogers).
- **Amounts change.** Tips, fuel pre-authorizations and foreign exchange change the amount at settlement. Leave the amount out of the key when something better identifies the transaction; for foreign purchases use the original foreign amount and currency, which don't change (Rogers).
- **Dates are written in different time zones per stage.** Rogers reports the pending date in Eastern time and the settled date in the user's local time, one day apart for late-evening purchases (it reads the full pending timestamp from a base64-encoded `activityId`). PC Financial writes the authorization time with an Eastern offset while pending, as a date-only Eastern midnight just after posting, and in UTC once settled. See [Time zones](#time-zones).

Discovery can't be done in one sitting: follow real purchases through **every** stage over several days, and at each stage record which fields are present and how dates and amounts are written (anonymized, in the plan doc). Don't settle the key until you have seen at least one purchase settle.

**An imperfect key can be acceptable.** A key built from date, amount and merchant can't tell apart two identical purchases at the same store on the same day: they show up as a single pending transaction, then settle as two. Nothing is lost after settlement (both settled transactions upload), so this is a known, accepted limitation (Rogers, MBNA). What is *not* acceptable is a key that differs between a purchase's pending and settled versions: reconciliation then deletes the Monarch row as cancelled, taking the user's edits with it, and uploads the settled version as new.

#### Time zones

Time zones are the most common source of mismatches. For every date field, in every stage, find out:

- Is it a full timestamp or a date? With which offset: `Z`, the institution's zone (often Eastern), the user's zone, or the merchant's?
- Does a date-only value come from the full time in some zone, or from somewhere else (for example the merchant's local date)?

Rules:

- Derive dates from the **full timestamp** wherever one exists, never from a date-only value when a full time is available.
- Key on a date computed the same way for every stage. When a stage only has a date whose zone is uncertain, tolerate a one-day difference: PC Financial tries the transaction's own date, then the day before and after, and adopts the one whose ID was already uploaded (`sinks/monarch/pendingMatching.ts`).
- The Monarch row's date is the user's local date of the full timestamp. Converting a date-only midnight to local time moves it a day back for users west of that zone; keep its date as written.
- Test with late-evening purchases (after 7 pm Eastern is already the next day in UTC; 9 pm Pacific is the next day in Eastern time).

### 8.2 Update the manifest

```js
txIdPrefix: 'mybank-tx',  // format: '{id}-tx'

settings: [
  // ... existing settings ...
  { key: 'includePendingTransactions', default: true },
],
```

The orchestrator hashes the fields from `getPendingIdFields` into an ID like `mybank-tx:a1b2c3d4e5f67890`. It is written into the pending row's notes and the dedup store, and reconciliation finds the row by it. **Once released, the key's inputs are frozen**: changing them orphans the IDs already in users' Monarch notes, and an orphaned pending row is deleted as cancelled.

### 8.3 Return pending transactions from `rows()`

Return raw pending transactions oldest-first alongside the settled ones. Records in an in-between stage (posted but missing the stable settled ID) belong in `pending`, not `invalid`: an invalid row marks the feed incomplete, which skips reconciliation on every sync until it is resolved.

### 8.4 Implement the hooks

| Hook | Called with | Returns |
|---|---|---|
| `getPendingIdFields(tx)` | **Raw** pending *and* settled transactions | The same ordered values for both versions of one purchase |
| `getSettledAmount(tx)` | Raw settled transaction | Amount in Monarch's sign convention |
| `getSettledRefId(tx)` | Processed settled transactions (upload dedup) **and raw** settled ones (reconciliation) | The stable settled ID from either shape |
| `getPendingRefId(tx)` | Processed pending transaction | `tx.pendingId` |
| `processTransactions(settled, pending, { includePending })` | Raw transactions; pending ones carry `generatedId`, all carry `txHashId` | Pending rows with `isPending: true` and `pendingId: tx.generatedId`; keep `txHashId` |
| `buildTransactionNotes(tx)` | Processed transaction | Always the `pendingId` for pending rows |

`getSettledRefId` is the easy one to get wrong. After settling a row, reconciliation calls it with the raw transaction and stores the result in the dedup store; if it returns nothing (for example because it reads a field only the processed shape has), the settled transaction is uploaded again as a duplicate. As a second line of defence, an integration can skip settled transactions whose pending ID is already uploaded, since their row is already in Monarch (PC Financial).

Don't generate IDs yourself: the orchestrator calls `separateAndDeduplicateTransactions` from `services/common/pendingReconciliation` and attaches `generatedId`.

### 8.5 How reconciliation runs

On each sync, before uploading:

1. Monarch rows tagged "Pending" for the account are fetched, and the source fetch window is extended back to the oldest one.
2. For each row, the ID in its notes is looked up among the hashes of the fetched transactions:
   - **settled** → notes ID and Pending tag removed, amount updated if it changed, settled ID stored in the dedup store;
   - **still pending** → no change;
   - **neither** → treated as cancelled and **deleted**.

   If the feed can't be trusted (`sourceDataComplete: false`, any `invalid` rows, or an empty feed), this whole step is skipped for that sync: nothing is settled or deleted.
3. New transactions are uploaded; pending ones already uploaded are skipped by `getPendingRefId`.

### 8.6 ✅ Milestone 8 validation — real transactions only

Unit tests check the code against what you *believe* the institution sends; only real transactions confirm the belief. Every step below happens on the user's real account, over several days, checking Monarch after each sync:

1. **Pending:** sync with pending transactions on the account. They appear tagged "Pending" with the ID in their notes, with the right date (check a late-evening one if you can) and sign.
2. **Re-sync:** nothing is uploaded; reconciliation reports nothing settled or cancelled.
3. **Each in-between stage** (posted but not settled, or shown in both lists): no errors, nothing uploaded, no row deleted.
4. **Settled:** the Pending tag and notes ID are removed from the same rows, edits made by the user while pending are kept, and the amount matches the settled one.
5. **One more sync:** nothing is uploaded. The settled transaction must not appear a second time.
6. **Cancelled** (if one happens): the row is deleted.

If a category prompt appears for a transaction you expected to be a duplicate, it is about to be uploaded: **Cancel** (stops the upload), don't Skip.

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

# ADR-013: Duplicate Uploads When the Userscript Manager Loses Saves

> **Status:** Draft  
> **Date:** 2026-12-26  
> **Author:** @meseer  
> **Supersedes:** —  
> **Superseded by:** —  

## Context

### The problem

The uploader records each transaction it uploads in GM storage (the
`uploadedTransactions` list on each account), and skips recorded transactions
on later syncs. That record can be lost without any sign:

- Violentmonkey's Manifest V3 build keeps each tab's copy of the script's
  values in its background service worker's memory, and builds that copy only
  when the page loads.
- Browsers stop idle service workers, for example while the computer sleeps.
  After a restart, the worker ignores `GM_setValue` from tabs that were loaded
  before it; the code returns early when the tab's copy is missing.
- The tab still reads its own writes, so the sync looks successful. Nothing is
  saved, and the next page load reads the old record.

In December 2026 a sync made this way saved nothing at all. The next sync
uploaded one pending and one settled transaction to Monarch a second time.

A page cannot detect the loss: every `GM_getValue` is answered from the tab's
own copy, and the manager never reports a dropped write.

### What has been tried

| Mitigation | Shipped | Result |
|---|---|---|
| Skip a pending transaction whose ID is already on a Monarch pending row, and write the ID back to the record | #303 | Kept. Deterministic, but covers pending transactions only |
| Warn before syncing from a page that slept or was frozen | #303, removed in #319 and #320 | Removed. It guessed from sleep signals, raised far more false alarms than real catches, and still missed cases |
| README note: reload long-open pages before syncing | #303 | Kept |

A settled transaction can still be duplicated. Once uploaded, or once its
pending row settles and reconciliation removes the ID from its notes, nothing
in Monarch identifies it as already uploaded.

### Constraints

- [ADR-012](012-fistful-sign-in.md): signing in to Fistful is optional, and
  uploads to Monarch do not depend on it. So "stop the sync when the record is
  unavailable" cannot be the general rule.
- Safeguards must be deterministic. A guess trains users to click through it
  (the removed warning).
- [ADR-008](008-monarch-csv-transaction-id-matching-does-not-work.md): Monarch's
  CSV `id` column does not round-trip; notes-based IDs do.

## Decision

**Open.** The question this ADR settles: *may a sync go ahead when the record of
past uploads cannot be confirmed, and what makes that safe?*

Proposed: **Monarch itself becomes the record that decides whether a
transaction was already uploaded.**

1. Every uploaded transaction, settled or pending, carries an ID in its Monarch
   notes, and the ID stays when a pending row settles. Where the bank gives a
   reference number, the ID is that reference; otherwise it is the
   `{prefix}:{hash}` hash.
2. Before uploading, a sync reads the account's Monarch transactions for the
   fetch window. A transaction is skipped when its ID is found in **either**
   record: Monarch's notes or the GM record. Losing the GM record therefore no
   longer causes a duplicate, and a transaction the user deleted in Monarch
   stays deleted for as long as the GM record remembers it (today's behaviour).
3. **Equal IDs are matched by count, not by presence.** Two identical purchases
   on the same day (two equal transit fares) hash to the same ID. The sync
   counts the transactions with each ID at the bank and in Monarch, and uploads
   only the difference: two at the bank and one in Monarch uploads one. A hashed
   ID never makes a second identical purchase disappear. Integrations may also
   add an occurrence number to the hash, as iA already does.
4. A sync never waits for sign-in (ADR-012). If Monarch can't be checked,
   transactions are not uploaded this time; balances and other steps go ahead.
5. For signed-in users, the Fistful backend may hold a copy of the record, but a
   sync never requires it.

## Consequences

### Positive
- Duplicates stop for settled and pending transactions alike, whatever happens
  to GM storage: on a lost save, a reinstall, or a second browser.
- No dependency on signing in, and no guessing.

### Negative / Trade-offs
- Notes keep an ID that users see, also after settlement. Owner sync and
  reconciliation already keep IDs under some marker tags
  (`shouldRetainTxIdInNotes`), but this makes it permanent.
- Each sync makes at least one more Monarch query, paged over the fetch window.
- A user who edits or clears the notes removes the ID, and that transaction can
  be uploaded again.
- **Deleted and moved rows can come back after a lost save.** A transaction the
  user deleted in Monarch, or moved to another account (the check reads one
  account), is protected only by the GM record. If that record is also lost,
  the transaction is uploaded again. This is no worse than today, where a lost
  save already re-uploads it.
- Counting equal IDs means an identical purchase the user deleted in Monarch is
  uploaded again when only Monarch can be counted.
- Transactions uploaded before this change have no ID in Monarch. They stay
  covered only by the GM record until they leave the lookback window.

### Neutral
- The reconciliation that removes IDs from settled notes changes, and its tests
  with it.
- Follow-on choices: whether the notes ID can be hidden or shortened, and
  whether the Fistful copy of the record is worth building.
- Before this ADR is accepted: confirm that counting handles every
  integration's hash, and that settled collisions stay "all kept" as
  `syncOrchestrator.ts` handles them today.
- Before this ADR is accepted: decide how a pending row that settles keeps a
  matching ID. While pending its notes hold the hash; once settled, point 1
  looks for the bank's reference. Either write the reference into the notes
  when the row settles, or check a settled transaction by both its reference
  and its hash.
- Before this ADR is accepted: apply the count to the GM record too. A hashed ID
  recorded once locally, with two such purchases at the bank, must still upload
  the second one; "found in either record" must not drop it.

## Alternatives Considered

| Alternative | Why Rejected |
|-------------|-------------|
| Keep GM storage as the only record | Lost saves keep causing settled duplicates |
| Warn on signs that saves may be lost | Tried and removed: non-deterministic, many false alarms |
| Stop syncing when a backend record is unreachable ([#304](https://github.com/meseer/monarch-uploader/pull/304), closed) | Contradicts ADR-012: uploads do not depend on signing in |
| Monarch's CSV `id` column as the record | Does not round-trip (ADR-008) |
| Ask users to switch to Tampermonkey | Its Manifest V3 behaviour is unverified, and users cannot be made to switch |

# ADR-013: Fistful Records What Was Uploaded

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

A settled transaction can still be duplicated: nothing outside GM storage
records that it was uploaded.

### Constraints

- [ADR-012](012-fistful-sign-in.md): signing in to Fistful is optional, and
  uploads to Monarch do not depend on it.
- Safeguards must be deterministic. A guess trains users to click through it
  (the removed warning).
- Settled transactions are not read back from Monarch to decide what was
  uploaded. Monarch is where the data goes, not the record of what was sent.
- Monarch and Fistful cannot be updated atomically: an upload can reach Monarch
  without its record reaching Fistful, and the other way round.

## Decision

**For a signed-in user, the Fistful backend holds the record of uploaded
transactions, and that record decides what is uploaded.**

1. **Fistful is the record.** For each account it holds the ID of every
   uploaded transaction, its date, and how many transactions share that ID.
   A transaction is skipped when Fistful already has it.
2. **Intent before upload, confirmation after.** Before a CSV goes to Monarch,
   the sync records its transactions in Fistful as *uploading*, and only
   uploads once Fistful has confirmed that write. After Monarch accepts the
   file, they are marked *uploaded*. If Monarch rejects it, the intent is
   removed.
   - A transaction left *uploading* (the tab closed, the network dropped) counts
     as uploaded on the next sync, on any device. The settings show it as
     **Not confirmed**, with a way to forget it so it uploads again.
   - So the gap left by the lack of atomicity errs towards a missing
     transaction, which the user can see and fix, never towards a silent
     duplicate.
3. **Equal hashed IDs are counted.** Two identical purchases on the same day
   hash to the same ID. The record keeps a count per ID, and the sync uploads
   only the difference between the bank's count and the record's: two at the
   bank, one recorded, uploads one. Bank reference numbers are used as the ID
   where they exist.
4. **A settled transaction matches its pending ID.** When a pending
   transaction settles, its record entry gains the settled transaction's ID
   (the bank's reference, where there is one), so either ID matches.
5. **GM storage becomes a local copy.** It is still written, so a sync still
   works if the user signs out, but Fistful wins when the two differ. On first
   sign-in, each device sends its GM record to Fistful, which merges them
   (union, keeping the larger count).
6. **Not signed in: as today.** GM storage stays the only record (ADR-012).
   The lost-save risk remains for these users, and the settings say that
   signing in to Fistful removes it.
7. **Pending rows already in Monarch.** The existing check against the pending
   rows that reconciliation reads anyway stays, as a second safeguard for
   pending transactions only. Nothing reads settled transactions from Monarch.

8. **Signed in and Fistful can't be reached: the sync fails.** It stops with
   an error before anything is uploaded, and says that Fistful can't be
   reached. It never falls back to the GM record, because that would silently
   bring back the risk this decision removes. This narrows ADR-012 for
   signed-in users: their syncs depend on Fistful being up. Users who aren't
   signed in are unaffected.

### Open before this ADR is accepted

1. **Two browsers syncing at once.** *Answered.* A browser takes the account's
   turn before it reads the record, and Fistful accepts an intent only from the
   browser whose turn it is. Right before the upload it asks once more. A turn
   ends by itself 3 minutes after it was last renewed, so a closed page is in
   nobody's way for long, and one that slept through its turn uploads nothing.
2. **Where the key comes from.** *Answered by
   [ADR-014](014-setup-kept-on-fistful.md).* The record is locked with the key
   of the setup, which a window of fistful.app gives to the page. The browser
   fetches an account's record and checks it locally. So this decision applies
   to users who keep their setup on Fistful, not to everybody signed in:
   without the setup there is no key.
3. **Privacy page.** It says today that Fistful holds no transactions. It needs
   new wording before this ships, describing the record as separate from what
   ADR-012 sends about use, so that "what it sends about its use never says who
   the user is" stays true.
4. **Counting equal IDs** (point 3). The record keeps equal IDs apart and
   counts them, but the sync still skips every transaction whose ID it knows.
   Uploading only the difference comes separately.

## Consequences

### Positive
- For signed-in users, a lost GM save no longer causes a duplicate, for
  settled and pending transactions alike.
- The record is shared across browsers and devices, and survives a reinstall.
- No re-reading of Monarch, and no guessing.

### Negative / Trade-offs
- Users who don't sign in keep today's risk.
- A Fistful outage stops every signed-in user's syncs until it recovers.
- Each sync makes two or three more requests to Fistful per account.
- A transaction left *uploading* after a failure is not uploaded until the user
  forgets it in the settings. Nothing confirms it later, since Monarch is not
  read back; only a pending one can be cleared by the existing pending-row
  check.
- Fistful's data is locked in the browser before it is sent, so the backend
  cannot look up IDs itself: the client either fetches the account's record
  and checks it locally, or sends lookup keys derived from the IDs with the
  user's key. The Fistful design has to choose.

### Neutral
- Fistful needs per-account record storage, a write that is confirmed before
  the upload, and merge-on-import. The API belongs to the Fistful design.
- Retention follows today's rules (`transactionRetentionDays`,
  `transactionRetentionCount`).

## Alternatives Considered

| Alternative | Why Rejected |
|-------------|-------------|
| Keep GM storage as the only record | Lost saves keep causing settled duplicates |
| Warn on signs that saves may be lost | Tried and removed: non-deterministic, many false alarms |
| Keep IDs in Monarch notes and check Monarch before uploading | Reads settled transactions back from Monarch; Monarch is the destination, not the record |
| Require sign-in for every sync ([#304](https://github.com/meseer/monarch-uploader/pull/304), closed) | Contradicts ADR-012 |
| Monarch's CSV `id` column as the record | Does not round-trip (ADR-008) |
| Ask users to switch to Tampermonkey | Its Manifest V3 behaviour is unverified, and users cannot be made to switch |

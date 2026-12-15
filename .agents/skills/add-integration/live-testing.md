# Live testing

Real transactions on the user's account are the only confirmation that an
integration works: unit tests only check the code against what you believe the
institution sends, and several bugs (IDs that change per login session, a
third transaction stage, dates one day off) only showed up live. Plan for
testing to span days when transactions need time to change state.

You can't install the userscript; the user can. Each round:

1. `npm run build:full` passes; commit locally.
2. Tell the user the build is at `dist/monarch-uploader.user.js`, what
   changed, and exactly what to try.
3. While they test, use Chrome on the same pages to verify what you can see:
   placement, styles, status text, dialogs (screenshot each), console errors
   (`read_console_messages` with a pattern such as `monarch|uploader`).
4. Fix what they report, add a test that fails on the old code (run it
   against the old code to prove it), and repeat.

## What to check, by milestone

| Milestone | Check on the real site |
|---|---|
| Stubs and injection | UI appears in every place, once, survives SPA navigation; settings tab appears |
| Auth | "Connected" when signed in; the right message when signed out; from every host the UI appears on, including a fresh session that hasn't visited the data host yet |
| Accounts | Every account is found and named sensibly; create and map flows work; no holdings option when there are no holdings |
| Balance | Matches the site; sign correct for the account type |
| Transactions | Signs and categories right for each row type; dates right for a late-evening transaction; a second sync uploads nothing new; logging out and in again still uploads nothing new (stable IDs) |
| Pending | Over several days, after each stage (see below) |
| History | First-sync start date suggestion; balance history shape; a later sync continues from the previous one |
| UI polish | See [ui-polish.md](ui-polish.md) |

Ask before anything the user hasn't approved that changes their session or
settings (logging out, switching language).

## Pending transactions, stage by stage

Sync and check the Monarch rows (tags, notes ID, date, amount, the user's
edits) at every stage a pending transaction passes through:

1. **Pending:** uploaded with the Pending tag and the ID in its notes.
2. **Re-sync:** nothing uploaded, nothing settled or cancelled.
3. **Every in-between stage** (posted but incomplete, or listed as both
   pending and settled): no errors, nothing uploaded, nothing deleted.
4. **Settled:** the same row loses its Pending tag and notes ID, keeps the
   user's category and other edits, and takes the settled amount.
5. **One more sync:** nothing uploaded. A settled transaction showing up again
   is the classic duplicate bug.
6. **Cancelled**, if one happens: the row is deleted.

At each stage, also read the raw source records in page JS to confirm which
stage they are in and that the matching fields are what you expect.

## Prompts during a sync

- Never answer a category prompt for the user: the choice is saved as a
  permanent mapping. Skip it, or ask them.
- A category prompt for a transaction you expected to be a duplicate means it
  is about to be uploaded. Press **Cancel**, which stops the upload; Skip would
  upload it uncategorized.

## Reporting

Say what was verified live, what only by unit tests, and what is still
untested (other languages, several contracts, row types with no sample). Keep
the plan doc's open questions in step.

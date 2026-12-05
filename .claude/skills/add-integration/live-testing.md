# Live testing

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
| Transactions | Signs and categories right for each row type; a second sync uploads nothing new; logging out and in again still uploads nothing new (stable IDs) |
| History | First-sync start date suggestion; balance history shape; a later sync continues from the previous one |
| UI polish | See [ui-polish.md](ui-polish.md) |

Ask before anything the user hasn't approved that changes their session or
settings (logging out, switching language).

## Reporting

Say what was verified live, what only by unit tests, and what is still
untested (other languages, several contracts, row types with no sample). Keep
the plan doc's open questions in step.

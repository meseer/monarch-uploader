# iA Financial Group (Group Savings & Retirement) Integration Plan

> **Status:** Draft  
> **Updated:** 2026-12-25  
> **Author:** @meseer  
> **Note:** Living document. Edit in place as discoveries and decisions change; record each change in the [Change log](#change-log). Real account numbers, person IDs and balances from the discovery session are deliberately **not** recorded here — placeholders only.  

## 1. Overview

Adds support for the **iA Financial Group "My Client Space"** group retirement plan (Group RRSP and similar contracts), reached from `https://clients.ia.ca/` and served by the plan-administration portal on `https://iac.secureweb.inalco.com/`.

| Property | Value |
|----------|-------|
| **ID** | `ia` |
| **Display name** | `iA Financial Group` (final wording TBD) |
| **Favicon domain** | `ia.ca` |
| **Match domains** | `clients.ia.ca`, `iac.secureweb.inalco.com` |
| **Account type** | Investment (group RRSP); one Monarch account per contract + contribution type (Regular / Employer) — D1, leaning two |
| **Auth** | Browser session cookies only (approach A, ADR-010). No token is read, captured or stored |
| **API style** | **No JSON API.** Server-rendered HTML pages + an xlsx export |
| **Capabilities** | Balance history ✅ · Transactions ✅ · Deduplication ✅ · Holdings ❌ (out of scope — see D7) · Credit limit ❌ · Balance reconstruction ✅ (cash flows only, not market value — §4.1) · Categorization ❌ |
| **Version bump** | Major (new institution) |

### Why DOM parsing is acceptable here

The runbook prefers deterministic JSON/GraphQL endpoints. This portal has none, so:

- **Transactions** use the portal's own **xlsx export** — structured, typed cells, ISO dates, full-precision numbers.
- **Balance** is the one unavoidable HTML parse. It is isolated in `source/balanceParser.ts`, keyed on structural selectors (not localized labels), and fails with a descriptive error if the structure changes.
- **Contract discovery** parses a small HTML fragment (a `<select>`), also isolated and defensive.

## 2. Discovery findings

All verified against a live, logged-in English session with a single contract. `{pid}` = person-level ID, `{no}` = contract number (`noParticipant`), `{type}` = contract type code (`codeTypeCotisant`, e.g. `PART`).

### 2.1 URL anatomy

```
https://iac.secureweb.inalco.com/RCMWPV18/Participant/{pid}/{pageId}/TableauBord                 # dashboard (person level)
https://iac.secureweb.inalco.com/RCMWPV18/Participant/{pid}/{no}/{type}/{pageId}/{Screen}        # contract level
```

Example screens: `…/10110/Solde` and `…/10111/Solde` (balance), `…/10160/Transaction` and `…/10162/Transaction` (transactions), `…/10400/Composition` (investments / holdings), `…/10120/Rendement` (rate of return).

### 2.2 Endpoints used

| Need | Request | Response |
|------|---------|----------|
| Entry / `{pid}` | `GET /RCMWPV18/participant/acces` | 302 → `/RCMWPV18/Participant/{pid}/{pageId}/TableauBord`. Final HTML contains sidebar links carrying `{pid}`, `{no}`, `{type}` |
| Contract list | `GET /RCMWPV18/Participant/{pid}/0/TableauBord/OverlayRecuImpot` | Small HTML fragment: `<select id="ddlContratrecus">`, option value `recuspopup-ajax-{no}-{type}`, option text = plan label (e.g. `RRSP`) |
| Balance | `GET /RCMWPV18/Participant/{pid}/{no}/{type}/10110/Solde` | Full HTML page (same `.reerContainer` structure on `10111`) |
| Transactions | `GET /RCMWPV18/Participant/{pid}/{no}/{type}/0/Transaction/TelechargerExcel?dateDebut=YYYY-MM-DD&dateFin=YYYY-MM-DD` | **xlsx** (`application/excel`), one sheet named `Transactions` |

Other endpoints seen but **not** used:

- `…/0/Transaction/DetailTransaction?noParticipant={no}&codeTypeCotisant={type}&dateDebut=…&dateFin=…` — HTML fragment with `#tbDetailTransactions`. Same rows as the xlsx but with localized, rounded display values and U+2011 non-breaking hyphens in dates. Superseded by the xlsx; keep only as a fallback idea.
- `…/0/TableauBord/Soldes` — dashboard balance tile (`p.number`); ambiguous with several contracts, so the contract-level `Solde` page is preferred.
- `…/0/SelecteurContrat/ObtenirDateTypeReleve` — JSON, but only lists statement dates. Not useful for sync.
- The date range accepted by the export is wide: a multi-year range (2021→current year) returned in a single request. The transactions page's year `<select>` offers the last ~6 years.

### 2.3 Auth

- The session is carried by cookies on `iac.secureweb.inalco.com`; the real session cookie is **HttpOnly** (not visible in `document.cookie`). JS-visible cookies are only non-credential flags (`ee-authenticated`, `sessionExpired`, `language`).
- Every request used is a plain `GET` with **no custom headers** and worked, so there is no CSRF token, bearer token or signing header to find. (Header elimination: nothing to eliminate.)
- `clients.ia.ca` links into the portal through a link whose path embeds a one-time SSO token. That token is a credential: it is never read, used, logged or stored.
- **Unverified:** whether the portal cookie accompanies a cross-origin `GM_xmlhttpRequest` issued from `clients.ia.ca` in a session that has not yet visited the portal (see [§8](#8-open-questions--unverified-assumptions)).

### 2.4 Balance page structure

`.reerContainer` → `div.right` → `table` with rows `firstLine`, `secondLine`, four `innerTable`, `lastLine`. The current balance is the last cell of `tr.lastLine` (`td:last-child`), which contains the amount **twice** (desktop and `show-for-small-only` variants) — take the first money token. A second table, "Balance by contribution type", splits the balance (e.g. Regular / Employer). All labels are localized; the row classes are not.

### 2.5 Transactions xlsx structure

Sheet `Transactions`; ZIP with data descriptors (sizes only in the central directory). Columns, **by position** (headers are localized):

| Col | Content | Cell type | Notes |
|-----|---------|-----------|-------|
| A | Transaction date | string | ISO `YYYY-MM-DD` |
| B | Transaction type | string | Localized label, e.g. `Contribution`, `Contribution investment` |
| C | Amount ($) | number | Positive in all observed rows |
| D | Account | string | Contribution-type sub-account, e.g. `Regular account`, `Employer account` (localized) |
| E | Unit value ($) | number | Full precision; `0` on cash rows |
| F | Investment option | string | Fund name; `Transitory Account` on cash rows (localized) |
| G | Number of units | number | `0` on cash rows |

Observed pattern for one contribution of $X into one sub-account:

- one **cash row** (`Contribution`, units = 0, unit value = 0, option = transitory account), then
- N **fund rows** (`Contribution investment`, units > 0) whose amounts sum to $X.

There is **no transaction ID** column.

### 2.6 Language (EN / FR) findings

Verified by switching the portal to French and back. The language is a portal cookie (`language=en|fr`); every page and the xlsx follow it. There is no URL parameter, and the integration never sets the language — it must work in either.

| Item | English | French |
|------|---------|--------|
| Contract label (`ddlContratrecus`) | `RRSP` | `REER` |
| Contribution-type table rows (balance page) | `Regular`, `Employer` | `Régulières`, `Employeur` |
| xlsx column D (sub-account) | `Regular account`, `Employer account` | `Compte régulier`, `Compte employeur` |
| xlsx column B, cash row | `Contribution` | `Cotisation` |
| xlsx column B, fund row | `Contribution investment` | `Investissement cotisation` (word order **inverted**) |
| xlsx column F, cash row | `Transitory Account` | `Compte transitoire` |
| Money on the balance page | `$1,234.56` | `1 234,56 $` (comma decimal, trailing `$`) |
| xlsx structure | 7 columns, ISO dates, numeric cells in C, E, G | **identical** (only header and label text change) |

Consequences:

- Column positions, ISO dates and numeric cells are language-independent, so the xlsx parser needs no language handling.
- The balance-table label and the xlsx label differ **in both languages**, and in French also in grammatical form (`Régulières` vs `Compte régulier`). Match sub-accounts by **normalized stem**, not by equality (§3).
- Classifying rows by units/unit value (not by label) stays valid: the French cash row has units = 0 as well.
- Thousands separators in French are unobserved (the test balance is below 1,000). The money parser must accept NBSP (U+00A0), narrow NBSP (U+202F) and regular spaces; covered by unit tests, unverified live (Q10).

## 3. Accounts

### 3.1 Discovery algorithm

1. `GET /RCMWPV18/participant/acces` (redirects are followed by the HTTP layer). Parse the final HTML for sidebar links matching `/Participant/{pid}/…`; extract `{pid}`.
2. `GET /RCMWPV18/Participant/{pid}/0/TableauBord/OverlayRecuImpot`. For each `<option>` in `#ddlContratrecus`, parse `{no}` and `{type}` from the value (`…-{no}-{type}`) and take the option text as the plan label.
3. For each contract, `GET …/{no}/{type}/10110/Solde` and read the "Balance by contribution type" table (second table; `tbody` rows of `label | balance`). Each row is a **sub-account** (e.g. Regular, Employer).
4. Return one account per **contract + sub-account** (Decision D1, leaning two accounts):

| Field | Value |
|-------|-------|
| `accountId` | `{no}-{type}-{subKey}` |
| `displayName` | `iA Group {label} – {sub-account label}` (e.g. `iA Group RRSP – Regular`, 23 characters) |
| `raw` | `{ pid, no, type, label, subKey, subLabel }` |

`pid` is an identifier, not a credential, but it is re-derived on every run rather than stored.

#### Sub-account key (`subKey`) — the language problem

The contribution-type table has **no codes, ids or data attributes** — the only identifier is the localized label. The labels also differ between sources even in one language (balance table: `Regular`; xlsx column D: `Regular account`). So the key must be derived, not copied:

- `subKey` = a normalized token from a small EN/FR dictionary. Normalization: lowercase, strip diacritics, drop the words `account`/`compte`, then match by **stem**: `/^regul/` → `regular` (covers `Regular`, `Régulières`, `Compte régulier`) and `/^employ/` → `employer` (covers `Employer`, `Employeur`, `Compte employeur`). The dictionary lives in one module with tests.
- Unknown label → `subKey` = slug of the label, with a warning. That is not language-stable, so an unknown label shown in the other language would look like a new account; the warning tells the user to report it.
- Cross-check: the sum of sub-account balances should equal the contract total (`tr.lastLine`); warn if not.
- The French labels for Regular and Employer are verified (§2.6). Other contribution types (e.g. voluntary, transfer-in) are unobserved and fall into the unknown-label path above.

### 3.2 Proposed accounts for the current setup

The discovery session showed **one contract (`RRSP`, type `PART`) with two contribution types (Regular, Employer)** → **two Monarch accounts**:

- `iA Group RRSP – Regular` and `iA Group RRSP – Employer`, each with its own balance (from the contribution-type table) and its own transactions (xlsx rows filtered on column D).
- Type/subtype: Monarch `brokerage` / `rrsp` (the same pair the Wealthsimple mapper uses for RRSPs).
- `invertBalance: true`. The shared balance upload **negates by default** (credit-card liability convention), so an asset account must set the per-account setting to `true` to stay positive. It is both the manifest setting default and the `accountDefaultsForAccount` value.
- Rationale: additional voluntary contributions go to the Regular portion, and a combined account would hide them. Net worth is identical either way. The portal itself presents one account, so this is a modelling choice rather than a data constraint. (Decision D1 — leaning two, not final.)
- **Not reversible cheaply:** the account ID and the generated transaction IDs both include the sub-account, so switching between one and two accounts after release means re-mapping and re-uploading. Settle D1 before Stage 3.

### 3.3 Multiple contracts

Unverified (the test user has one). The expectation is that every contract appears as an option in `#ddlContratrecus`, and the contract-level URLs work for each `{no}-{type}`. Verify with a multi-contract user before declaring support.

## 4. Balance sync

`getBalance(accountId)`:

1. Re-derive `{pid}`; `GET …/Participant/{pid}/{no}/{type}/10110/Solde`.
2. Parse `.reerContainer table tr.lastLine td:last-child` → first money token.
3. Locale-aware money parse: `$1,234.56` (EN) and `1 234,56 $` (FR, with NBSP thousands separators).
4. Return `{ currentBalance, currency: 'CAD', raw }`.

Notes:

- The portal's balance is as of the latest valuation date (the row label says e.g. "Balance on <date>"), not real time. The label is localized, so the upload date is "today".
- `hasBalanceReconstruction: true` — there is no historical balance source, so the market value is never rebuilt; the history is the contributions and withdrawals on top of a known balance (§4.1).
- Errors: structure missing → descriptive error naming the selector; session expired → "Session expired, please log in again".

### 4.1 Balance history (cash flows only)

The portal has no balance history, so the market value cannot be reconstructed. What can be rebuilt is the money going in and out. Each day's balance is a known baseline plus the net contributions minus withdrawals since, and the day of the sync is always the **real** balance.

| Sync | Baseline | Days uploaded | Value of each day |
|------|----------|---------------|-------------------|
| First, with "reconstruct balance history" ticked (the default) | 0 on the start date | start date … yesterday, then today | baseline + net flow up to and including that day; today = the real balance |
| Later | the balance uploaded by the previous sync, on that sync's date | the day **after** the previous sync … yesterday, then today | previous balance + net flow since; today = the real balance |

- **Never overwrites a real value.** A later series starts the day after the previous sync, so the real balance recorded then is left alone. Flows dated on or before the baseline day are already in the baseline and are not counted again.
- **Daily entries.** One row per calendar day, not only on flow days (a decade of history is a few thousand rows).
- **What counts as a flow.** Only cash rows: contributions (`transfer-in`, +), withdrawals (`transfer-out`, −) and fees (`fee`, −: money leaving the plan). Fund rows (Buy/Sell) are movements between funds inside the plan, and counting them on top of the cash row would double count. If a real withdrawal ever appears *only* as fund sell rows, it would be missed here; revisit with the first real outflow (Q3).
- **Baseline storage.** The orchestrator now saves `lastSyncBalanceDate` next to `lastSyncBalance` after every balance upload (generic, benefits any integration). `lastSyncDate` cannot serve: it is deliberately held back to the earliest skipped transaction. Accounts synced by an older version have no date, so their first reconstructed sync records today only (no invented history) and later syncs have a baseline.
- **Fetch window.** The window starts at `lastSyncDate − lookback`, which is never after the baseline. If it ever were, the series falls back to today only rather than use partial flows.
- **Sign.** Computed in the source sign (positive asset) and converted with the account's `invertBalance`; the stored previous balance is converted back the same way.
- **Always returns today.** The orchestrator uploads nothing when the hook returns an empty history, so with no flows or no baseline the hook still returns today's real balance.
- **Known approximation.** The portal balance is as of its latest valuation date, which can lag. A contribution dated the sync day may not be in that balance yet, and (being dated on the baseline day) it is not added to the next series either, so the in-between days can be short by that amount. The sync day itself is always right.

## 5. Transaction sync

### 5.1 Fetching

`getTransactions(accountId, fromDate)`:

1. `GET …/{pid}/{no}/{type}/0/Transaction/TelechargerExcel?dateDebut={fromDate}&dateFin={today}` with `responseType: 'arraybuffer'`.
2. Parse the xlsx with a small in-repo reader (`source/xlsx.ts`, no dependency): locate the ZIP end-of-central-directory record, read the central directory (required — the file uses data descriptors), inflate entries with `DecompressionStream('deflate-raw')`, then read `xl/sharedStrings.xml` and `xl/worksheets/sheet1.xml`.
3. Validate shape (7 columns, numeric cells where expected). On mismatch throw a descriptive error rather than guessing.
4. Empty result (no rows) is valid.

### 5.2 Mapping to Monarch

**Contributions are Transfers; fund transactions are Buy/Sell.** Both appear as Monarch transactions. Row classification must not depend on localized text:

| Row kind | Detection (language-independent) | Category | Merchant | Amount sign |
|----------|-----------------------------------|----------|----------|-------------|
| Cash contribution | units = 0 **and** unit value = 0 | `Transfer` | `Contribution ({sub-account})` | **+** (money in) |
| Fund purchase | units > 0 | `Buy` | fund name (col F) | **−** |
| Fund sale | units < 0 *(assumed — unverified)* | `Sell` | fund name (col F) | **+** |
| Cash withdrawal / transfer out | units = 0, outflow *(direction detection unverified)* | `Transfer` | `Withdrawal ({sub-account})` | **−** |

Sign convention follows the Wealthsimple investment rules (Buy outflow, Sell inflow, Transfer by direction). Consequence: a $100 contribution shows as **+$100 Transfer** and **−$100 across its Buy rows**, netting to zero — which matches an account whose cash is immediately invested. (Decision D2 — confirmed.)

Notes (when `storeTransactionDetailsInNotes` is on, and always for Buy/Sell): sub-account, units, unit value, e.g. `Regular account · 2.50000 units @ 40.0000`.

Unrecognised or ambiguous rows are **skipped and reported** (via `debugLog` and a count surfaced to the user), never guessed.

#### Educated guesses for outflows (no real sample yet — Q3)

Only contributions have been observed. Withdrawals, transfers out, fees and fund switches are inferred from the observed structure and must be revisited when a real sample exists. Direction is decided by combining signals, so no single assumption carries it:

| Signal | Treated as |
|--------|------------|
| Amount `< 0` **or** units `< 0` | outflow |
| Amount `> 0` and units `> 0` on a fund row | `Buy` |
| Type label matches an outflow keyword (EN/FR table, e.g. withdrawal / retrait, redemption / rachat, transfer out / transfert sortant) | outflow, even if numbers are positive |
| Type label matches a fee keyword (fees / frais) | `Financial Fees` (merchant `Fees`), outflow |
| Fund row + outflow | `Sell` (+) |
| Cash row (units = 0) + outflow | `Transfer` (−) |
| Cash row (units = 0) + inflow | `Transfer` (+) |
| Signals disagree (e.g. label says inflow, numbers say outflow) or label unknown with units = 0 and amount sign ambiguous | **skip and report** |

A fund switch is expected to appear as a Sell/Buy pair inside one sub-account and nets to zero. The keyword table lives in one module (`sinks/monarch/rowClassifier.ts`) with tests, so adding a newly observed label is a one-line change. Skipped rows are logged as a **redacted row shape** (types, signs, column count — no amounts or names) so a user can report them without leaking data.

### 5.3 Transaction IDs and deduplication

The xlsx has no ID, so IDs are generated the same way other integrations do it, with the shared helper `generatePendingTransactionId(txIdPrefix, fieldValues)` in `src/services/common/pendingReconciliation.ts`:

- **No** `txIdPrefix` in the manifest and no `getPendingIdFields` hook: those drive the orchestrator's pending-transaction flow, which this integration does not use. The generated id (`ia:{hash16}`) is stored as each row's `referenceNumber` and returned by `getSettledRefId`.
- Hash fields are **language-independent**: `[no, type, date, kind, subKey, amount (2 dp), units (5 dp)]` plus the occurrence index. Localized labels (type, contribution type, fund name) are deliberately excluded so that switching the portal language cannot re-upload everything. The unit value is excluded too, in case the portal re-rounds it.
- Identical rows on the same day get an **occurrence index** (`#1`, `#2`, …) appended to the hashed fields. Identical rows are interchangeable, so index shifts are harmless.
- The helper is async: resolve IDs once after fetching (in `fetchTransactions`/`processTransactions`) and store them on each row's `referenceNumber`; the synchronous `getSettledRefId` reads that field.
- `hasDeduplication: true`. No pending-transaction support (the export has none).

### 5.4 First-sync start date (revised)

The portal exposes no account-open date. `suggestStartDate` takes the earliest year offered by the transactions page, downloads the export from then, and suggests the **oldest transaction date of that account** (Regular and Employer separately). With no transactions or no lookup it returns nothing, so the generic default applies.

### 5.4.1 Original note

`suggestStartDate`: earliest year offered by the `anneeDebut` `<select>` on the transactions page → `{year}-01-01` with description "Earliest year available in portal". (No account-open date is exposed.)

## 6. Injection points

One `injectionPoint.ts`, `isSPA: true` (the `clients.ia.ca` home is a React SPA; the portal pages also fill blocks by AJAX), three page modes matched on URL — **nothing is hardcoded to a person or contract**:

| # | Page | `urlPattern` | Selector / method | Layout |
|---|------|--------------|-------------------|--------|
| 1 | `clients.ia.ca` home | `^/?$` | `section[data-analytics-scope="Home,ShortcutsBox"]`, `insertBefore` | card |
| 2 | Portal dashboard | `/RCMWPV18/Participant/\d+/\d+/TableauBord/?$` | `#content`, `prepend` | bar |
| 3 | Portal balance page | `/RCMWPV18/Participant/\d+/\d+/[A-Za-z]+/\d+/Solde/?$` | `#content`, `prepend` | bar |

Implementation findings:

- The generic UI matches page modes against `location.hash || location.pathname` — **path only, never the host** — so the `clients.ia.ca` mode is `^/?$`.
- `uiType` and `extractAccountId` are not read by the generic UI: every page uploads all mapped accounts, so all modes are `all-accounts`.
- The original plan put the portal card after `.RC_dualBlocks` / `.reerContainer`. Live testing showed it looked out of place there (a 480px card among full-width blocks).

### 6.1 Portal placement experiment (live, both portal pages)

| Option | Result |
|--------|--------|
| Between the first and second left-navigation items | Fits without overflow, but the nav is only 228px wide: title and subtitle wrap, the card is ~230px tall and pushes the whole menu down, and the nav collapses on small screens (`aside-mobile-closed`), which would hide the uploader. **Rejected.** |
| First child of `#content`, as a one-row bar | One ~100px row (title and subtitle, connection status, button), full content width, white with a blue accent stripe, no effect on the menu, visible on small screens. **Chosen.** |

`#content` exists with the same shape on the dashboard and balance pages (title first), so one selector serves both.

### 6.2 Styling (decision D4 revised)

The generic UI gained opt-in options, so other integrations render as before: a per-page-mode `containerStyle` merged over the global one, a `layout: 'bar'` mode (wrapping flex row with a mobile fallback, stylesheet added once to `<head>`), and `buttonColor` / `fontFamily` / `maxWidth` / `borderLeft` style fields.

- **`clients.ia.ca`**: native panels are white, no border, 4px radius, `0 2px 6px rgba(0,0,0,.06)` shadow, Open Sans, 36px/32px padding. The card uses 24px/32px padding and the same blue as the page for the title and button.
- **Portal**: `#064DD9`-blue accent stripe on the left, white background, Open Sans, 10px/16px padding.
- **Colors**: both sites use `#064DD9` for links, headings and actions; this replaces the earlier `#003BA9` guess.
- **Button**: the shared default green is overridden through `buttonColor` for iA only.

## 7. Implementation plan

### 7.1 Files

```
src/integrations/ia/
├── manifest.ts
├── index.ts
├── source/
│   ├── auth.ts              # approach A (cookies); probe via GET /participant/acces
│   ├── api.ts               # discovery, balance, xlsx download
│   ├── contracts.ts         # parse OverlayRecuImpot fragment + sidebar links
│   ├── types.ts             # shared shapes
│   ├── transactionRows.ts   # export row validation (by column position)
│   ├── subAccounts.ts       # contribution-type table parse + EN/FR label → subKey dictionary
│   ├── balanceParser.ts     # locale-aware money parse + Solde page parse
│   ├── xlsx.ts              # minimal ZIP/XLSX reader (no dependency)
│   └── injectionPoint.ts
└── sinks/monarch/
    ├── index.ts
    ├── rowClassifier.ts     # direction signals + EN/FR keyword table (§5.2)
    ├── transactions.ts      # Transfer/Buy/Sell/Fees mapping, notes, generated IDs
    └── syncHooks.ts
```

Registration: `src/integrations/index.ts`; `src/userscript-metadata.cjs` (`@match` both hosts, `@connect iac.secureweb.inalco.com`, `@description`). Do **not** touch the legacy files listed in the runbook. README Supported Institutions row (alphabetical). Major version bump via `npm run version:bump -- X.0.0`.

### 7.2 Stages

Follows the runbook's milestones; branch `feat/ia-integration`.

| Stage | Deliverable | Validation |
|-------|-------------|------------|
| 1 | Manifest, stubs, registration, three injection points | Card appears on all three pages; settings tab appears; confirm Monarch RRSP subtype string |
| 2 | Auth probe | "Connected" on the portal; behaviour on `clients.ia.ca` in a fresh session (open question Q1) |
| 3 | Account discovery | Contract appears and maps to a Monarch account |
| 4 | Balance sync | Balance in Monarch matches the portal |
| 6 | Transactions (xlsx + Transfer/Buy/Sell + generated IDs) | Correct categories/signs; re-upload creates no duplicates |
| 7 | Balance reconstruction from cash flows (§4.1) | First sync draws a daily line that steps up with each contribution and ends on the real balance; a later sync starts the day after the previous one |
| 10 | Tests + `npm run build:full` | Zero errors/warnings |

Stages 5 (credit limit), 8 (pending) and 9 (category mappings) do not apply.

### 7.3 Tests (`test/integrations/ia/`)

- `manifest.test.js` — shape, `matchDomains` includes both hosts, `txIdPrefix`.
- `auth.test.js` — probe success/failure, no credential stored (guard test).
- `api.test.js` — discovery (single and multiple contracts), balance parse (EN + FR money formats), 401/redirect-to-login handling, xlsx request uses `arraybuffer`.
- `xlsx.test.js` — fixture built with Node `zlib` including a data-descriptor entry; stored vs deflate entries; malformed file. Add a `DecompressionStream` polyfill in the test setup if jsdom lacks it.
- `transactions.test.js` — cash vs fund row classification, signs, notes, unknown-row skipping, net-zero contribution.
- `syncHooks.test.js` — ID generation, occurrence index for identical same-day rows, re-upload dedup.
- HTML fixtures are **sanitized** (no real IDs, names or balances).

## 8. Open questions & unverified assumptions

| # | Item | Status |
|---|------|--------|
| Q1 | Does the portal cookie accompany a cross-origin `GM_xmlhttpRequest` from `clients.ia.ca` in a session that has never visited the portal? If not, the `clients.ia.ca` card shows "Open Group Savings first" with a link | Unverified — needs the built userscript (Stage 2), then a session without a portal login. Approved by the user to run |
| Q2 | Behaviour with multiple contracts (dropdown contents, per-contract URLs) | Unverified |
| Q3 | Row shapes for withdrawals, transfers out, fees, employer-match, switches between funds (sign, units sign, type labels) | **Decided: educated guess** (§5.2) — no sample available. Revisit on first real outflow |
| Q4 | French UI: money format, column headers, labels (needed for the `subKey` dictionary) | **Resolved** — verified live, see §2.6 |
| Q5 | Expired-session response (redirect to login vs 401 vs error fragment) | Unobserved |
| Q6 | Does `GM_xmlhttpRequest` return the xlsx as an `ArrayBuffer` via `HttpClient.response` with `responseType: 'arraybuffer'`? | Untested |
| Q7 | Exact Monarch subtype string for an RRSP investment account | **Resolved** — `brokerage` / `rrsp` (Wealthsimple precedent) |
| Q8 | Holdings (`…/10400/Composition`) | **Decided: out of scope** (D7) |
| Q10 | French money with a thousands separator (balance ≥ 1,000) | Unverified live; parser accepts NBSP / narrow NBSP / space, unit-tested |

## 9. Decisions log

| # | Decision | Status |
|---|----------|--------|
| D1 | One Monarch account per **contract + sub-account** (Regular, Employer) vs. one per contract | **Default: two accounts.** The language-key risk is resolved (§2.6). The user was on the fence (low value either way); get a final confirmation before Stage 3 because it is costly to change after release |
| D2 | Contributions → `Transfer` (+); fund purchases → `Buy` (−); fund sales → `Sell` (+); matches Wealthsimple signs | **Decided** |
| D3 | Use the xlsx export, not the `DetailTransaction` HTML | Decided (user suggestion) |
| D4 | Per-page-mode `containerStyle` | **Revised:** needed after live testing — the two hosts look different (§6.2). Added as an opt-in generic option |
| D5 | Transaction IDs generated via the shared `generatePendingTransactionId` helper with an occurrence index | Decided |
| D6 | ~~No balance reconstruction~~ **Revised (D18):** the market value is never rebuilt (no historical source), but the cash-flow history is | Superseded by D18 |
| D18 | Balance history = baseline + contributions − withdrawals per day (§4.1). First sync baseline 0 from the start date; later syncs start from the previous sync's balance, from the day after it; today is always the real balance. Fees count as outflows; fund rows are ignored | Decided (user); fee handling is my call |
| D7 | No holdings support. Monarch handles mutual funds poorly (Canadian ones especially); mapping them to ETFs would lose accuracy, so it is not worth it | Decided |
| D8 | Display name `iA Financial Group` (18 chars; fits the 250px settings tab column, longest existing label is 13). Monarch account names are `iA Group {label} – {sub-account}` | Decided |
| D10 | Account creation offers balance tracking only (`balanceOnlyTracking: true`, as Canada Life does); the manual "track holdings" account is not offered because there are no holdings | Decided |
| D12 | Connection check: iA provides a one-request `checkConnection()`. The generic UI then shows the upload button at once (integration indicator reads "Checking..." until the check answers) and discovers accounts on click; full discovery loads contract balance pages in parallel | Decided |
| D13 | Hi-res logo: the Monarch account logo is set on newly created accounts (`logoCloudinaryId`), and the settings UI uses an optional manifest `logoUrl` (256px) instead of the Google favicon, which is a blurry 16px for iA | Decided |
| D14 | Create flow shows a busy overlay while the mapping is saved and the logo set, and while the first-sync date is looked up, so the screen is never empty between dialogs | Decided |
| D15 | Upload button: one upload at a time (guard in per-integration state, so a rebuilt button stays disabled and a second click is ignored); the button keeps its idle width while busy so it does not jump in right-aligned layouts | Decided |
| D16 | Compact layouts: `bar` (portal) and `compact` (clients.ia.ca card) put the button on the right, hide the redundant subtitle and stack short status lines (`iA: Connected`, `Monarch: Connected`) using the manifest `shortName`; card ~104px tall (was ~212px), portal bar ~85px | Decided |
| D17 | Settings icon is the "iA" lettermark (no elephant), embedded as an SVG data URL in the manifest `logoUrl`: crisp at 16-40px, no network, and loads on both iA hosts (checked). New Monarch accounts keep the full logo via `logoCloudinaryId` | Decided |
| D11 | One sync run for all accounts: every account is mapped and given its start date first, then all are synced under one progress dialog with a single summary (generic `syncAccountsTogether`, also used by other modular integrations) | Decided |
| D9 | Commit incrementally on `feat/ia-integration` but **do not push or open a PR** until the integration is complete and locally tested by the user | Decided |

## Change log

| Date | Change |
|------|--------|
| 2026-12-04 | Initial draft from live discovery session |
| 2026-12-04 | D2 confirmed; D1 leaning two accounts (added `subKey` design and language caveat); Q3 settled as educated guess with outflow rules (§5.2); removed real example values found in the draft (see AGENTS.md "Public Repository — Anonymize Everything") |
| 2026-12-04 | Implementation started: corrected `invertBalance` to `true`, resolved the RRSP subtype (`brokerage`/`rrsp`), dropped `txIdPrefix`, made generated ids language-independent, documented page-mode path matching and the unused `uiType` |
| 2026-12-04 | Verified French UI (§2.6); sub-account stem matching; shortened Monarch account names; decided holdings out of scope (D7), display name (D8), commit-but-don't-push workflow (D9) |
| 2026-12-04 | Live-test feedback: restyled the `clients.ia.ca` card to match its panels and the page blue; portal placement moved to a bar at the top of `#content` (§6.1); balance-only account creation (D10); first-sync date from the oldest transaction (§5.4); single multi-account progress dialog (D11) |
| 2026-12-04 | Faster connection detection (D12); account icon prepared from the site's own vector logo (not stored in the repo) |
| 2026-12-04 | Fixed the duplicate "Include in net worth" checkbox (host `label::before` leaking into our dialogs; guard added to the shared theme stylesheet); busy overlay in the create flow (D14); account and settings logo (D13) |
| 2026-12-04 | Fixed double-sync and jumping upload button (D15); compact card/bar layouts with vertical short status (D16) |
| 2026-12-04 | Settings icon switched to the lettermark SVG (D17) |
| 2026-12-04 | Balance reconstruction from contributions and withdrawals (§4.1, D18); orchestrator records `lastSyncBalanceDate` |
| 2026-12-25 | Fewer page loads: `{pid}` is kept in memory, so the slow entry page opens once; pages read while listing accounts are reused for up to a minute |

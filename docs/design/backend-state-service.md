# Backend State Service

> **Status:** Draft  
> **Updated:** 2026-12-13  
> **Author:** @meseer  
> **Note:** Implements [ADR-011](../decisions/011-uploader-state-lives-in-a-hosted-backend.md). Supersedes [Cloud Sync Design](cloud-sync.md), and the technology and API choices of [Mobile App — Backend](mobile-app/backend.md).  

---

## 1. Summary

The uploader keeps everything it remembers in a hosted backend on Cloudflare,
not in userscript manager (GM) storage. A Worker authenticates each request and
routes it to the user's own Durable Object, which stores that user's state in
SQLite and handles one request at a time. The userscript reads state at the
start of a sync or when settings open, and every change it makes is written to
the backend and confirmed before the uploader treats it as saved.

The design has to deliver four things:

1. **No silent loss.** A change is saved only when the backend confirms it.
   That ends the duplicate uploads caused by dropped GM writes (see the ADR).
2. **One state across devices.** Any browser, profile or computer the user
   signs in from, and later the mobile app, sees the same mappings, settings and
   dedup record.
3. **Correct concurrency.** Two devices cannot sync the same account at once,
   and a settings change on one device cannot silently overwrite a change made
   on another.
4. **No credentials, minimal personal data.** ADR-010 holds: no institution or
   Monarch credential ever reaches the backend, and the backend stores only
   what the uploader needs.

### Non-goals

- Running syncs on the server. Institution and Monarch API calls still happen
  in the user's browser, with the user's own sessions.
- Storing transactions or balances. Monarch remains the store of financial
  data. The backend keeps only what Monarch cannot: mappings, settings, the
  dedup record, and sync bookkeeping.
- Offline syncing. Syncing needs the backend (ADR-011, fail closed).

---

## 2. What moves to the backend

Today's GM storage, by kind of data:

| Data | Stored today in | Per | Changes | Moves to backend |
|---|---|---|---|---|
| Account entries: source account, Monarch mapping, `syncEnabled`, status | `{integration}_accounts_list` | account | Rarely | Yes — `accounts` |
| Per-account settings (`invertBalance`, `includePendingTransactions`, retention, `skipCategorization`, `stripStoreNumbers`, `storeTransactionDetailsInNotes`, cardholder modes) | same | account | Rarely | Yes — `accounts.settings` |
| Sync progress: `lastSyncDate`, `lastSyncBalance(Date)`, `balanceCheckpoint`, `lastSyncedCreditLimit`, `successfulSyncCount` | same | account | Every sync | Yes — `accounts.progress` |
| Cardholders, holdings mappings | same | account | Rarely | Yes — `accounts.cardholders`, `holdings_mappings` |
| Dedup store (`uploadedTransactions`: id, date, merchant) | same | account | Every sync | Yes — `uploaded_refs` |
| Integration settings (lookback days, etc.) | `{integration}_config.settings` | integration | Rarely | Yes — `integration_config` |
| Category mappings | `{integration}_config.categoryMappings` | integration | Occasionally | Yes — `category_mappings` |
| Sync locks | `{integration}_sync_lock_{account}` | account | Every sync | Yes — `leases` (now cross-device) |
| Monarch CSRF token, session expiry | `monarch_csrf_token` | device | On login | **No** — a credential (ADR-007, ADR-010) |
| Debug level, development mode, CSV column kill switches | individual keys | device | Rarely | **No** — device-local preferences |
| Legacy keys from older versions | various | — | Never | **No** — imported once, then deleted |

The rule this table follows: **GM storage keeps only what is device-local and
harmless to lose.** Anything whose loss changes what gets uploaded, or how,
belongs to the backend.

---

## 3. Architecture

```
 Browser (userscript)                      Cloudflare
┌──────────────────────────┐   HTTPS   ┌─────────────────────┐    ┌──────────────────────────┐
│ Sync / settings UI       │──────────▶│ Worker  (api.…)     │───▶│ Durable Object per user  │
│  └ stateStore (snapshot, │  session  │  • sign-in (OAuth)  │    │  • SQLite: accounts,     │
│     write-through)       │  cookie   │  • session check    │    │    refs, mappings,       │
│  └ backend API client    │◀──────────│  • route to user DO │◀───│    config, leases        │
│ GM storage: CSRF token,  │           │  • rate limits      │    │  • alarms: retention,    │
│   debug prefs only       │           └─────────┬───────────┘    │    lease expiry          │
└──────────────────────────┘                     │                └──────────────────────────┘
                                                 ▼
                                       ┌─────────────────────┐
                                       │ D1 (global)         │
                                       │ users, identities,  │
                                       │ sessions            │
                                       └─────────────────────┘
```

### 3.1 Why a Durable Object per user

Each user's state lives in its own Durable Object (SQLite storage backend),
addressed by the user's ID.

- **Serialized writes.** A Durable Object runs one request at a time, so
  appending to the dedup record, taking a lease, or applying a conditional
  settings update is atomic without any locking in our code.
- **Strong consistency.** A read always sees the last confirmed write, which is
  exactly the property GM storage lacked.
- **Isolation by construction.** A request can reach only the Durable Object
  for the user its session belongs to, so one user's data cannot leak into
  another's through a query mistake.
- **Small, independent units.** Per-user data is small (hundreds of accounts at
  most, thousands of refs), and users never share data, so nothing needs a
  shared database.

A single D1 database holds what has to be looked up across users: user
records, linked sign-in identities, and sessions. It is never on the sync path
beyond the session check.

### 3.2 Alternatives

| Option | Why not |
|---|---|
| D1 for everything | Shared database; per-user writes must be serialized by hand; read replicas are eventually consistent unless every request uses sessions carefully |
| Workers KV | Eventually consistent, last-write-wins: the same kind of silent loss we are leaving |
| Supabase / Postgres (`mobile-app/backend.md`) | See §3.3 |

### 3.3 Supabase compared with Cloudflare

The mobile app design chose Supabase (Postgres, Auth, Realtime). Both
platforms can hold this data. The real difference is sign-in, which Supabase
provides ready-made and Cloudflare leaves to us.

| | Supabase | Cloudflare (this design) |
|---|---|---|
| **Sign-in** | Built in: Google, Apple, GitHub, email, MFA, refresh tokens, account linking | Built by us, or taken from a library or a managed identity service (§4.1) |
| **Session in the userscript** | The client holds a JWT and refresh token. The userscript has nowhere to keep them: not GM storage (ADR-010, and it drops writes), not the bank page's `localStorage`, and memory only means signing in again on every page load. A custom cookie flow in front of Supabase would be needed. | An `HttpOnly` cookie on our own domain, sent by the browser. The script never handles it (§4.1) |
| **Isolation between users** | Row-level security policies; one wrong policy exposes other users' rows | One Durable Object per user; a request can only reach its own user's data |
| **Concurrency** | Leases, dedup appends and conditional updates need transactions and locks written with care | A Durable Object handles one request at a time; atomic by construction |
| **Consistency** | Strong (single primary) | Strong within a user's Durable Object |
| **Location** | One region for the database | Each Durable Object runs near where it was first used |
| **Mobile app** | Official SDKs with session handling; Realtime for live updates | Plain HTTPS API; live updates possible through Durable Object WebSockets |
| **Operations** | Table editor, SQL across all users for support and analytics; free projects pause after about a week idle, so production needs a paid plan | Per-user data is harder to query across users or inspect; nothing pauses; low cost at this scale |
| **Lock-in** | Postgres: portable to any host | Durable Objects are Cloudflare-only; the SQLite schema is portable |

**Conclusion:** keep the data on Cloudflare. Supabase's main advantage is
ready-made sign-in, and that can be had without moving the data: a managed
identity service can sit in front of the Worker (option C in §4.1). Moving
everything to Supabase would give up the cookie-held session the userscript
needs and the isolation and serialization that ADR-011 relies on.

---

## 4. Authentication

### 4.1 Sign-in

Users sign in to the backend itself, with OAuth (Google first; GitHub and Apple
as candidates), on the backend's own pages. Phase 0 decides who runs the OAuth
part:

| Option | How | For | Against |
|---|---|---|---|
| **A. Our own code** | The Worker runs the OAuth flows | No other provider | Sign-in, account linking and Apple sign-in are security-sensitive code we own |
| **B. A library on Workers** | An auth library that runs on Workers and stores in D1 | Less code; data stays on Cloudflare | We still own the integration and upgrades |
| **C. Managed identity** | Supabase Auth, Clerk or similar verifies who the user is; the Worker checks its token once, then sets our own session cookie | Proven sign-in, MFA, ready for the mobile app's SDKs | A second provider in the sign-in path; its outage blocks new sign-ins (existing sessions keep working) |

Whichever option is chosen, the userscript sees the same flow:

1. A request returns `401`, or the user opens settings without a session. The
   uploader shows **Sign in to Monarch Uploader**.
2. That opens `https://{backend}/signin` in a new tab. The user signs in
   through the chosen option. The Worker then creates its own session in D1 and
   sets a session cookie on the backend's domain:
   `HttpOnly; Secure; SameSite=None`.
3. The page says the user can close the tab. The uploader retries; the browser
   now sends the cookie with every `GM_xmlhttpRequest` to the backend.

The script never reads, receives or stores the session. That is the ADR-010
pattern of "letting the browser send its cookies", applied to our own service.

### 4.2 Requests

- Every request goes through `GM_xmlhttpRequest` to the backend's domain, which
  needs a new `@connect` entry in the userscript header.
- The Worker validates the session cookie and resolves the user ID, then
  forwards the request to that user's Durable Object.
- State-changing requests also need a custom header (`X-Uploader: 1`), so an
  ordinary web page that a user visits cannot trigger them with the user's
  cookie.
- A `401` means "signed out": the uploader shows the sign-in prompt and stops
  the sync before uploading anything.

### 4.3 What has to be proven first

Whether `GM_xmlhttpRequest` sends a third-party `SameSite=None` cookie depends
on the userscript manager, the browser and its third-party cookie settings
(Brave blocks many third-party cookies by default). Phase 0 (§10) tests this on
Violentmonkey and Tampermonkey in Brave, Chrome, Edge and Firefox.

**If cookies prove unreliable**, the fallback is a short-lived bearer token
held in memory only: the sign-in tab posts it to the uploader's page, and a
page load without one silently refreshes it through the same tab. That stays
within ADR-010 (in-memory capture, never stored), at the cost of a sign-in tab
flashing up when a page's token has expired.

### 4.4 Matching the Monarch household

The backend user and the Monarch login in the same browser can differ, for
example on a shared computer. Each account mapping records the Monarch user
ID it was created under. Before a sync, the uploader compares it with the
current Monarch session and refuses to sync into another household's account.

---

## 5. Data model

Per-user SQLite, inside the user's Durable Object. All tables carry
`integration_id`. Times are UTC milliseconds; dates are `YYYY-MM-DD`.

```sql
-- Per-integration settings and category mappings
CREATE TABLE integration_config (
  integration_id   TEXT PRIMARY KEY,
  settings         TEXT NOT NULL DEFAULT '{}',   -- JSON
  revision         INTEGER NOT NULL DEFAULT 1,
  updated_at       INTEGER NOT NULL
);

CREATE TABLE category_mappings (
  integration_id   TEXT NOT NULL,
  source_category  TEXT NOT NULL,
  monarch_category TEXT NOT NULL,
  updated_at       INTEGER NOT NULL,
  PRIMARY KEY (integration_id, source_category)
);

-- One row per source account
CREATE TABLE accounts (
  integration_id     TEXT NOT NULL,
  source_account_id  TEXT NOT NULL,
  source_account     TEXT NOT NULL,              -- JSON: id, nickname, type, …
  monarch_account    TEXT,                       -- JSON: id, displayName; NULL when unmapped
  monarch_user_id    TEXT,                       -- household the mapping was made in (§4.4)
  sync_enabled       INTEGER NOT NULL DEFAULT 1,
  settings           TEXT NOT NULL DEFAULT '{}', -- JSON: per-account settings
  progress           TEXT NOT NULL DEFAULT '{}', -- JSON: lastSyncDate, balanceCheckpoint, …
  cardholders        TEXT NOT NULL DEFAULT '{}', -- JSON
  revision           INTEGER NOT NULL DEFAULT 1,
  updated_at         INTEGER NOT NULL,
  PRIMARY KEY (integration_id, source_account_id)
);

CREATE TABLE holdings_mappings (
  integration_id     TEXT NOT NULL,
  source_account_id  TEXT NOT NULL,
  security_key       TEXT NOT NULL,
  mapping            TEXT NOT NULL,              -- JSON
  PRIMARY KEY (integration_id, source_account_id, security_key)
);

-- The dedup record
CREATE TABLE uploaded_refs (
  integration_id     TEXT NOT NULL,
  source_account_id  TEXT NOT NULL,
  ref_id             TEXT NOT NULL,              -- e.g. rb-tx:{hash} or a reference number
  tx_date            TEXT,
  merchant           TEXT,                       -- display only; see §9
  state              TEXT NOT NULL,              -- 'uploading' | 'uploaded'
  sync_id            TEXT NOT NULL,
  recorded_at        INTEGER NOT NULL,
  PRIMARY KEY (integration_id, source_account_id, ref_id)
);
CREATE INDEX uploaded_refs_by_date
  ON uploaded_refs (integration_id, source_account_id, tx_date DESC);

-- Cross-device sync locks
CREATE TABLE leases (
  integration_id     TEXT NOT NULL,
  source_account_id  TEXT NOT NULL,
  lease_id           TEXT NOT NULL,
  holder             TEXT NOT NULL,              -- device label, for the "already syncing" message
  expires_at         INTEGER NOT NULL,
  PRIMARY KEY (integration_id, source_account_id)
);

CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);  -- schema version, import record
```

Notes:

- **Retention** stays as today: `transactionRetentionDays` (default 91) and
  `transactionRetentionCount` (default 1000) per account. The Durable Object
  applies it on every write and from a daily alarm, so the client no longer
  trims the list.
- **JSON columns** keep the account shape the client already uses, so the
  first client version can map the old entries across one to one. Fields can
  move to columns later without changing the API.
- **Schema migrations** run inside each Durable Object when it starts,
  keyed by `meta.schema_version`.

---

## 6. API

JSON over HTTPS, versioned under `/v1`. All paths are scoped to the signed-in
user; there is no user ID in any URL.

### 6.1 Endpoints

```
GET    /v1/me                                         → user, linked identities
DELETE /v1/me                                         → delete the user and all data
GET    /v1/export                                     → everything, as JSON

GET    /v1/integrations/:i                            → config, category mappings, accounts (no refs)
PATCH  /v1/integrations/:i/config            If-Match → new revision
PUT    /v1/integrations/:i/category-mappings/:key     → upsert one mapping
DELETE /v1/integrations/:i/category-mappings/:key

PUT    /v1/integrations/:i/accounts/:a       If-Match → create or replace (mapping step)
PATCH  /v1/integrations/:i/accounts/:a       If-Match → change settings / progress / cardholders
DELETE /v1/integrations/:i/accounts/:a

POST   /v1/integrations/:i/accounts/:a/lease          → 201 lease | 409 held by {holder} until {time}
PUT    /v1/integrations/:i/accounts/:a/lease/:id      → refresh
DELETE /v1/integrations/:i/accounts/:a/lease/:id      → release

POST   /v1/integrations/:i/accounts/:a/refs/check     { ids } → { known: [{ id, state }] }
POST   /v1/integrations/:i/accounts/:a/refs           { syncId, state, refs } → recorded count
GET    /v1/integrations/:i/accounts/:a/refs?cursor=   → page of refs (settings list)
DELETE /v1/integrations/:i/accounts/:a/refs           { ids } | { all: true }

POST   /v1/import                                     → one-time import of GM data (§8)
```

### 6.2 Write semantics

- **Optimistic concurrency for settings and accounts.** Reads return a
  `revision`. Writes send `If-Match: {revision}`; a stale revision gets `412`
  with the current row. The client applies its change to the current row and
  retries. If the same field changed on both sides, it asks the user. Nothing
  is ever silently overwritten, unlike the last-write-wins of the earlier
  designs.
- **Refs are a set.** Recording refs is idempotent (keyed by `ref_id`) and
  commutative, so the same request can be retried any number of times and two
  devices never conflict. Refs are only removed by an explicit delete, or by
  retention.
- **Progress fields are monotonic where that makes sense.** `lastSyncDate` only
  moves forward unless the request explicitly says otherwise (the
  invalid-transaction rule in `invalidTransactions.ts` holds it back on
  purpose).
- **Leases** expire unless refreshed. A sync refreshes every 30 seconds, as the
  GM lock does today; an abandoned lease clears within minutes. The lease is
  checked on every ref write, so a sync whose lease has expired cannot record
  refs another device's sync has since taken over.

---

## 7. Sync flow

```
 1. POST lease                          409 → "already syncing on {holder}", stop
 2. GET integration state               401 → sign-in prompt, stop
 3. fetch source transactions, reconcile pending (unchanged)
 4. POST refs/check (candidate IDs)     drop known IDs (both states)
 5. POST refs {state: 'uploading'}      ← intent recorded before anything reaches Monarch
 6. upload CSV to Monarch
 7a. success → POST refs {state: 'uploaded'}
 7b. Monarch rejected → DELETE refs (the intent)
 8. PATCH account progress (lastSyncDate, checkpoints) with If-Match
 9. DELETE lease
```

### 7.1 Recording intent before uploading (step 5)

The dangerous moment is after Monarch accepts an upload and before the backend
records it: a lost record means a duplicate on the next sync. Recording an
`uploading` intent first closes that gap:

- If step 7a fails (network drop, tab closed), the refs stay `uploading`. The
  next sync, on any device, treats them as already uploaded and does not upload
  them again.
- A stale `uploading` ref (its lease long expired) is shown in settings as
  **Not confirmed**, with the option to forget it so it uploads on the next
  sync. That is the one manual path left, and it errs towards a missing
  transaction, which the user can see and fix, rather than a duplicate.
- Step 7a retries with backoff while the page is open. The sync is reported as
  successful only once 7a is confirmed.

The pending-in-Monarch check shipped in 11.2.0 stays as a second line of
defence for pending transactions.

### 7.2 When the backend is unavailable

- **Before step 5:** the sync stops with "Can't reach Monarch Uploader's
  service" and uploads nothing.
- **Between 5 and 7a:** the intent covers the gap, as above.
- **Settings:** shown read-only with the same message; edits are not queued
  locally, because a local queue in GM storage would reintroduce the problem
  this design removes.

### 7.3 Requests per sync

About 7–9 small requests per account, against tens to hundreds of requests to
the institution and Monarch. Latency to a Durable Object is expected to be tens
of milliseconds. Phase 0 measures it.

---

## 8. Client changes

### 8.1 State store

Today every read is a synchronous `GM_getValue` (49 sites in 22 files) behind
`accountService` (138 calls in 31 files) and `configStore`. Making every call
site asynchronous at once would touch most of the codebase. Instead:

- **Snapshot reads.** A new `stateStore` loads an integration's state with one
  `GET /v1/integrations/:i` when a sync starts or settings open, and keeps it
  in memory for that operation. `accountService` and `configStore` keep their
  synchronous getters, now reading the snapshot.
- **Write-through writes.** Setters become asynchronous: send to the backend,
  await the confirmation, then update the snapshot. Writes are far fewer than
  reads and mostly sit in code that is already asynchronous (sync steps,
  settings handlers).
- **The dedup store becomes an API.** `filterDuplicate*` calls `refs/check`
  instead of reading the whole list; `uploadTransactionsAndSaveRefs` gains the
  intent and confirm steps.
- **Locks.** `syncLock.ts` becomes a client for `/lease`.

`src/api/backend.ts` holds the HTTP client (`GM_xmlhttpRequest`, `401`/`412`/`409`
handling, retries); `src/services/common/stateStore.ts` holds the snapshot and
write-through logic.

### 8.2 Caching

There is no persistent cache in this design. Every sync and settings view
reads fresh state with one request. A GM-backed cache could only help with
rarely changing data (category mappings, account mappings), and it would bring
back two problems this design removes: writes a manager can drop, and data
that is out of date on a second device. Revisit only if Phase 0 or production
latency shows a real cost; it would then be a read-through cache validated by
`revision` on every use, never a source of truth.

### 8.3 Version

The new `@connect` and the change in storage make this a major version
(AGENTS.md). Removing the GM state code paths is a later major version.

---

## 9. Privacy and security

### 9.1 What the backend holds

Account nicknames and types; Monarch account IDs and names; per-account
settings; last sync dates and balance checkpoints (balances); cardholder names;
category and holdings mappings; and, for the retention window, uploaded
transaction IDs with their dates and merchant names. No institution or Monarch
credentials, no full transactions, no statements.

### 9.2 Commitments

- **Minimization.** `merchant` in `uploaded_refs` exists only for the settings
  list. Decide in Phase 1 whether to keep it or drop it.
- **Deletion and export** from the first release (`DELETE /v1/me`,
  `GET /v1/export`), plus a privacy notice describing all of §9.1.
- **Isolation** by Durable Object per user (§3.1); no endpoint takes a user ID.
- **Encryption** at rest by the platform. Client-side encryption of the JSON
  columns is an open question (§11): it would protect data from the operator,
  but the key would need a passphrase, because ADR-010 rules out storing it.
- **Abuse limits.** Per-user and per-IP rate limits in the Worker, plus size
  limits on every request body.
- **Logs** hold user IDs and request shapes, never request bodies.

---

## 10. Phases

| Phase | Scope | Exit criteria |
|---|---|---|
| **0. Spike** | Minimal Worker with a cookie session; a test userscript calling it through `GM_xmlhttpRequest`; a trial of sign-in options B and C (§4.1) | Cookie sending verified (or the §4.3 fallback chosen) on Violentmonkey and Tampermonkey in Brave, Chrome, Edge and Firefox; Durable Object latency measured from Canada; sign-in option chosen and recorded in an ADR |
| **1. Backend MVP** | Sign-in, Durable Object schema, §6 API, retention alarms, leases, import, export, delete; staging and production environments | API tests pass; a load test of one sync per account per user meets latency targets |
| **2. One integration** | `stateStore`, backend client, sign-in UI; Rogers Bank on the backend behind a development-mode flag; import for that integration | Rogers Bank syncs from two browsers without duplicates; a forced sleep and lost tab no longer duplicate |
| **3. All integrations** | Modular integrations, then Questrade, Wealthsimple, Canada Life; import for all; GM state read only for import | Major release; GM state no longer written |
| **4. Clean up** | Delete imported GM state after two successful syncs (as legacy migrations do today); remove the 11.2.0 sleep warning if Phase 2 shows it is no longer needed | GM storage holds only §2's device-local keys |
| **5. Later** | Sync history, device list, mobile app | — |

### Import (phases 2–3)

On first sign-in, each device sends its GM state for every integration to
`POST /v1/import`. The backend merges:

- **Refs:** union, so no device's record is lost.
- **Accounts and settings:** the first import wins. Later imports from other
  devices fill only missing accounts and fields, and the response lists any
  differences so the uploader can show them.
- **Records:** the import is recorded in `meta`, and the device keeps a local
  marker. GM state is then read-only until it is deleted in Phase 4.

---

## 11. Open questions

1. **Who runs sign-in** (§4.1: own code, a library, or a managed identity
   service such as Supabase Auth)? Decided in Phase 0.
2. **Identity providers:** Google only at first, or Google plus GitHub? Apple
   matters once the mobile app exists.
3. **Merchant names** in `uploaded_refs`: keep them for the settings list, or
   drop them for minimization?
4. **Client-side encryption:** worth a passphrase prompt for users?
5. **Repository layout:** the Worker in this repository (`backend/`, sharing
   TypeScript types) or a separate one?
6. **Domain and branding** for the service and its sign-in pages.
7. **Costs and limits:** free tier only, or a paid plan sized by Phase 1
   measurements? Is there a per-user cap on accounts and refs?
8. **Monarch household check** (§4.4): block, or only warn?

---

## 12. Related documents

- [ADR-011: Uploader State Lives in a Hosted Backend](../decisions/011-uploader-state-lives-in-a-hosted-backend.md)
- [ADR-010: Credentials Are Never Stored](../decisions/010-credentials-are-never-stored.md)
- [ADR-007: Monarch Session Cookie Auth](../decisions/007-monarch-session-cookie-auth.md)
- [Cloud Sync Design](cloud-sync.md) — superseded by this document
- [Mobile App — Backend](mobile-app/backend.md) — its role for the backend stands; its technology and API are superseded by this document
- [Metrics & Instrumentation](metrics-and-instrumentation.md) — shares the sign-in question

# Adding a New Integration — Step-by-Step Runbook

> **Status:** Active  
> **Updated:** 2026-12-31  
> **Author:** @meseer  

> **AI agents:** run the `add-integration` skill (`.agents/skills/add-integration/`). It drives discovery in Chrome, the decisions to settle with the user, live UI polish and shipping, and follows this runbook for conventions and code. This runbook stays the source of truth: if the two disagree, fix the skill.

> **Reference implementations:** See `src/integrations/mbna/`, `src/integrations/pcfinancial/`, `src/integrations/neo/` and `src/integrations/ia/` (no JSON API: HTML balance page and xlsx export).
> All patterns here are derived from working code — not aspirational designs.
>
> **Architecture reference:** See [`design/modular-integration-architecture.md`](../design/modular-integration-architecture.md) for the "why" behind each pattern.
>
> **Credentials are never stored** ([ADR-010](../decisions/010-credentials-are-never-stored.md)). Stage 2 shows the allowed ways to get them.
>
> **The repository is public.** Nothing from a real account (IDs, names, balances, amounts, tokens) may appear in code, tests, fixtures, docs, commits or PRs. Keep a living, anonymized plan at `docs/design/integration/{name}-integration-plan.md` from the start (see `docs/design/integration/ia-integration-plan.md`).

---

## Overview

Each integration lives entirely in `src/integrations/{name}/` and is registered via the build-time barrel (`src/integrations/index.ts`) and userscript metadata (`src/userscript-metadata.cjs`). The rest of the system discovers it through the registry — you do **not** modify any shared service maps or config files.

```
src/integrations/{name}/
├── manifest.ts                    # Single source of truth for all metadata
├── index.ts                       # Barrel: exports manifest + factories + hooks
├── source/                        # Institution-specific, sink-agnostic
│   ├── api.ts                     # API client factory
│   ├── auth.ts                    # Auth/session handler factory
│   ├── accountSource.ts           # Loads an account once, for every sink
│   ├── facts.ts                   # The account in the shape that all institutions share
│   ├── injectionPoint.ts          # UI injection config (selectors, page modes, containerStyle)
│   └── balanceReconstruction.ts   # (optional) Balance reconstruction logic
└── sinks/
    └── monarch/                   # Monarch-specific transformation
        ├── index.ts               # Barrel re-export
        ├── transactions.ts        # Transaction processing + category resolution
        ├── balanceFormatter.ts    # (optional) Balance history sign convention
        ├── pendingMatching.ts     # (optional) Pending ↔ settled matching helpers (Stage 8)
        └── syncHooks.ts           # SyncHooks implementation for the orchestrator
```

**The golden rule:** Do NOT add entries to `src/core/config.ts`, `src/core/integrationCapabilities.ts`, `src/services/common/accountService.ts`, or `src/services/common/configStore.ts`. All metadata lives in the manifest and is discovered via the registry.

---

## Development approach: incremental milestones

Build the integration in stages. Each stage ends with a concrete, browser-testable validation before adding the next layer of complexity.

| Stage | What you build | What you can validate |
|-------|---------------|----------------------|
| 0 | API & page discovery | Auth mechanism, minimal headers, and deterministic API endpoints identified |
| 1 | Manifest + stubs + registration | UI container appears on institution site; settings tab appears |
| 2 | Auth detection | Connection status shows "Connected" |
| 3 | Account discovery | Accounts listed and mappable in settings |
| 4 | Balance sync | Balance uploads to Monarch |
| 5 | Credit limit sync *(credit cards only)* | Credit limit appears in Monarch |
| 6 | Settled transactions | Transactions upload; re-upload does not duplicate |
| 7 | Balance reconstruction *(optional, [separate file](adding-a-new-integration-optional-stages.md))* | First-sync date picker appears with suggestion; history uploads |
| 8 | Pending transactions *(optional, same file)* | Pending appear tagged; each settles in place on a later sync, verified on real transactions over several days |
| 9 | Category mappings *(optional, same file)* | Category mapping UI appears; mapped categories apply |
| 10 | Tests + build validation | All tests pass, build succeeds |

---

## Stage 0 — API & page discovery

**Goal:** Before writing code, identify how the institution's web app authenticates, which backend API endpoints return account and transaction data, and where the uploader card belongs on the page.

### 0.1 Find the richest stable data source

Most banking web apps are SPAs backed by JSON or GraphQL APIs. **Query those endpoints directly** to discover accounts, balances, credit limits, account open dates and transactions. Open DevTools → **Network** (filter `Fetch/XHR`) while logging in and walking the dashboard and each account view. Look for:

1. Account list / configuration (product types, account IDs, nicknames)
2. Card list (masked card numbers / last 4 digits, cardholder info)
3. Account details / summary (current balance, credit limit, `dateOpened`)
4. Posted and pending/authorized transactions (pagination parameters, date fields, unique IDs, debit/credit sign convention)
5. Exports (CSV, xlsx, OFX) and the requests that produce them

Choosing between sources:

- **An API exists:** use it. Don't scrape the rendered DOM or rely on passively intercepting page traffic for data an endpoint returns.
- **No API:** compare the export and the HTML view **field by field** before choosing. Exports are sometimes poorer than the page (missing descriptions, sub-accounts, units, time of day) and sometimes richer. Use the one with more information, or combine them (iA: xlsx for transactions, HTML for the balance and the contribution-type split). Record the comparison in the plan.
- Scraping the rendered DOM of an SPA is the last resort; prefer the server response behind it.

### 0.2 Determine the auth mechanism (preferred source first)

Find what authenticates the data requests, then use the first source that has it (see [Stage 2](#stage-2--auth-detection) and [ADR-010](../decisions/010-credentials-are-never-stored.md)):

1. **Page storage, read on demand (Approach B).** Inspect DevTools → **Application** → `Session Storage` and `Local Storage`. SPAs often keep the access token, CSRF token or correlation ID there (e.g., PC Financial's `CREDENTIALS` and `UVCRLID` in `sessionStorage`). Preferred: no network hooks, works immediately on page load, and the connection state is known without a probe request.
2. **Cookies (Approach B for readable cookies, Approach A for HttpOnly).** A readable cookie is read on demand (Wealthsimple). HttpOnly session cookies are sent by the browser and can't be inspected (MBNA, Neo, iA): connection status then needs a probe request, and requests from another host the UI appears on may arrive without them — test that.
3. **In-memory capture of the page's request headers (Approach C).** Last resort: only when the value is nowhere in storage or cookies. It patches `fetch`/`XMLHttpRequest` and only works once the page has made a request (Rogers Bank).

Also note what a signed-out or expired session returns (401, redirect to login, an HTML error page), so the API client can report "signed out" rather than a parse error.

### 0.3 Minimize request headers by elimination

Banking SPAs often attach 15–30 custom headers to every request (analytics IDs, device fingerprints, marketing group IDs, trace IDs). Do not blindly copy or intercept all of them:

1. Copy a working API request from DevTools as `curl`.
2. Strip suspect headers (`fingerprint`, `mcid`, `groupid`, `origin`, `referer`, analytics headers) one by one or in batches and replay the request.
3. Keep only the headers that the backend actually validates (plus standard correlation/trace UUIDs that you can generate via `crypto.randomUUID()`).
4. If the backend validates a per-request nonce or timestamp header and occasionally returns a transient verification error (e.g., `HTTP 400 invalid_verifier`), implement a small retry loop (2–3 attempts) that regenerates a fresh nonce per attempt.

### 0.4 Inspect the dashboard DOM for the injection point

While in DevTools → **Elements**, locate a stable container on the dashboard where the uploader card fits naturally (e.g., right after a quick-actions bar or sidebar summary). Copy the computed CSS rules (`background`, `border`, `border-radius`, `box-shadow`, `padding`) of adjacent cards on the page so you can match the native look via `containerStyle` in `injectionPoint.ts`.

---

### 0.5 Confirm IDs are stable across login sessions

Deduplication and account mapping store IDs and compare them on every sync, so the IDs must not change. PC Financial's transaction, account and card IDs were regenerated **per login session**: they matched across requests and reloads, and dedup broke only after the user logged in again.

Fetch accounts and transactions, log out and back in, fetch again and compare. Use the first field that stays the same (PC Financial: `pcbTransactionNumber`, `ledgerAccountNumber`). If none does, generate the ID by hashing language-independent fields (date, amount, account key, kind) plus an occurrence index for identical rows on one day, as iA does with `generatePendingTransactionId`.

### 0.6 Signs, dates and languages

- Find which field gives a transaction's direction (PC Financial: `debitCredit`, not the sign of the amount). Monarch: money out negative, money in positive.
- Find the time zone of every date and timestamp field, per transaction stage: `Z`, the institution's zone (often Eastern), the user's, or the merchant's. Derive dates from full timestamps where they exist and convert them to the user's local date (PC Financial evening purchases otherwise land a day late). Date-only values keep their written date. Time zones are the most common source of off-by-one-day bugs; check late-evening transactions.
- **English is required.** Other languages the site offers are optional to support, but never derive keys or IDs from localized text, so switching language can't create duplicates or break account matching.

---

## Stage 1 — Manifest + stubs + registration

**Goal:** Get the extension to load on the institution's website and the tab to appear in the settings modal. Nothing needs to work yet — this validates the wiring.

### 1.1 Create the manifest

`src/integrations/{name}/manifest.ts` is the **single source of truth** for everything the core needs about this integration.

```ts
import type { IntegrationAccountDefaults, IntegrationManifest } from '../types';

const CREDIT_DEFAULTS: IntegrationAccountDefaults = {
  defaultType: 'credit',
  defaultSubtype: 'credit_card',
  accountType: 'credit',
  invertBalance: false,
};

const DEPOSITORY_DEFAULTS: IntegrationAccountDefaults = {
  defaultType: 'depository',
  defaultSubtype: 'checking',
  accountType: 'depository',
  invertBalance: true,
};

const manifest: IntegrationManifest = {
  // ── Identity ──────────────────────────────────────────────
  id: 'mybank',            // lowercase, no spaces, used as storage key prefix
  displayName: 'My Bank',  // shown in settings modal tab and UI
  faviconDomain: 'mybank.ca', // domain for Google Favicon API

  // ── Site matching ─────────────────────────────────────────
  // matchDomains is used for site detection (window.location.hostname).
  matchDomains: ['online.mybank.ca'],
  matchUrls: ['https://online.mybank.ca/*'], // informational, also add to src/userscript-metadata.cjs

  // ── Storage keys ──────────────────────────────────────────
  // Declare ALL storage keys here. Do NOT add them to src/core/config.ts.
  storageKeys: {
    accountsList: 'mybank_accounts_list',
    config: 'mybank_config',
    cache: null,
  },

  // ── Default lookback period ───────────────────────────────
  defaultLookbackDays: 30,

  // ── Config schema ─────────────────────────────────────────
  configSchema: {
    auth: [],  // non-secret session status only, never credentials (ADR-010)
    settings: ['lookbackDays'],
    hasCategoryMappings: false,  // set true in Stage 9
    hasHoldingsMappings: false,
  },

  // ── Capabilities ──────────────────────────────────────────
  // Start with everything false. Enable each flag as you implement the feature.
  capabilities: {
    hasTransactions: false,          // enable in Stage 6
    hasDeduplication: false,         // enable in Stage 6
    hasBalanceHistory: true,         // nearly always true
    hasCreditLimit: false,           // enable in Stage 5 (credit cards only)
    hasHoldings: false,
    hasBalanceReconstruction: false, // enable in Stage 7
    hasCategorization: false,        // enable in Stage 9
  },

  // accountKeyName: key under which source account data is stored
  // in the consolidated accounts list entry. Convention: {id}Account
  accountKeyName: 'mybankAccount',
  settings: [
    // Add settings as you implement each stage:
    // { key: 'storeTransactionDetailsInNotes', default: false },   // Stage 6
    // { key: 'transactionRetentionDays', default: 91 },            // Stage 6
    // { key: 'transactionRetentionCount', default: 1000 },         // Stage 6
    // { key: 'invertBalance', default: false },                    // Stage 4/7
    // { key: 'includePendingTransactions', default: true },        // Stage 8
    // { key: 'skipCategorization', default: false },               // Stage 9
  ],

  // Used when auto-creating a Monarch account during first setup.
  // Checking/savings:  defaultType: 'depository', defaultSubtype: 'checking'/'savings'
  // Credit cards:      defaultType: 'credit', defaultSubtype: 'credit_card', accountType: 'credit'
  // Investment:        defaultType: 'investment', defaultSubtype: 'brokerage'
  accountCreateDefaults: CREDIT_DEFAULTS,

  // Optional: when an institution offers multiple account types (e.g. both
  // checking/depository and credit card accounts), resolve defaults per account:
  accountDefaultsForAccount(account: Record<string, any> | null | undefined): IntegrationAccountDefaults {
    const type = String(account?.type || account?.raw?.type || '').toUpperCase();
    if (type === 'CHECKING' || type === 'DEPOSITORY') {
      return DEPOSITORY_DEFAULTS;
    }
    return CREDIT_DEFAULTS;
  },

  brandColor: '#333333',
  logoCloudinaryId: null, // see note below on capturing the Cloudinary logo ID

  uiExtensions: {
    showTokenExpiry: false,
    showTestingSection: false,
  },
};

export default manifest;
```

**Closed accounts (`accountClosure`):** Set it when closed accounts disappear from the list, or stay listed with a status (then also implement the `isAccountClosed` hook). `getAccountsSummary()` must return every open account or throw; a partial list would make open accounts look closed.

```typescript
accountClosure: { finalSync: true, confirm: true, closeInMonarch: 'offer' },
```

- `finalSync`: use it when the institution still answers for a closed account. Throw `SourceNoDataError` (`src/core/sourceErrors.ts`) when it answered with nothing, never for a failed request.
- `confirm`: turn it off only when "not listed" always means "closed".
- `describeMissingAccounts` (optional hook): your own wording and closing date for the question.

See Questrade (final sync) and Canada Life (own wording, no final sync), and [Account Closure](../design/modular-integration-architecture.md#account-closure).

**Multi-account-type institutions (`accountDefaultsForAccount`):** If an institution supports only one account type (e.g., credit cards only), `accountCreateDefaults` alone is sufficient. If it supports both depository and credit card accounts (like PC Financial or Neo Financial), implement `accountDefaultsForAccount(account)` so new Monarch accounts get the right type/subtype and per-account `invertBalance` default automatically.

**Setting `logoCloudinaryId` and `brandColor`:**
- `brandColor` sets the header background color of the injected uploader card. Pick a dark or brand-appropriate hex color that contrasts well with white text and blends with the institution's dashboard.
- `logoCloudinaryId` applies an account icon in Monarch when the user creates a new Monarch account during first sync. To obtain one: upload the institution's logo to an account in Monarch Money while watching DevTools → Network (`graphql`), inspect the `Common_SetAccountLogo` mutation payload, and copy `variables.input.cloudinaryPublicId` (e.g., `'production/account_logos/.../...'`).

**Other optional manifest fields:**
- `logoUrl` — icon for the settings tab and account cards, instead of the Google favicon service (which is blurry for sites with a 16px favicon). A small SVG data URL is crisp and needs no network; check it loads under the institution's CSP. A lettermark reads better than a full logo at this size.
- `shortName` — short institution name for the status lines ("iA: Connected") when `displayName` is long.
- `accountCreateDefaults.balanceOnlyTracking: true` — the account-creation dialog offers balance tracking only, for accounts without holdings.

**Capability flags decision guide:**

| Flag | Set `true` when... |
|------|-----------------|
| `hasTransactions` | Institution API returns transaction lists |
| `hasDeduplication` | Transactions have a stable unique ID per transaction |
| `hasBalanceHistory` | You can fetch the current account balance (nearly always) |
| `hasCreditLimit` | Credit card account with a credit limit field |
| `hasHoldings` | Investment account with position/holdings data |
| `hasBalanceReconstruction` | Historical statement closing balances are available |
| `hasCategorization` | Institution provides a merchant category field to map |

**`txIdPrefix`** — only add when implementing Stage 8. Format: `'{id}-tx'` (e.g., `'mbna-tx'`).

**`categoryConfig`** — only add when enabling `hasCategorization: true` in Stage 9:
```ts
categoryConfig: {
  sourceLabel: 'Bank Category',
},
```

### 1.2 Create the injection point

`src/integrations/{name}/source/injectionPoint.ts` tells the generic UI manager where to inject the uploader UI on the institution's page and how to style the card wrapper.

```ts
import type { IntegrationInjectionPoint } from '../../types';

const injectionPoint: IntegrationInjectionPoint = {
  selectors: [], // global fallback; prefer pageModes

  isSPA: true, // true for Angular/React/Vue SPAs (nearly all modern bank sites)

  pageModes: [
    {
      id: 'dashboard',
      urlPattern: /\/dashboard\/?$/, // matched against location.hash || location.pathname (not the host)
      uiType: 'all-accounts',   // informational; use selectAccounts (below) to narrow a page's upload
      selectors: [
        { selector: '.quick-actions-container', insertMethod: 'insertAfter' },
        { selector: 'header', insertMethod: 'append' }, // fallback
      ],
    },
  ],

  appPagePatterns: [/dashboard/, /account\//],
  skipPatterns: [/sign-in/, /login/, /sso/, /loading/],

  // DOM ID for the injected UI container — must be globally unique
  containerId: 'monarch-uploader-mybank',

  // Optional: override outer card styles to match the institution's native cards
  containerStyle: {
    borderRadius: '12px',
    border: '1px solid rgba(0, 0, 0, 0.1)',
    boxShadow: 'none',
    padding: '12px',
  },
};

export default injectionPoint;
```

**Finding the right selectors:** Open browser DevTools on the institution's site while logged in. Prefer `data-testid` attributes or semantic elements over framework-generated attributes (such as Angular's `[_ngcontent-...]`). List multiple fallback selectors in priority order — the UI manager tries them top-to-bottom.

**Restyling the card's contents (`customCss`):** `containerStyle` covers the card and the button colour. For the rest (title, status box, button shape), add a stylesheet with `customCss`: start every selector with the container ID and use `!important` to beat the inline styles. A connected status line carries `data-connected="true"`. See `src/integrations/questrade/`.

**Sites that render in shadow roots (`shadowDom`):** If the page's content sits inside open shadow roots (`document.querySelector` finds nothing, DevTools shows `#shadow-root (open)`), set `shadowDom: true`. Selectors then match inside them, and the card is put back when the site re-renders and drops it. See `src/integrations/questrade/`.

**Containers without a stable selector (`ancestorLevels`, `last`):** When only something inside the container has a stable label or test ID, select that and climb with `ancestorLevels`; the selector is skipped if that reaches `<body>`. `last: true` takes the last match instead of the first visible one. See `src/integrations/wealthsimple/`.

**Sites that drop the card when they re-render (`restoreWhenRemoved`):** Set it to have the card put back without `shadowDom`, which implies it.

**Matching native card styling (`containerStyle`):** Use `containerStyle` to override the default white box (`borderRadius`, `border`, `background`, `boxShadow`, `padding`) so the injected card matches adjacent widgets on the page.

**`pageModes`:** Use one mode per place the uploader appears. Patterns are matched against `location.hash || location.pathname`, never the host, so a mode for another host is told apart by its path; never put a person's or account's number in a pattern (use `\d+`). Each mode can set its own:

- `containerStyle` — merged over the global one, for pages that look different (iA's two hosts). It also takes `buttonColor`, for sites whose actions aren't green, and `width` (default `100%`): `width: 'auto'` with `margin: '0 0 0 auto'` puts a card at the right end of a page's flex row.
- `layout` — `'compact'` for narrow cards (title on top, status left, button right), `'bar'` for a full-width strip (title and status left, button right), or `'inline'` for one short row (title, status, button) that sits inside a page's own flex row or toolbar without making it taller; `inline` sizes to its content and hides the version badge too. All three hide the redundant subtitle. Omit for the default stacked card.
- `uploadLabel` — the button's text on that page, instead of "Upload to Monarch".
- `selectAccounts(accounts, url)` — on a page about one account, return only the accounts an upload there should sync (from the discovered list and `location.hash || location.pathname`). An empty result refreshes the account list once, then fails the upload with a message rather than syncing everything. TD WebBroker's account page uses it to sync only the account (currency side) it shows.

**Optional card features (`manifest.uiExtensions`):** `accountGroups` (a menu next to the button that syncs one kind of account), `showTokenExpiry` (counts down `expiresAt` from `auth.checkStatus()`), `refreshAccountsOnUpload`, `showSkippedAccounts` and `uploadFromDate`. All are off by default.

**Match the institution's own design.** Copy the neighbouring cards' background, border, radius, shadow, padding, font and action colour; sites differ completely (Wealthsimple vs iA). Prototype in the live page before writing code, and check a narrow window.

### 1.3 Create stub files

**`src/integrations/{name}/source/api.ts`:**
```ts
import type { HttpClient, IntegrationApi, IntegrationAuth } from '../../types';

export function createApi(_httpClient: HttpClient, _auth: IntegrationAuth | null): IntegrationApi {
  return {};
}
```

**`src/integrations/{name}/source/auth.ts`:**
```ts
import type { IntegrationAuth, StorageAdapter } from '../../types';

export function createAuth(_storage?: StorageAdapter): IntegrationAuth {
  return {
    checkStatus() { return { authenticated: false }; },
    getCredentials() { return null; },
  };
}
```

**`src/integrations/{name}/source/accountSource.ts`** loads an account once, for every sink ([ADR-021](../decisions/021-load-once-and-give-to-every-sink.md)):
```ts
import type { AccountSource } from '../../accountSource';

const source: AccountSource = {
  open: (_api, { accountId, displayName }) => ({
    async describe() {
      return { institution: 'mybank', number: accountId, name: displayName, type: 'other', currency: 'CAD' };
    },
    async load(_start, { onProgress }) {
      onProgress('Fetching...');
      return {
        rows: () => ({ settled: [], pending: [], metadata: {} }),
        balance: () => null,
        toFacts: async (from) => ({
          from: from.slice(0, 7),
          complete: true,
          transactions: [],
          balances: [],
          skipped: [],
        }),
      };
    },
  }),
};
export default source;
```

**`src/integrations/{name}/sinks/monarch/syncHooks.ts`** has what only Monarch needs, and can't ask the institution for anything. All required hooks must exist even as stubs:
```ts
import type { SyncHooks } from '../../../types';

const syncHooks: SyncHooks = {
  processTransactions(_settled, _pending, _options) {
    return { settled: [], pending: [] };
  },
  getSettledRefId(_tx) { return ''; },
  getPendingRefId(_tx) { return ''; },
  async resolveCategories(transactions, _accountId) { return transactions; },
  buildTransactionNotes(_tx, _options) { return ''; },
};
export default syncHooks;
```

**`src/integrations/{name}/sinks/monarch/index.ts`:**
```ts
export { default as syncHooks } from './syncHooks';
```

### 1.4 Create the integration barrel

`src/integrations/{name}/index.ts`:
```ts
import * as monarchMapperNs from './sinks/monarch';

export { default as manifest }       from './manifest';
export { createApi }                 from './source/api';
export { createAuth }                from './source/auth';
export { default as injectionPoint } from './source/injectionPoint';
export { default as source }         from './source/accountSource';

export const monarchMapper = monarchMapperNs;
export { default as syncHooks }      from './sinks/monarch/syncHooks';
```

### 1.5 Register in the build barrel

Edit `src/integrations/index.ts` — add the import and entry in `ALL`:

```ts
import * as mbna from './mbna';
import * as mybank from './mybank';    // ← ADD

const ALL: Record<string, IntegrationModule> = {
  mbna,
  mybank,                             // ← ADD
};
```

### 1.6 Add userscript metadata (`@match` and `@connect`)

Edit `src/userscript-metadata.cjs`:
1. Add the institution name to `@description`.
2. Add `@match https://<institution-web-domain>/*` so Tampermonkey injects the userscript on the institution's site.
3. Add `@connect <institution-api-domain>` so `GM_xmlhttpRequest` is permitted to call the institution's backend API (especially important when the API lives on a separate subdomain like `api.mybank.ca` or `app.pcfinancial.ca` while the web app is on `secure.pcfinancial.ca`).

### ✅ Milestone 1 validation

1. Build and install the userscript, then navigate to the institution's website
2. Browser console shows: `[integrationRegistry] Registered integration: mybank (My Bank)`
3. The uploader container appears on the page (empty/"not connected" is expected at this stage)
4. Open the settings modal — a "My Bank" tab appears automatically
5. No console errors about missing modules or failed imports

---

## Stage 2 — Auth detection

**Goal:** When the user is logged in, the connection status indicator shows "Connected."

**Credentials are never stored** ([ADR-010](../decisions/010-credentials-are-never-stored.md)).
A credential is anything that authenticates a request: auth/bearer tokens,
session and CSRF tokens, request-signing headers, device IDs used for auth, and
encoded IDs sent as auth headers. Use one of the three approaches below. Never
write a credential to GM storage (including `{id}_config`), never write to the
page's `localStorage`/`sessionStorage`/IndexedDB or set cookies, and never log
one. `test/guards/noStoredCredentials.test.js` fails the build if you do.

| Preference | Approach | Use when | Example |
|---|---|---|---|
| 1 | B. Read from the page on demand: **page storage** | The token is in the page's `sessionStorage` / `localStorage` | PC Financial, Questrade (`sessionStorage`), Canada Life (`localStorage`) |
| 2 | B. Read from the page on demand: **readable cookie** | The token is in a non-HttpOnly cookie | Wealthsimple |
| 2 | A. Probe-based | The session is in HttpOnly cookies the browser sends by itself | MBNA, Neo Financial, iA |
| 3 | C. Capture in memory | The token only appears in headers of the page's own requests | Rogers Bank |

Use the most preferred source that has the credential ([0.2](#02-determine-the-auth-mechanism-preferred-source-first)). With approach A, implement `api.checkConnection()` (one cheap request) so the upload button appears at once while the session is verified in the background, instead of waiting for full account discovery.

### Approach A: Probe-based (HttpOnly cookies)

Most modern bank sites use `HttpOnly` session cookies that cannot be read from JavaScript. MBNA uses this approach. `checkStatus()` returns `{ authenticated: true }` unconditionally, and the UI manager uses a real API call as a live connectivity probe — 200 = connected, 401/403 = not connected.

```js
export function createAuth(_storage) {
  return {
    checkStatus() {
      // HttpOnly cookies can't be read from JS.
      // The UI manager probes api.getAccountsSummary() to confirm real auth status.
      return { authenticated: true };
    },
    getCredentials() {
      // GM_xmlhttpRequest automatically forwards HttpOnly cookies
      // for same-origin requests — no manual Cookie header needed.
      return { autoManaged: true };
    },
  };
}
```

`getAccountsSummary()` (implemented in Stage 3) doubles as the auth probe. A 401/403 response triggers the "not connected" state in the UI.

### Approach B: Read the token from the page on demand

If the institution keeps its token somewhere the page can read (a non-HttpOnly
cookie, `localStorage` or `sessionStorage`), read it at the moment it is
needed. Do not copy it anywhere, and never write to the page's storage: it
belongs to the institution.

```js
const TOKEN_COOKIE = 'mybank_access';

/** Read the token from the page every time; nothing is cached or stored. */
function readTokenFromPage() {
  const prefix = `${TOKEN_COOKIE}=`;
  const cookie = document.cookie
    .split(';')
    .map((entry) => entry.trim())
    .find((entry) => entry.startsWith(prefix));
  return cookie ? decodeURIComponent(cookie.slice(prefix.length)) : null;
  // Or, for page storage: return sessionStorage.getItem('mybank.token');
}

export function createAuth(_storage) {
  return {
    checkStatus() {
      return { authenticated: Boolean(readTokenFromPage()) };
    },
    getCredentials() {
      const token = readTokenFromPage();
      return token ? { token } : null;
    },
  };
}
```

If the API rejects a token with a 401, remember that rejection in memory until
the page's value changes, rather than retrying the same token. Wealthsimple
does this in `src/integrations/wealthsimple/source/auth.ts`.

### Approach C: Capture from the page's own requests, held in memory

If the token only appears in the headers of the page's own API requests (e.g.,
`Authorization`, `X-Auth-Token`), capture it from those requests and keep it in
a variable for the current page. A reload starts empty and captures it again
from the page's next request.

```js
export function createAuth(_storage) {
  // Held in memory for this page only. Never write it to storage.
  let captured = null;

  function setupMonitoring() {
    const OriginalXHR = unsafeWindow.XMLHttpRequest;

    class InterceptedXHR extends OriginalXHR {
      open(method, url) {
        this._url = url;
        super.open(method, url);
      }

      setRequestHeader(name, value) {
        if (
          this._url?.includes('online.mybank.ca/api') &&
          (name === 'Authorization' || name === 'X-Auth-Token')
        ) {
          this.addEventListener('loadend', () => {
            if (this.status >= 200 && this.status < 300) {
              captured = { token: value };
            }
          });
        }
        super.setRequestHeader(name, value);
      }
    }

    unsafeWindow.XMLHttpRequest = InterceptedXHR;
  }

  return {
    setupMonitoring,
    checkStatus() {
      return { authenticated: captured !== null };
    },
    getCredentials() {
      return captured;
    },
    clearCredentials() {
      captured = null;
    },
  };
}
```

**`setupMonitoring()`** is part of the `IntegrationAuth` contract in `src/integrations/types.ts`. `src/index.ts` calls it at `@run-at document-start` for the integration whose `matchDomains` match the page, before the page's first request, and registers that same auth instance later. If you use approach A or B, omit it or leave it empty.

With approach C, also implement **`onStatusChange(listener)`**: call the listener whenever the captured credentials change, and return a function that removes it. The generic UI subscribes to it and re-checks the connection, so the upload button appears as soon as the page makes its first request. See `src/integrations/rogersbank/source/auth.ts` and `credentialCapture.ts` for a complete example.

### ✅ Milestone 2 validation

1. Navigate to the institution's site while already logged in
2. The connection status indicator shows green/connected
3. **Approach A:** check the console for a successful API probe call
4. **Approach B:** the API probe succeeds with the token read from the page; sign out and the next probe fails
5. **Approach C:** navigate to any page that triggers an API call, then check that the API probe succeeds with the captured token. After a reload, nothing is captured until the page makes its next API call
6. **All approaches:** in the userscript manager's storage view, no value contains the token and `mybank_config` has no `auth` section. `npm test` passes `test/guards/noStoredCredentials.test.js`

---

## Stage 3 — Account discovery

**Goal:** The institution's accounts appear in the settings modal and can be mapped to Monarch accounts. Mappings persist across page loads.

### 3.1 Implement account listing in the API

Add `getAccountsSummary()` to `source/api.js`. This also serves as the Approach A auth probe:

```js
import { parseJsonBody } from '../../../core/httpResponse';

export function createApi(httpClient, _auth) {
  async function mybankGet(path) {
    const response = await httpClient.request({
      method: 'GET',
      url: `https://online.mybank.ca/api${path}`,
      headers: { Accept: 'application/json' },
      // GM_xmlhttpRequest forwards cookies (including HttpOnly) automatically
    });

    if (response.status === 401 || response.status === 403) {
      throw new Error('Session expired. Please refresh the page and log in again.');
    }
    if (response.status === 404) {
      throw new Error(`Resource not found: ${path}`);
    }
    if (response.status >= 500) {
      throw new Error('Server error. Please try again later.');
    }
    if (response.status < 200 || response.status >= 300) {
      throw new Error(`API error: HTTP ${response.status}`);
    }
    return parseJsonBody(response.responseText, `MyBank API Error: ${path}`);
  }

  return {
    async getAccountsSummary() {
      const data = await mybankGet('/accounts');
      return (data.accounts || []).map((a) => ({
        accountId: a.id,
        displayName: `${a.productName} (${a.last4})`,
        endingIn: a.last4,
        cardName: a.productName,
        raw: a,
      }));
    },
    // Additional methods added in later stages
  };
}
```

Parse response bodies with the shared helpers in `src/core/httpResponse.ts`
rather than calling `JSON.parse` directly. `parseJsonBody` turns a non-JSON
success body (a WAF or CDN error page, a rate-limit page, a truncated body)
into an error that names the call and quotes a bounded excerpt of the body.
For a GraphQL API, pass the parsed body through `unwrapGraphQLData`, which
throws with the full `errors` array, and use `extractResponseErrorDetail` to
explain a non-2xx response.

### 3.2 Implement `buildAccountEntry` in syncHooks

This optional hook shapes what gets stored under `manifest.accountKeyName` in the accounts list:

```js
buildAccountEntry(account) {
  return {
    id: account.accountId,
    endingIn: account.endingIn,
    cardName: account.cardName,
    nickname: account.displayName,
  };
},
```

These stored fields appear in the settings modal account cards and are available to all sync stages.

### ✅ Milestone 3 validation

1. Open the settings modal → "My Bank" tab
2. Accounts from the institution are listed
3. Map one account to a Monarch account and save
4. Close and reopen settings — the mapping persists
5. `GM_getValue('mybank_accounts_list')` contains an entry with both `mybankAccount` and `monarchAccount` fields set

---

## Stage 4 — Balance sync

**Goal:** Clicking upload fetches the current balance and uploads it to Monarch. The last-sync date updates.

### 4.1 Implement `getBalance()` in the API

```js
async getBalance(accountId) {
  const data = await mybankGet(`/accounts/${accountId}/balance`);
  return {
    currentBalance: data.currentBalance ?? data.availableBalance ?? 0,
    currency: 'CAD',
    raw: data,
  };
},
```

Call it in `load()` of the source, and let `balance()` give what came. `hold()` keeps an error until the balance is needed, so that the other parts still work without it:

```ts
async load(_start, { onProgress }) {
  onProgress('Fetching...');
  const balance = await hold(() => api.getBalance(accountId));
  return { balance: () => balance().currentBalance, /* the rest as before */ };
},
```

No syncHook is needed for balance upload.

### 4.2 Keep the other stubs in place

At this stage `rows()` still returns empty arrays, and the orchestrator goes on to the balance upload.

Optionally add `{ key: 'invertBalance', default: false }` to `manifest.settings` if users might need to flip the sign.

### ✅ Milestone 4 validation

1. A Monarch account is mapped (Stage 3 done)
2. Click the upload button
3. Progress dialog appears; "Balance upload" completes without error
4. In Monarch, the account's balance updates to the current value
5. The last-sync date in settings updates
6. Sync again. The balance summary under the account shows the balance the previous sync uploaded, with that sync's date, then the current balance and the change (`$old (date) → $new (+$change / +%)`). The first sync shows only the current balance. The collapsed row summarizes the account by the Monarch type in `accountCreateDefaults.accountType`: change for `brokerage`, balance for the others

---

## Stage 5 — Credit limit sync *(credit cards only)*

**Goal:** The account's credit limit appears in Monarch.

### 5.1 Enable the capability

```js
capabilities: { hasCreditLimit: true },
```

### 5.2 Implement `getCreditLimit()` in the API

```js
async getCreditLimit(accountId) {
  const data = await mybankGet(`/accounts/${accountId}/balance`);
  return data.creditLimit ?? null;
},
```

Call it in `load()` of the source with `hold()`, and return it as `creditLimit`. No syncHook is needed. If this data comes from the same endpoint as the balance, load both with a single snapshot method, so that `load()` asks once (see MBNA's `getAccountSnapshot()`).

`readOnce(key, load)` from `src/core/readCache.ts` is only for answers that cover several accounts, such as the list of all of them. Nothing is kept after the sync or stored.
For Monarch's categories, pass `{ reuse: true }` to `getCategoriesAndGroups()`.

### ✅ Milestone 5 validation

1. Run an upload
2. In Monarch, the account shows a credit limit
3. The progress dialog includes "Credit limit sync" as a completed step

---

## Stage 6 — Settled transaction sync

**Goal:** Historical settled transactions upload to Monarch. Re-uploading the same date range does not create duplicates.

### 6.1 Enable capabilities and settings

```js
capabilities: {
  hasTransactions: true,
  hasDeduplication: true,
},
settings: [
  { key: 'storeTransactionDetailsInNotes', default: false },
  { key: 'transactionRetentionDays', default: 91 },
  { key: 'transactionRetentionCount', default: 1000 },
  { key: 'invertBalance', default: false },
],
```

### 6.2 Implement `getTransactions()` in the API

```js
async getTransactions(accountId, startDate, { onProgress } = {}) {
  const data = await mybankGet(
    `/accounts/${accountId}/transactions?from=${startDate}`
  );
  return {
    allSettled: data.transactions || [],
    allPending: [], // pending added in Stage 8
  };
},
```

For paginated endpoints, iterate pages inside this method. For statement-by-statement fetching (like MBNA), accumulate across statements and call `onProgress(current, total, label)` for each statement fetched.

**Cursor pagination and late-posting buffers:** When paginating reverse-chronological posted transactions using a continuation token or cursor, do not stop pagination the instant a transaction's date is older than `startDate`. Because transactions often post several days after their original transaction date, subtract a buffer (e.g., 7 days before `startDate`) before stopping pagination early, then filter the returned array to `date >= startDate`.

**Suggesting a default first-sync start date (`suggestStartDate`):** Even when an integration does not implement full balance reconstruction (Stage 7), you can implement `suggestStartDate(api, accountId)` on the source if the institution's account details endpoint returns the date the account was opened (e.g., `dateOpened: "2024-03-15"`). Returning `{ date: openedDate, description: 'Account open date' }` pre-populates the date picker on the user's first sync instead of defaulting to 90 days ago.

### 6.3 Create `sinks/monarch/transactions.js`

```js
import { applyMerchantMapping } from '../../../../mappers/merchant';
import { applyAutoCategory } from '../../../../mappers/category';

/**
 * Normalize raw MyBank transactions into orchestrator-compatible shape.
 *
 * Required output fields per transaction:
 *   date, merchant, originalStatement, amount, referenceNumber,
 *   isPending, pendingId, autoCategory
 *
 * Amount sign (Monarch convention): charges = negative, payments = positive.
 */
export function processMybankTransactions(settled, pending, options = {}) {
  const { includePending = false } = options;

  function processOne(tx, isPending = false) {
    return {
      date: tx.transactionDate || tx.postedDate || '',
      merchant: applyMerchantMapping(tx.description || ''),
      originalStatement: tx.description || '',
      amount: -(tx.amount || 0), // see sign convention table below
      referenceNumber: tx.referenceNumber || tx.transactionId || '',
      isPending,
      pendingId: null, // populated in Stage 8
      autoCategory: applyAutoCategory(tx.description || ''),
    };
  }

  return {
    settled: settled.map((tx) => processOne(tx, false)),
    pending: includePending ? pending.map((tx) => processOne(tx, true)) : [],
  };
}

export async function resolveMybankCategories(transactions, accountId) {
  const { resolveCategoriesForIntegration } = await import(
    '../../../../services/common/categoryMappingResolver'
  );
  return resolveCategoriesForIntegration('mybank', transactions, accountId);
}
```

**Amount sign convention** — inspect raw API responses in DevTools to determine:

| Institution returns | Code |
|---|---|
| Positive = charge, negative = payment | `amount: -(tx.amount)` |
| Negative = charge, positive = payment | `amount: tx.amount` |
| Absolute value + debit/credit type field | `amount: tx.type === 'DEBIT' ? -(tx.amount) : tx.amount` |

### 6.4 Load the rows in the source

```ts
async load(start, { onProgress }) {
  onProgress('Fetching transactions...');
  const [list, balance] = await Promise.all([
    hold(() => api.getTransactions(accountId, start)),
    hold(() => api.getBalance(accountId)),
  ]);
  return {
    rows(from) {
      const { allSettled, allPending } = list();
      return {
        settled: allSettled.filter((tx) => tx.transactionDate >= from),
        pending: allPending,
        metadata: {},
      };
    },
    balance: () => balance().currentBalance,
    toFacts: async (from) => toFacts(accountId, list(), balance(), from),
  };
},
```

A sync loads from the earliest day that any sink needs. So `rows(from)` MUST return exactly what loading from that day would have, `invalid` rows included. `SourceRows` in `src/integrations/accountSource.ts` says what each field means.

What takes requests of its own is loaded when it is needed: `balanceHistory(from)`, `positions()` and `readDetails(what)`. Use `loadOnce()` for those.

### 6.5 Wire the syncHooks

Replace stubs in `sinks/monarch/syncHooks.ts`:

```js
import { processMybankTransactions, resolveMybankCategories } from './transactions';

const syncHooks = {
  processTransactions(settled, pending, options) {
    return processMybankTransactions(settled, pending, options);
  },

  getSettledRefId(tx) {
    // Must be stable and unique per transaction across all fetches.
    return tx.referenceNumber;
  },

  getPendingRefId(_tx) {
    return ''; // implemented in Stage 8
  },

  async resolveCategories(transactions, accountId) {
    return resolveMybankCategories(transactions, accountId);
  },

  buildTransactionNotes(tx, { storeTransactionDetailsInNotes = false } = {}) {
    if (storeTransactionDetailsInNotes && !tx.isPending && tx.referenceNumber) {
      return `Ref: ${tx.referenceNumber}`;
    }
    return '';
  },
};

export default syncHooks;
```

**Choosing `getSettledRefId`:** It is called with processed transactions here and, if you add pending support (Stage 8), with raw ones by reconciliation, so read the ID from a field both shapes have. The returned ID is stored in `uploadedTransactions` and compared on every subsequent upload. It must be unique per transaction and stable across fetches **and login sessions** (see [0.5](#05-confirm-ids-are-stable-across-login-sessions)). Use the institution's reference number, transaction ID, or confirmation number; if none is stable, generate one from language-independent fields. Only if that is impossible, set `hasDeduplication: false` in the manifest.

**Invalid rows:** validate each source transaction on its own. Return the ones you can't trust (missing ID, unreadable date or amount, unknown direction) in the optional `invalid` field of `rows()` instead of throwing: they are skipped, listed in the progress dialog, never marked as uploaded, and `lastSyncDate` is held back so the next sync fetches them again (PC Financial `source/transactionValidation.ts`, iA `rowClassifier.ts`). Never guess a direction.

### 6.6 Describe the same data without Monarch

Write `toFacts()` in `source/facts.ts`. It turns what was loaded into `AccountFacts` (`src/integrations/accountFacts.ts`), the shape that all institutions share: every transaction since the first of a month as the institution has it. Money in is plus, there is no Monarch category, and a row that can't be read goes into `skipped`. `describe()` of the source says what the account is. Every other sink takes these, without any code for the institution. MBNA is a short example.

Then add the institution to `test/integrations/recordedSyncs/banks/`. That records what two syncs send to each sink, and fails when one asks the institution for the same thing twice. `test/guards/sinksDoNotFetch.test.js` fails when a sink imports something that can ask an institution.

### ✅ Milestone 6 validation

1. Upload with a date range containing known transactions
2. Transactions appear in Monarch with correct amounts, merchants, dates
3. Purchases are **negative**, payments are **positive**
4. Upload the same range again — no duplicates appear
5. "Original Statement" column shows the raw bank description

---

## Stages 7–9 — Optional capabilities

Balance reconstruction (Stage 7), pending transactions (Stage 8) and category
mappings (Stage 9) are in
[`adding-a-new-integration-optional-stages.md`](adding-a-new-integration-optional-stages.md).
Skip the ones the institution doesn't need.

---

## Stage 10 — Tests and build validation

**Goal:** All tests pass, the build succeeds, and the integration is ready to ship.

### Test file locations

Mirror the source structure in `test/integrations/{name}/`:

```
test/integrations/{name}/
├── manifest.test.js           # Validates manifest shape and required fields
├── api.test.js                # API method unit tests
├── auth.test.js               # Auth handler tests
└── sinks/
    ├── transactions.test.js   # processMybankTransactions, resolveCategories
    ├── syncHooks.test.js      # SyncHooks integration tests
    └── balanceHistory.test.js # Balance reconstruction (if Stage 7)
```

### Manifest tests

Test that the manifest has the correct shape — do **not** assert that the integration appears in `STORAGE` constants or another static map (this architecture replaces them):

```js
import manifest from '../../../src/integrations/mybank/manifest';

describe('mybank manifest', () => {
  it('has required identity fields', () => {
    expect(manifest.id).toBe('mybank');
    expect(manifest.displayName).toBe('My Bank');
    expect(manifest.faviconDomain).toBeDefined();
  });

  it('has valid matchDomains', () => {
    expect(Array.isArray(manifest.matchDomains)).toBe(true);
    expect(manifest.matchDomains.length).toBeGreaterThan(0);
  });

  it('has storageKeys with accountsList and config', () => {
    expect(manifest.storageKeys.accountsList).toBeDefined();
    expect(manifest.storageKeys.config).toBeDefined();
  });

  it('has capabilities object with required boolean flags', () => {
    const required = ['hasTransactions', 'hasDeduplication', 'hasBalanceHistory',
                      'hasCreditLimit', 'hasHoldings', 'hasBalanceReconstruction',
                      'hasCategorization'];
    required.forEach((cap) => {
      expect(typeof manifest.capabilities[cap]).toBe('boolean');
    });
  });

  it('has accountKeyName ending in "Account"', () => {
    expect(manifest.accountKeyName).toMatch(/Account$/);
  });

  it('has settings as array of {key, default} objects', () => {
    manifest.settings.forEach((s) => {
      expect(s.key).toBeDefined();
      expect(s.default !== undefined).toBe(true);
    });
  });

  // If hasCategorization is true:
  if (manifest.capabilities.hasCategorization) {
    it('has categoryConfig.sourceLabel when hasCategorization is true', () => {
      expect(manifest.categoryConfig?.sourceLabel).toBeDefined();
    });
  }

  // If hasDeduplication is true and pending support expected:
  if (manifest.capabilities.hasDeduplication) {
    it('has txIdPrefix when hasDeduplication is true', () => {
      expect(manifest.txIdPrefix).toBeDefined();
    });
  }
});
```

### API tests

```js
import { createApi } from '../../../src/integrations/mybank/source/api';

describe('mybank API', () => {
  let api;
  let mockHttpClient;

  beforeEach(() => {
    mockHttpClient = {
      request: vi.fn(),
    };
    api = createApi(mockHttpClient, null);
  });

  describe('getAccountsSummary', () => {
    it('returns normalized accounts array', async () => {
      mockHttpClient.request.mockResolvedValue({
        status: 200,
        responseText: JSON.stringify({
          accounts: [{ id: 'acc1', productName: 'Chequing', last4: '1234' }],
        }),
      });
      const result = await api.getAccountsSummary();
      expect(result).toHaveLength(1);
      expect(result[0].accountId).toBe('acc1');
      expect(result[0].endingIn).toBe('1234');
    });

    it('throws on 401', async () => {
      mockHttpClient.request.mockResolvedValue({ status: 401, responseText: '' });
      await expect(api.getAccountsSummary()).rejects.toThrow('Session expired');
    });
  });
});
```

### Running the validation sequence

Run the full sequence before marking the integration complete:

```bash
npm run lint && npm test && npm run build && npm run build:full
```

All commands must complete with zero errors. Fix any lint warnings even if the build succeeds.

---

## What you must NOT touch

The following files must remain unchanged when adding a new modular integration. Each has a reason:

| File | Why not to touch |
|------|-----------------|
| `src/core/config.ts` | Its storage keys serve startup migrations and Monarch. New integrations declare keys in `manifest.storageKeys`. |
| `src/core/integrationCapabilities.ts` | `getCapabilities()` reads the manifest; there is nothing to add. |
| `src/services/common/accountService.ts` | `ACCOUNT_LIST_STORAGE_KEYS` only serves a startup migration. Integrations get their key from `manifest.storageKeys.accountsList`. |
| `src/services/common/configStore.ts` | `CONFIG_STORAGE_KEYS` only serves startup migrations. Integrations get their config key from `manifest.storageKeys.config`. |
| `src/index.ts` | No new `if (siteFlags.isMyBank)` blocks. Modular integrations are detected automatically via `getIntegrationForHostname(window.location.hostname)` using `manifest.matchDomains`. |
| `src/ui/components/settingsModal.ts` | No new hardcoded tab entries. Modular integration tabs appear automatically via `getAllManifests()`. |

---

## Final checklist

Before calling the integration done, verify every item:

### Files created
- [ ] `src/integrations/{name}/manifest.ts`
- [ ] `src/integrations/{name}/index.ts`
- [ ] `src/integrations/{name}/source/api.ts`
- [ ] `src/integrations/{name}/source/auth.ts`
- [ ] `src/integrations/{name}/source/accountSource.ts` and `source/facts.ts`
- [ ] `src/integrations/{name}/source/injectionPoint.ts`
- [ ] `src/integrations/{name}/sinks/monarch/syncHooks.ts`
- [ ] `src/integrations/{name}/sinks/monarch/index.ts`
- [ ] `src/integrations/{name}/sinks/monarch/transactions.ts` *(Stage 6+, or inline in `syncHooks.ts`)*
- [ ] `src/integrations/{name}/source/balanceReconstruction.ts` *(Stage 7 only)*
- [ ] `src/integrations/{name}/sinks/monarch/balanceFormatter.ts` *(Stage 7 only)*
- [ ] Pending ↔ settled matching (`getPendingIdFields`, `getSettledAmount`) verified on real transactions through every stage *(Stage 8 only)*

### Registration & userscript metadata
- [ ] Added `import * as {name}` and `{name}` entry to `src/integrations/index.ts`
- [ ] Added `@match`, `@connect`, and updated `@description` in `src/userscript-metadata.cjs`

### Tests created
- [ ] `test/integrations/{name}/manifest.test.js`
- [ ] `test/integrations/{name}/api.test.js`
- [ ] `test/integrations/{name}/auth.test.js`
- [ ] `test/integrations/{name}/syncHooks.test.js` (or `sinks/transactions.test.js`)

### Correctness
- [ ] Data comes from the richest stable source (backend API where one exists; export vs HTML compared field by field otherwise)
- [ ] Transaction and account IDs survive logging out and back in
- [ ] No real values from discovery in code, fixtures, docs, commits or the PR
- [ ] Request headers minimized by elimination
- [ ] Amount signs correct: purchases negative, payments positive
- [ ] Deduplication works: re-uploading same range produces no duplicates
- [ ] `getSettledRefId` returns a stable, unique ID for every transaction
- [ ] No credential is stored: auth is read from the page on demand or held in memory ([ADR-010](../decisions/010-credentials-are-never-stored.md))
- [ ] Manifest has NO entries in `config.ts`, `integrationCapabilities.ts`, or static service maps
- [ ] Tests do NOT reference `INTEGRATION_CAPABILITIES` or `STORAGE` constants

### Build validation
- [ ] `npm run lint` — zero errors and warnings
- [ ] `npm test` — all tests pass
- [ ] `npm run build` — production build succeeds
- [ ] `npm run build:full` — full build validation passes

### README
- [ ] Add the integration to the **Supported Institutions** table in `README.md` in **alphabetical order**
      - Balance History column: `manifest.capabilities.hasBalanceHistory`
      - Transactions column: `manifest.capabilities.hasTransactions`
      - Holdings column: `manifest.capabilities.hasHoldings`
      - Credit Limit column: `manifest.capabilities.hasCreditLimit`
      - Category Mappings column: `manifest.capabilities.hasCategorization`
      - Notes column: account type (credit card, investment, etc.) and any notable constraints

### Version bump
- [ ] `npm run version:bump -- X.Y.Z` (new financial institution = **major** version bump `X+1.0.0`)

# Webull Canada Integration Plan

> **Status:** Implemented  
> **Updated:** 2026-12-15  
> **Author:** @meseer  
> **Note:** Living document. Real account numbers, IDs and balances from discovery are deliberately not recorded; placeholders only.  

## 1. Summary

| | |
|---|---|
| **Institution** | Webull Canada (Webull Securities (Canada) Ltd.) |
| **Hosts** | `www.webull.ca` (portal UI) · `catrade.wbcasecurities.com` (trading & account API) |
| **Products** | Brokerage accounts: Cash (`CASH`), Margin (`MARGIN`), `RRSP`, `TFSA` (plus `extAccountList` for `CRYPTO`) |
| **Capabilities** | Balance (CAD) · Holdings (TBD) · Transactions (Trades via `order/list`; Transfers/FX via `funding/transfer/list` & `currencyex/list`) · Dedup · Balance history (TBD) |

## 2. Discovery

### 2.1 Pages and endpoints

All trading/account data lives on `https://catrade.wbcasecurities.com/api/trading/v1/`.

| Purpose | Request | Returns |
|---|---|---|
| Account list | `GET /api/trading/v1/global/tradetab/display` | `accountList[]` (`secAccountId`, `accountId`, `accountNumber`, `accountType`, `customerType`, `status`: `"audit_success"` vs `"unopen"`, `brokerName`) and `extAccountList[]` |
| Balance & holdings | `GET /api/trading/v1/assets/summary?secAccountId={secAccountId}` | `capital` (`currency: "CAD"`, `netLiquidationValue`, `totalMarketValue`, `totalCash`, `todayProfitLoss`, `unrealizedProfitLoss`, `currencyCapital[]` per-currency USD/CAD breakdown), `positions[]` (full holdings with `ticker`, `quantity`, `lastPrice`, `costPrice`, `totalCost`, `marketValue`, `currency`), `riskInfo` |
| Orders (trades) | `POST /api/trading/v1/order/list?secAccountId={secAccountId}` body `{ secAccountId, pageSize, lastId? }` | Array of order groups (`id`, `securityType`, `items[]` with `action`: `BUY`/`SELL`, `status`: `Filled`/`Cancelled`, `ticker`, `filledQuantity`, `avgFilledPrice`, `filledAmount`, `fee`, `filledTime`, `filledTime0`, `createTime0`). Paginates via `lastId` = last top-level `id`. |
| Deposits / withdrawals | `POST /api/trading/v1/funding/transfer/list?secAccountId={secAccountId}` body `{ direction?, pageSize, lastTransferId? }` | Array of cash transfer records (returned `[]` on test account; schema TBD if transfers exist) |
| Internal transfers | `GET /api/trading/v1/funding/transfer/internal/list?secAccountId={secAccountId}&pageNo=1&pageSize=20` | Array of internal transfers (returned `[]` on test account) |
| ATON transfers | `POST /api/trading/v1/funding/transfer/auto/aton/page?secAccountId={secAccountId}` body `{ pageNo, pageSize }` | Paginated ATON transfer records |
| FX conversions | `POST /api/trading/v1/currencyex/list?secAccountId={secAccountId}` body `{ pageSize, lastTransferId? }` | Array of currency exchange records (returned `[]` on test account) |
| Statements (PDF) | `POST /api/trading/v1/statement/listStatement?secAccountId={secAccountId}` body `{ pageNo, pageSize, type }` (`ACCOUNT_STATEMENT`, `TRADE_CONFIRMATION`) | Paginated list of monthly PDF statements and daily trade confirmation PDFs |

**Important 64-bit integer precision caveat:** `secAccountId` is an 18-digit integer exceeding `Number.MAX_SAFE_INTEGER`. Raw response text MUST quote large integer IDs (e.g. `secAccountId`, `userId`, `tickerId`) before `JSON.parse()` so JavaScript does not round the last digits.

**Not yet discovered:** JSON endpoints for dividends, interest, general cash ledger, or historical daily net liquidation value (the `/center/` web portal does not call them; Webull Canada has no separate web trading app, only Desktop and Mobile apps).

**Official OpenAPI (`developer.webull.ca`) evaluation:** Checked `developer.webull.ca/apis/sitemap.xml` and the MCP endpoint list. The official Canada OpenAPI exposes only `account-list`, `account-balance`, `account-position`, and `order-open` / `order-history` / `order-detail` / `order-query` — the same scope we already have via the browser session, with no user dividend/cash-ledger or historical balance endpoints (dividend endpoints are market-data calendars, not account payouts). It also requires each user to apply for an App Key + App Secret, which would conflict with ADR-010 (no stored credentials). Browser-session auth on `www.webull.ca/center/` is therefore strictly better.

### 2.2 Sources and parity

| Field | API | HTML (`/center/`) | Chosen |
|---|---|---|---|
| Accounts | `tradetab/display` (`secAccountId`, `accountId`, `accountNumber`, `customerType`, `status`) | Tabs show Cash/Margin/RRSP/TFSA; masked values (`***`) | **API** |
| Total balance (CAD) | `assets/summary` → `capital.netLiquidationValue` (`capital.currency === "CAD"`) | Masked by default (`***`) | **API** |
| Per-currency cash & MV | `assets/summary` → `capital.currencyCapital[]` (`USD`, `CAD`) | Shown per currency | **API** |
| Holdings / positions | `assets/summary` → `positions[]` (symbol, exchange, qty, price, cost, MV, currency) | Not shown on `/center/` | **API** |
| Trade transactions | `order/list` (filled orders, BUY/SELL, qty, avg price, filledAmount, fee, currency, `filledTime0`) | Not shown on `/center/` | **API** |
| Funding / FX transfers | `funding/transfer/list`, `funding/transfer/internal/list`, `currencyex/list` | `/center/fund-list` | **API** (TBD schema) |
| Historical balance | Not found as JSON API; monthly PDF statements exist via `statement/listStatement` | Not shown on `/center/` | **TBD** |

### 2.3 Auth

- **Source:** Readable cookies + `sessionStorage` (no network hooks, no stored credentials):
  - `access_token`: readable cookie `web_lt`
  - `did`: readable cookie `web_did`
  - `t_token` (trade token): `sessionStorage.getItem('trade.tk')`, decoded via `JSON.parse(atob(raw))`. Required for `assets/summary`, `order/list`, `funding/*`, `currencyex/*`, `statement/*`.
- **Request signing (`x-s` / `x-sv`):** `catrade.wbcasecurities.com` validates request signatures (`x-s`, `x-sv: "xodp2vg9"`) computed over request headers + URL + body using `unsafeWindow.WebullCaptcha.encryptRequest({ url, headers, body, public_secretKey })` (where `public_secretKey` is Webull's static web client key from `wbcore`) and `reqid` from `unsafeWindow.WebullCaptcha._rq()`.
- **Minimal required headers** (verified by elimination on `assets/summary`):
  - Required: `access_token`, `t_token` (for account-data endpoints), `did`, `app: "ca"`, `app-group: "broker"`, `appid: "wb_web_ca"`, `device-type: "Web"`, `os: "web"`, `platform: "web"`, `ver: "1.0.0"`, `reqid`, `t_time`, `x-s`, `x-sv` (plus `content-type: "application/json"` on POST).
  - Not required: `hl`, `osv`, `ph`, `tz`.
- **Signed-out / expired behaviour:**
  - Invalid `access_token` on `tradetab/display` returns HTTP `200` with all accounts marked `status: "unopen"` and no `secAccountId`.
  - Missing or expired `t_token` on `assets/summary` / `order/list` returns HTTP `403` with `{"code":"trade.token.expire","httpCode":403}`.
  - Missing/invalid `x-s` signature returns HTTP `403` `"Illegal Client"`.

### 2.4 Stable IDs

- **Account IDs:** `tradetab/display` provides `secAccountId` (18-digit numeric ID as string), `accountId` (26-char alphanumeric ID), and `accountNumber` (10-digit account number). *Pending verification across logout/login.*
- **Order IDs:** `order/list` provides 26-char alphanumeric `id` on both the top-level order and each item in `items[]`. *Pending verification across logout/login.*

### 2.5 Amounts, signs, dates

- **Balance:** `capital.netLiquidationValue` is a decimal string in `capital.currency` (`"CAD"`). Matches user requirement (total balance synced in CAD).
- **Trades (`order/list`):**
  - Filter to `status === "Filled"` (skip `Cancelled`, etc.).
  - `action`: `"BUY"` (money out → negative in Monarch) vs `"SELL"` (money in → positive in Monarch).
  - Amount: `filledAmount` (plus/minus `fee` — to be confirmed with user).
  - Currency: `ticker.currencyCode` (`"CAD"` or `"USD"`). Matches user requirement (each transaction amount in the currency of the transaction).
  - Dates/time zone: `filledTime` is formatted `"MM/DD/YYYY HH:mm:ss EST"`, and `filledTime0` is an exact UTC epoch millisecond timestamp. Derive the transaction date from `new Date(filledTime0)` in the user's local timezone.
  - Pagination: reverse-chronological, paginated via `lastId` (the `id` of the last top-level order in the previous page).

### 2.6 Languages

- English (`en`) verified. All API keys, statuses (`Filled`, `BUY`, `SELL`), account types (`CASH`, `MARGIN`, `RRSP`, `TFSA`), and IDs are language-independent.

## 3. Account model

- One Monarch investment account (`type: 'brokerage'`, subtype mapped from `customerType`: `TFSA` → `tfsa`, `RRSP` → `rrsp`, `CASH`/`MARGIN` → `brokerage`) per open Webull Canada account (`status === 'audit_success'`).
- Account ID key: `accountNumber` (10-digit printed account number), while `secAccountId` (18-digit string) is resolved in memory from `tradetab/display` when calling account-scoped APIs.

## 4. Balance

- Total balance synced in **CAD** via `assets/summary` → `capital.netLiquidationValue` (`capital.currency === 'CAD'`).
- `invertBalance: true` (asset account; shared balance upload negates by default).
- Balance reconstruction (`hasBalanceReconstruction: true`):
  - First sync walks backward from today's real `currentBalance` using external cash flows (completed funding deposits/withdrawals and trade fees).
  - Later syncs walk forward from the previous sync's real baseline and end with today's real balance (never overwriting previously uploaded real values).
- Start date suggestion (`suggestStartDate`): uses the oldest filled order or completed funding transfer date; falls back to the 1st of the earliest `ACCOUNT_STATEMENT` month when no activity exists.

## 5. Transactions

- Source: `POST /api/trading/v1/order/list?secAccountId={secAccountId}` paginated via `lastId`.
- Filter to `status === 'Filled'`; skip `Cancelled` / unfilled orders; report unrecognized/malformed filled items as invalid.
- Sign convention: `BUY` → negative (`-(filledAmount + fee)`), `SELL` → positive (`+(filledAmount - fee)`).
- Currency: each transaction amount stays in the native currency of the trade (`ticker.currencyCode`: `CAD` or `USD`); non-CAD rows note `Amount in USD`.
- Date: user's local `YYYY-MM-DD` derived from `filledTime0` (UTC epoch ms).
- Holdings: positions from `assets/summary` (`positions[]`) plus per-currency cash from `capital.currencyCapital[]` (`CUR:CAD`, `CUR:USD`) synced via the shared holdings orchestrator and security selector.

## 6. UI injection
| # | Page | URL pattern | Anchor | Layout |
|---|---|---|---|---|
| 1 | Account Center | `/^\/center\/?$/` | `#app div:has(> ul > li > a[href="/center/"]) + div` (`prepend`) | Bar card right above "My Account" inside the content pane |

## 7. Implementation stages

1. Manifest, types, auth, accounts, API client, injection point, registration (`src/integrations/index.ts`, `src/userscript-metadata.cjs`).
2. Monarch sinks: `transactions.ts`, `holdings.ts`, `syncHooks.ts`.
3. Unit tests covering auth, accounts, API (including 64-bit `secAccountId` parsing, signing, pagination, error handling), transactions, holdings, syncHooks, and injectionPoint.
4. `npm run build:full` (lint, typecheck, knip, tests, ≥90% patch coverage, production build).
5. Live UI polish & testing on `https://www.webull.ca/center/`.

## 8. Open questions
| # | Question | Status |
|---|---|---|
| 1 | Hidden JSON endpoints for dividends, interest, cash ledger, or historical daily net value (not exposed on `/center/`). | Deferred — can be added later if captured from Desktop/Mobile |
| 2 | Confirm whether `trade.tk` (`t_token`) appears automatically on `/center/` or after trading PIN, and confirm ID stability across logout/login. | Open — verify during live testing |

## 9. Decisions log
| # | Decision | Status |
|---|---|---|
| 1 | Sync total account balance in CAD; sync each individual transaction amount in the currency of the transaction. | Decided |
| 2 | Build now with discovered APIs (CAD balance + trade orders + holdings); add dividends/balance history later if discovered. | Decided |
| 3 | Sync holdings/positions (plus CAD/USD cash) from `assets/summary` alongside CAD balance. | Decided |
| 4 | One Monarch account per Webull account (CAD total balance; trades in native CAD/USD currency, Buy negative / Sell positive). | Decided |
| 5 | Inject inline card inside the My Account (`/center/`) container right below the account summary card. | Decided |

## Change log
| Date | Change |
|---|---|
| 2026-12-15 | Initial plan skeleton created at kickoff. |
| 2026-12-15 | Completed Phase 2 live discovery on `www.webull.ca/center/` and `catrade.wbcasecurities.com`. |
| 2026-12-15 | Settled Phase 3 decisions (scope, holdings, account model, UI placement); ready for Phase 4 build. |
| 2026-12-15 | Implemented, live-tested on `www.webull.ca/center/`, added cash-flow balance reconstruction, earliest-statement start date, checkbox CSS fix, and official Webull logo. |


## Monthly PDF Statement Parsing (v12.1.0)

Webull Canada's web portal exposes monthly account statements via three signed endpoints:
- `POST /statement/listStatement?secAccountId={id}` — paginated list of `ACCOUNT_STATEMENT` records (`id`, `date` as `YYYY-MM`, `showName`).
- `GET /statement/queryStatementFile?secAccountId={id}&recordId={recordId}` — resolves the statement download path.
- `POST /statement/download?secAccountId={id}&path={encodedPath}` (`responseType: 'arraybuffer'`) — returns unencrypted `/FlateDecode` PDF bytes.

### Zero-Dependency Extraction & Dual-Format Parsing
- `src/integrations/webull/source/pdfExtractor.ts` decompresses `/FlateDecode` streams using the browser's built-in `DecompressionStream('deflate')` and tokenizes PDF content streams into positioned `(x, y, text)` visual rows (handling `Tm`/`Td`/`TD`/`TL`/`T*`/`Tj`/`'`/`TJ` arrays, escapes, and literal strings containing `ET`).
- `src/integrations/webull/source/statementParser.ts` supports both statement layouts:
  1. **Redesigned unified Portfolio Statement** (checked first): extracts per-account CAD & USD values plus the `Current period: USD 1.00 = CAD ...` rate from `Portfolio Summary`, merges kerning-split text, handles parenthesized negative amounts, and isolates the target account in multi-account PDFs.
  2. **Legacy CIIS single-currency statement**: extracts `ACCOUNT SUMMARY` totals and footer exchange rates across separate CAD and USD PDFs for the same month, distinguishes `Debited To Account` vs `Credited To Account` by X-column, stops before `TRADES TO SETTLE AFTER`, and consolidates CAD + USD × FX into a single month-end CAD checkpoint.
- Non-trade activities (interest, dividends, fees/withholding tax, cash transfers/bonuses, and `$0` in-kind share transfers with share count in notes) are converted with deterministic `webull-stmt:` content-hashed reference IDs while skipping `Bought`/`Sold` rows (handled by `/order/list`).
- Balance history emits only real month-end CAD checkpoints plus today's live balance (no synthetic daily interpolation between statements).
- Any statement download or unrecognized-format error is non-fatal and surfaced on the `Transaction sync` step in the progress dialog while trades, holdings, and current balance still sync.

# TD Direct Investing (WebBroker) Integration Plan

> **Status:** Draft  
> **Updated:** 2026-12-25  
> **Author:** @meseer  
> **Note:** Living document. Real account numbers, IDs, balances, quantities, symbols and prices from discovery are deliberately not recorded; placeholders only.  

## 1. Summary

| | |
|---|---|
| **Institution** | TD Direct Investing (WebBroker) |
| **ID** | `tdwebbroker` (provisional, D1) |
| **Hosts** | `webbroker.td.com` (SPA at `/waw/brk/wb/wbr/static/main/index.html#/page/...`) |
| **API** | JSON REST under `/waw/brk/wb/services/rest/` |
| **Auth** | HttpOnly session cookies only (approach A). No token read, captured or stored |
| **Products** | Self-directed brokerage accounts; each account number has a CAD side and a USD side |
| **Capabilities (requested)** | Balance · Balance history (if available) · Holdings · Cash · Transactions (activity) · Pending orders · Dedup |
| **Version bump** | Major (new institution) |

### Requirements from the user

- Uploader card sits directly above the "Your market updates" section of the home page.
- Sync holdings, cash, pending orders, transactions (orders/activity), balance, and balance history if the site has it.
- CAD and USD sides sync as separate Monarch accounts; USD values converted to CAD before upload, using the institution's own exchange rate where possible.
- When the user has set an account nickname on the site, use it as the Monarch account name.
- Logo: the site's TD shield (`#logo--td` symbol, drawn by a `use.td-wb-svg-icon`), saved under `assets/logos/` plus a 512px PNG for Cloudinary.

## 2. Discovery

Discovery was done on a single, newly opened self-directed RRSP holding only cash, with one same-day transfer-in and one open order. Shapes of positions, trades, dividends and USD-side activity have **not** been observed yet (see §9).

### 2.1 Pages and endpoints

All under `https://webbroker.td.com/waw/brk/wb/services/rest`. The page appends `AJAXREQUEST=1`. `{id}` is an opaque 43-character account ID (base64url-like).

| Purpose | Request | Returns |
|---|---|---|
| Endpoint catalog | `GET /v1/configuration/com-td-brk-wb-webbroker` | `resourceLinks` map of every REST route (useful reference) |
| Account list | `GET /v2/accountsV2` | Array of accounts: `id`, `groupId`, `clientId`, `number`, `groupNumber`, `type{name,acctType}`, `status`, `nickName`, `description`, `currency`, `balanceDate`, end-of-day `cashBalance`/`securityBalance`/`totalAccountBookValue` each in `{CAD,USD}` |
| Account details (live balance) | `GET /v2/accountsV2/{id}/details?filter=HOLDINGS_BALANCES&filter=HOLDINGS_ALLOCATIONS` | `additionalDetails.HOLDINGS_BALANCES`: `realTimeCashBalance`, `realTimeSecurityMarketValue`, `realTimeTotalMarketValue`, `realTimeAsOfDate`, `totalAccountBookValue`, … |
| Positions | `GET /v2/accountsV2/{id}/positions?includeQuotes=false&retrieveDataWhenMarketIsClosed=true` | `records[]`, `recordsByAssetCategory[]`, `accountDetails` (record shape not yet seen) |
| Activity | `POST /v2/accountsV2/activity/search-requests` body `{accountId, restartToken, startDate?, endDate?, dateType: TRADE_DATE\|SETTLE_DATE, sortBy, sortDirection}` | `records[]` (`tradeDate`, `settlementDate`, `effectiveDate`, `description`, `securityNumber`, `quantity`, `netAmount`, `action`, plus price/commission/symbol when present), `pagination{restartToken,total}`, `meta.fidelity` |
| Open orders | `GET /v3/orders` | `orderTerms[]` each with `orderToken.orderKeyEncoded`, `accountInfo{accountId,accountNumber,currency,…}`, `order[]` (`id`, `orderNumber`, `omsOrderNumber`, `quantity`, `security{type,symbol,market}`, `extendedTerms{orderAction,orderType,limitPrice,goodTill,remainingQuantity,averageFillPrice}`, `orderEstimate`, `orderStatus`, `lifeCycle`, `details{orderCurrency,totalFilledQuantity,lastUpdatedTimestamp}`), `orderSubmissionDate` |
| Historical orders | `GET /v3/orders/historical` | Same `orderTerms` shape, plus `pagination{totalPageCnt,matchedCnt,sentCnt}` |
| FX rates | `GET /v1/fx/rates` | Pairs `USD→CAD` and `CAD→USD` with `rate` — the same rate the home page shows as "USD converted at …" |
| Balance trend | `GET /v2/performance/chart-data?accountId={id}&period=LAST_12_MONTHS&weightedReturnType=TIME_WEIGHTED` | `balanceTrendChart.DOLLAR_PORTFOLIO[]` (`date`, `marketChange`, value fields TBD), `rateOfReturnChart`, `currency` |
| Aggregated balances | `GET /v2/portfolio/aggregated-balances?aggregationType=…` | Per-group totals in CAD and USD; end-of-day, not live |

Order endpoints that create, change or cancel orders exist in the catalog; the integration never calls them.

### 2.2 Sources and parity

| Need | Source | Notes |
|---|---|---|
| Accounts | `accountsV2` | One entry per currency side |
| Live balance | `details` → `HOLDINGS_BALANCES.realTime*` | `accountsV2` and `aggregated-balances` are end-of-day (as of the previous close) and missed a same-day deposit |
| Holdings | `positions` | Record fields TBD |
| Transactions | activity search | No ID field (§2.4) |
| Pending orders | `/v3/orders` | Open orders with status and fill progress |
| FX | `/v1/fx/rates` | Institution rate, USD→CAD |
| Balance history | performance chart-data | Only coarse points; activity reaches back 2 years |

### 2.3 Auth

- Every GET and the activity POST work from the page with `credentials: 'include'` and **no custom headers**. The page also sends `x-correlation-id`, `x-broker-rest-version`, `x-consumer-name` and `X-XSRF-TOKEN`; none was needed.
- An `XSRF-TOKEN` cookie is readable if a future endpoint requires it (read on demand only, never stored).
- Signed-out behaviour: TBD (check after logout).

### 2.4 Stable IDs

- `number` = 6-character `groupNumber` + one currency suffix letter; the printed account number. Stable by nature; preferred account key.
- `id`, `groupId`, `clientId` are opaque 43-char strings. **Verified stable across a log-out/log-in** (fingerprints compared, values not recorded). `number` stays the account key; `id` is what the API takes.
- Activity records carry **no ID**. A generated ID (hash of account number, trade date, settle date, action, security number, quantity, net amount, plus an occurrence index for identical rows) is required — never localized description text.
- Orders carry `id`, `orderNumber`, `omsOrderNumber`, `orderKeyEncoded`; all **verified stable across a log-out/log-in**.

### 2.5 Amounts, signs, dates

- Dates are written as Eastern midnight timestamps (`YYYY-MM-DDT00:00:00-0500`): date-only values; keep the written date.
- `netAmount` is signed: a transfer-in was positive. Signs for buys, sells, dividends, fees: TBD.
- Activity search with dates covers posted history through the previous business day; a search **without** dates also returns today's real-time activity (`meta.fidelity = REAL_TIME`).
- Dated searches accept a start date at most 2 years back; older starts fail with `T24.ERROR.TRANSACTION_EOD_SEARCH` (HTTP 500).
- Pagination via `restartToken` (empty for the first page).

### 2.6 Currency and FX

- Each currency side is a separate account in `accountsV2` with `currency` CAD or USD.
- `/v1/fx/rates` gives the institution's USD→CAD rate.

### 2.7 Languages

English verified. French not checked; keys never depend on text.

## 3. Account model
One Monarch investment account per currency side (D7). RRSP-type mapping reused from existing integrations.

## 4. Balance
Live `realTimeTotalMarketValue` from `details`. USD side converted at TD's USD→CAD rate (D3). History from the Performance chart (D6): accepted periods include `LAST_WEEK` … `LAST_12_MONTHS`, `YEAR_TO_DATE`, `LAST_3_YEARS`, `LAST_5_YEARS`, `LAST_10_YEARS`, `SINCE_INCEPTION`; `LAST_2_YEARS` returns HTTP 500. With no history yet, points carry only `date` and `marketChange`.

## 5. Transactions
Activity search: today's rows via an undated search, history via dated searches (≤ 2 years). Generated IDs (§2.4). USD amounts kept in USD (D3).

## 6. Holdings and pending orders
Holdings via the generic holdings orchestrator (D4). Open orders as pending transactions (D5).

## 7. UI injection
| # | Page | URL pattern | Anchor | Layout |
|---|---|---|---|---|
| 1 | Home | `#/page/home/summary` | Insert before `<td-wb-market-info-advisor-panel>`, the bordered box around `<td-wb-market-info>` ("Your market updates", header `#td-wb-aria-events-header`); fallback: before `<td-wb-market-info>` | Right column 406px wide. The page is white throughout; cards are drawn with a `1px solid #ccc` border, square corners, 20px grid row gap. The uploader copies that, so it reads as its own card |
| 2 | Account details (every tab) | `#/page/account/{tab}?accountId={id}` | Append to the totals row `div.td-wb-account-totals__container` (Total Value, Cash, Investments), found by `[aria-labelledby="td-wb-aria-accounts-totals-header-label"]` (the hidden heading that labels it) | `compact` card (title on top, status and button below), no border, `width: auto`, `margin-left: auto`: ~290×68px at the right end of the 85px row, so the row keeps its height; right edge lines up with the Documents link. Tried and rejected after live review: the account selector row (fits with ~2px to spare), the page header (works, but less room) and a one-row `inline` card here (fine; compact matches the home card). One selector only, so no earlier-rendering fallback can win a race. Uploads sync only the shown account in its selected currency (each currency side is its own account); the URL's opaque id is matched in memory only |

## 8. Implementation stages

All stages built in one pass; live verification pending (§9).

| Stage | Where | Notes |
|---|---|---|
| Manifest, registration, auth | `manifest.ts`, `source/auth.ts` | Cookie session; `checkConnection` = account list |
| Accounts | `source/accounts.ts` | Key = printed number; API id in memory only; name = nickname or type, plus `(CAD)`/`(USD)` because both sides share the nickname |
| Balance | `source/api.ts` `getBalance` | `realTimeTotalMarketValue` × TD USD→CAD rate (1 for CAD) |
| Transactions | `sinks/monarch/activity.ts` | Dated search (≤ 2 years) + undated search, merged per hash key; unknown action codes skipped and reported |
| Pending orders | `sinks/monarch/pendingOrders.ts` | Key fields: account, trade date, side, symbol, quantity |
| Holdings | `sinks/monarch/holdings.ts` | Positions read defensively; cash as `CUR:CAD`/`CUR:USD`; first-seen securities prompt the security selector |
| Balance history | `sinks/monarch/balanceHistory.ts` | Chart points since inception; later syncs add only newer points |

### Shared code changed

- `SyncHooks` gains optional `fetchPositions` and `holdingsHooks`; a new `services/common/holdingsStep.ts` runs the existing holdings orchestrator for modular integrations that declare `hasHoldings` and supply both hooks. The step sits between transactions and the balance upload and never fails the sync. No other integration opts in, so their behaviour is unchanged.
- Generic UI: page modes can set `layout: 'inline'` (one content-sized row) and `selectAccounts(accounts, url)` (sync only the page's accounts). No existing integration sets either.
- The holdings step skips a manual Monarch account that tracks balance only (as Wealthsimple does), and `holdingsSync` logs a skipped or failed position at warning level so the cause shows at the default log level.
- Progress dialog: an error raised before any step starts (for example the sync lock) now shows on the account row instead of leaving "Pending" next to a red mark. `getLastUpdateDate` no longer logs "Unknown institution type" for registered modular integrations on their first sync.
- `MONARCH_CASH_SECURITY_IDS` moved from Wealthsimple's positions service to `holdingsSync.ts` and is imported back by Wealthsimple (same values).

## 9. Open questions
| # | Question | Status |
|---|---|---|
| Q1 | Are `id`, `groupId` and order IDs stable across a log-out/log-in? | Resolved 2026-12-11 — all stable |
| Q2 | Shape of position records, trade/dividend/fee activity rows, USD-side activity | Open — account has no history yet |
| Q3 | Value fields in `balanceTrendChart` | Open — periods known; value field appears only with history |
| Q4 | What a signed-out session returns | Open |
| Q6 | Does TD expose an account opening date? | Resolved 2026-12-12 — no. `accountsV2`, `mobile-accounts`, `details` and `rrsp-contributions` have no opening or creation date (only `balanceDate`). The performance chart's `startDate` is the first funded day (same day as the first activity row), so it is the suggested start; the balance before that is zero |
| Q5 | How a filled order appears in activity (same day vs. next day, settlement T+1) and whether anything links the order to its activity row | Resolved 2026-12-16 — `END_OF_DAY` (dated) posts one consolidated trade row whose `description` ends with `order.orderNumber` (e.g. `AB-123456`). `REAL_TIME` (undated) overlaps through T+1 and may split multi-price fills into a `$0` leg and a full-amount leg; `END_OF_DAY` takes precedence on covered dates, and `$0` split legs collapse into their non-zero sibling. Same-day `FILLED` orders stay pending until activity posts, linked by `orderNumber`. In-kind security transfers emit two offsetting rows per account (cash/value leg + opposite-sign security leg), collapsed into one transfer row. |

## 10. Decisions log
| # | Decision | Status |
|---|---|---|
| D1 | Integration ID `tdwebbroker` | Accepted by user |
| D3 | USD side: **balance only** converted to CAD at TD's current `/v1/fx/rates` USD→CAD rate on each sync; USD transactions uploaded in their USD amounts, labelled USD in notes and tagged `USD` (non-CAD currency tag) | Accepted by user |
| D4 | Holdings: positions as their real securities (quantity, cost basis); cash as `CUR:CAD` / `CUR:USD` holdings per side, like Wealthsimple. How Monarch values US-currency holdings beside the converted balance is to be checked live | Accepted by user |
| D5 | Open orders: Pending transactions keyed by the stable order ID; on fill, matched to the activity row (trade date + action + security + quantity) and updated in place; cancelled or expired removed. Built on assumptions, polished once a fill and settlement are observed | Accepted by user (refine during testing) |
| D6 | Balance history from the Performance chart `balanceTrendChart.DOLLAR_PORTFOLIO` with `period=SINCE_INCEPTION`; value field read defensively, skipped and reported if missing | Accepted by user |
| D7 | Account key `number` (group number + currency suffix); Monarch name = `nickName` when set, else `TD {type}`, always followed by ` (CAD)`/` (USD)` since both sides share one nickname (agent's call) | Proposed |
| D8 | Signs: use the signed `netAmount` as is (money in positive); investment row types follow the Wealthsimple/iA convention (agent's call, verify per type live) | Proposed |
| D2 | No second TD login available: unseen row types (positions, trades, dividends, fees, USD activity) are built from best guesses with skip-and-report, then verified live as activity accrues | Accepted by user |

## Change log
| Date | Change |
|---|---|
| 2026-12-25 | Activity, orders and balance trend load in parallel; orders, exchange rates and positions are requested once per sync |
| 2026-12-11 | Skeleton created at kickoff |
| 2026-12-16 | Pending orders keyed by `orderNumber` and kept pending when `FILLED` until settled activity posts; EOD rows supersede REAL_TIME on covered dates and `$0` split-fill legs collapse; paired offsetting security-transfer legs collapse into one row with `Transfer In/Out: SYMBOL (CUR ←/→ CUR)` merchant for matched journals; non-CAD transactions and pending orders tagged with their currency code (e.g. `USD`) via shared `syncOrchestrator` `tx.tags` support |
| 2026-12-12 | Account page syncs only the selected currency side |
| 2026-12-12 | Account page uploader moved to the totals row as a compact card after live review |
| 2026-12-12 | Account page uploader moved to the page header after live review (selector row too tight) |
| 2026-12-12 | Account page uploader (inline, totals row), syncing only that account in both currencies; shared `inline` layout and `selectAccounts` page-mode option |
| 2026-12-12 | Live feedback: uploader moved out of the market-updates box into its own bordered card; holdings step skips Monarch accounts that track balance only; Cloudinary logo set |
| 2026-12-11 | Candidate build: all stages implemented, unit-tested; D7 refined (currency suffix in names) |
| 2026-12-11 | IDs verified stable across sessions; D1, D2 accepted |
| 2026-12-11 | Discovery: endpoints, cookie-only auth, FX source, activity limits, injection anchor, logo |

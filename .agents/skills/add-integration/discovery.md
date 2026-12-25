# Discovery in Chrome

Goal: before any code, know where every piece of data comes from, how
requests are authenticated, which IDs are stable, and where the UI goes. Write
each finding into the plan doc as you go, with placeholders for real values.

## Setup

1. Load the Chrome tools in one `ToolSearch` call (tabs context, navigate,
   computer, read_page, find, javascript_tool, read_network_requests,
   read_console_messages, browser_batch).
2. `tabs_context_mcp`, then open the site in a tab of the session's group.
   Ask the user to log in there; wait for them.
3. Prefer `browser_batch` for click/navigate/screenshot sequences.

The browser tool filters output that looks like raw HTML, file paths or
tokens. Don't dump pages: in `javascript_tool`, extract what you need
(selectors, class names, row shapes, key names, text lengths) and return a
small object.

## Sources

Walk the user's real journey (dashboard, each account, balance, transactions,
statements/documents, holdings) with `read_network_requests` open, filtered to
XHR/fetch. For every piece of data the integration needs, find every source:

| Need | Look for |
|---|---|
| Accounts | account list / config endpoints; product types; nicknames; masked numbers |
| Balance | account summary/detail endpoints; current vs. as-of-valuation balance |
| Open date / history start | `dateOpened`, first statement, earliest year in a date selector |
| Transactions | posted + pending endpoints, pagination, filters; export links (CSV, xlsx, OFX, PDF) |
| Credit limit | card detail endpoints (credit cards only) |
| Holdings | positions endpoints (investment accounts only) |
| Categories | merchant category codes and labels on transactions |

Then choose per need:

1. **Backend JSON/GraphQL** if it exists. Replay it from the page with
   `fetch(url, { credentials: 'include' })` in `javascript_tool` to confirm it
   works outside the page's own code.

If the network log missed the page's first requests,
`performance.getEntriesByType('resource')` lists every URL the page called
(strip query strings before returning them; the browser tool blocks them).
To check that an endpoint without pagination metadata really returns
everything, request it with `limit=1` and see whether the count changes.
2. **No API:** compare the export with the HTML view **field by field** before
   choosing. Exports are sometimes poorer than the page (missing descriptions,
   fund names, sub-account, units, time of day) and sometimes richer. Record a
   parity table in the plan: field | export | HTML. Use the source with more
   information, or combine them (e.g. export for rows, HTML for the balance),
   and say why.
3. Scraping the rendered DOM of an SPA is the last resort; prefer the server
   response that feeds it.

For an export, download it inside the page (`fetch` → `arrayBuffer`) and parse
it in page JS to learn its columns, types, date and number formats. Note the
request it needs (query parameters, date range limits, `responseType`).

## Request map

A sync has several steps (balance, credit limit, transactions, pending,
holdings) and runs them for every account. Each step fetching for itself is
how the same request ends up sent once per step or once per account. While
exploring, record for every request:

- **What else its response holds.** One card summary often carries the
  balance, the credit limit and recent transactions.
- **Its scope:** one account, or everything the user has (account list, all
  orders, exchange rates, categories). A request without an account ID in it
  usually returns the same answer for every account.
- **How long it takes** (`performance.getEntriesByType('resource')` gives
  durations), so the slow ones are known before the code is written.

Then list which steps need which response. A response needed twice is fetched
once and shared; see
[Load shared data once](live-testing.md#load-shared-data-once).

## Auth

Find what authenticates the data requests, then pick the source in this order
of preference. Record the choice and why in the plan.

1. **Page storage, read on demand** (`sessionStorage` / `localStorage`).
   Preferred: no network hooks, works the moment the page loads, gives an
   immediate connected/not-connected answer without a probe request, and
   works from any origin the script runs on. PC Financial (`sessionStorage`),
   Questrade (`sessionStorage`), Canada Life (`localStorage`).
2. **Cookies.** A readable (non-HttpOnly) cookie read on demand (Wealthsimple),
   or HttpOnly session cookies the browser sends by itself (MBNA, Neo, iA).
   HttpOnly cookies can't be inspected, so connection status needs a probe
   request (`checkConnection`), and cross-site requests may arrive without
   them (test from every host the UI appears on).
3. **In-memory capture of the page's own request headers** — last resort,
   only when the value exists nowhere in storage or cookies. It patches
   `XMLHttpRequest`/`fetch` and only works after the page makes a request
   (Rogers Bank).

How to look, without exposing values:

```js
// Names and shapes only — never return the values themselves.
const shape = (v) => (v == null ? null : { len: v.length, json: /^[[{]/.test(v) });
({
  session: Object.keys(sessionStorage).map((k) => [k, shape(sessionStorage.getItem(k))]),
  local: Object.keys(localStorage).map((k) => [k, shape(localStorage.getItem(k))]),
  cookies: document.cookie.split(';').map((c) => c.split('=')[0].trim()),
});
```

Compare the request headers of a data call (`read_network_requests`) with
those names. If a header value matches something in storage, that's the
source. Then **minimize headers by elimination**: replay the call from the
page with headers removed one or a few at a time and keep only what the server
checks. Generate trace/correlation IDs (`crypto.randomUUID()`); if a nonce
fails transiently, plan a 2–3 attempt retry with a fresh nonce.

Also find: what a signed-out or expired session returns (401, redirect to
login, HTML error page), so the API layer can tell "signed out" from "broken".

## IDs

Dedup and account mapping depend on IDs that never change. PC Financial's
transaction, account and card IDs were regenerated **per login session**, and
dedup broke only after the user logged in again.

- Fetch accounts and transactions, ask the user to **log out and back in**,
  fetch again, and compare IDs (compare in page JS; report which fields
  matched, not the values).
- Also compare across a reload and two requests in one session.
- Use the first stable field. If none is stable, generate the ID by hashing
  language-independent fields (date, amount, units, account key, kind) plus
  an occurrence index for identical rows on one day, as iA does. Never hash
  localized labels.

## Amounts, signs and dates

From real rows (several types: purchase, payment, refund, fee, interest,
contribution, withdrawal, transfer, dividend, trade):

- Which field gives direction? (PC Financial: `debitCredit`, not the sign of
  the amount.) Monarch: money out is negative, money in positive.
- Date fields and their time zone (see [Time zones](#time-zones)).
- Posted vs. transaction date. Pending/authorized rows: see [Pending](#pending).
- Pagination and ordering; when stopping early on reverse-chronological
  pages, add a late-posting buffer (e.g. 7 days before `fromDate`).
- Row types with no sample yet: write down an educated guess and plan to
  skip-and-report rows that don't fit, never to guess silently.

## Time zones

For every date and timestamp field, in every stage a transaction passes
through, find out whether it is a full timestamp or a date, and in which zone:
`Z`, the institution's (often Eastern), the user's or the merchant's.
Examples: Rogers Bank reports the pending date in Eastern time and the settled
date in the user's local time; PC Financial writes the same authorization time
with an Eastern offset, then as a date-only Eastern midnight, then in UTC.

- Derive dates from the full timestamp wherever one exists; convert it to the
  user's local date for Monarch.
- Keep a date-only value's written date. Converting midnight to local time
  moves it a day back for users west of that zone.
- Late-evening transactions expose the bugs: after 7 pm Eastern is the next
  day in UTC, after 9 pm Pacific the next day in Eastern time. Look for one in
  the user's history, and ask the user to watch for one during testing.

## Pending

If the institution shows pending transactions, they will be uploaded and later
matched to their settled versions, so their key decides everything. Details
and accepted trade-offs are in the runbook's
[Stage 8](../../../docs/runbooks/adding-a-new-integration-optional-stages.md#stage-8--pending-transaction-support-optional).

- **Follow real purchases through every stage**, over several days, and record
  per stage which fields exist and how dates and amounts are written. There can
  be more than two stages: PC Financial posts first without its stable ID or
  real time, and fills them in a day later. Stages can overlap: Rogers Bank
  lists a freshly settled transaction as both pending and settled.
- **Find what pending and settled share.** An ID both keep is best; otherwise a
  shared field such as an authorization code plus the date; otherwise
  identifying fields (date, amount, merchant, card), as MBNA and Rogers do.
- **Leave out what changes**: amounts change with tips, fuel
  pre-authorizations and exchange rates (use the original foreign amount for
  foreign purchases).
- **An imperfect key can be fine** if nothing is lost after settlement: two
  identical same-day purchases at one store may show as one pending row and
  then settle as two. A key that differs between a purchase's pending and
  settled versions is not fine: the pending row is deleted as cancelled, with
  the user's edits.
- Don't settle on a key until you have watched at least one purchase settle.

## Languages

English must work. Other languages the site offers are nice to have: if the
user agrees to switch, note labels, money and date formats, then switch back.
Either way, never derive keys or IDs from localized text, so a language switch
can't create duplicates or break account matching.

## Injection points

Ask the user where they want the uploader. For each place:

- Find a stable anchor: `data-*` attributes, ids, semantic elements; avoid
  framework-generated classes. Note what the URL looks like with placeholders
  (`/Participant/{pid}/…`), and whether it's an SPA route or hash.
- Read the neighbouring cards' computed style (background, border, radius,
  shadow, padding, font family, heading and action colours) for
  [ui-polish.md](ui-polish.md).
- Check the space: width of the column, what happens on a narrow window.

## Done when

The plan doc has: sources per need (with parity table if relevant), the
request map (scope, sharing, slow requests), auth source and minimal headers,
signed-out behaviour, stable ID fields, sign and date rules, injection points
with URL patterns, and open questions.

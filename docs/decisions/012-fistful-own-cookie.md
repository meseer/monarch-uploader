# ADR-012: Connect to Fistful with a Cookie of Its Own

> **Status:** Accepted  
> **Date:** 2026-12-25  
> **Author:** @meseer  
> **Supersedes:** —  
> **Superseded by:** —  

## Context

Fistful (fistful.app) will keep the script's setup for people who want it the
same in every browser. For that, the script has to know who the browser belongs
to. It is optional, and uploads to Monarch do not depend on it.

People sign in to Fistful with Google. The script runs on the banks' pages, so
it must not take part in that sign-in, and ADR-010 forbids it to store any
credential that comes out of it.

## Decision

**The user connects a browser on fistful.app, and fistful.app sets a cookie
that opens only what the script keeps there.** The script opens
`https://fistful.app/connect` in a small window. The user signs in with Google
there and presses Connect. Fistful sets an `HttpOnly` cookie for its own
domain, tied to that person and that browser.

- `GM_xmlhttpRequest` attaches the cookie to requests to fistful.app, the way
  it already attaches Monarch's session cookie (ADR-007). The script cannot
  read it, and stores nothing but the on/off choice (`fistful_enabled`).
- The cookie does not sign anybody in to the website, and opens no household
  and no bank data. Fistful answers with the person's name and the name of the
  connection, not with their email address.
- The connection ends when the user disconnects in the script's settings or on
  fistful.app, when they delete their account, or after 180 days.
- The script asks Fistful whether it is connected. It does not watch the
  window: Google's sign-in page can cut the link between two windows, and
  `window.closed` then reads true while the user is still signing in.
- **Fistful is off by default.** While it is off, the script sends nothing to
  fistful.app. Monarch uploads do not change either way.

## Consequences

### Positive

- No credential in GM storage, exports or logs. The guard in
  `test/guards/noStoredCredentials.test.js` needs no exception.
- A leaked cookie reaches the script's own setup of one person, not their bank
  data and not their Fistful account.

### Negative / Trade-offs

- `@connect fistful.app` is in the header for every user, including those who
  never turn Fistful on.
- It depends on the userscript manager attaching cookies of another site, and
  on the browser keeping them.
- Each connection check is a request. It is made only when the Fistful tab is
  open or while the user is connecting.

### Neutral

- What the script keeps on Fistful, and how that is encrypted, is a decision of
  its own. So is uploading transactions there.

## Alternatives Considered

| Alternative | Why Rejected |
|-------------|-------------|
| Sign in with Google inside the script | Runs on the bank's page, and leaves the script holding a token |
| A pairing code or API key pasted into the settings | A stored credential, which ADR-010 forbids |
| Use the website's own session cookie | It opens the whole account; the script needs only its own setup |
| Connect the browser to a household | Most people who use the script have none. Uploading to a household can get its own connection later |
| Run the script on fistful.app and pass a token through GM storage | Same stored credential, by another route |

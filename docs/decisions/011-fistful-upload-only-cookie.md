# ADR-011: Connect to Fistful with an Upload-Only Cookie

> **Status:** Draft  
> **Date:** 2026-12-24  
> **Author:** @meseer  
> **Supersedes:** —  
> **Superseded by:** —  

## Context

Fistful (fistful.app) is a second, optional destination for the data this
script collects, next to Monarch. Before anything can be uploaded there, the
script has to know which household the browser belongs to, and Fistful has to
know the request may add data to it.

People sign in to Fistful with Google. The script runs on the banks' pages, so
it must not take part in that sign-in, and ADR-010 forbids it to store any
credential that comes out of it.

## Decision

**The user connects a browser on fistful.app, and fistful.app sets a cookie
that can only upload.** The script opens `https://fistful.app/connect` in a
small window. The user signs in with Google there, picks a household and
presses Connect. Fistful sets an `HttpOnly` cookie for its own domain, tied to
that household and that browser.

- `GM_xmlhttpRequest` attaches the cookie to requests to fistful.app, the way
  it already attaches Monarch's session cookie (ADR-007). The script cannot
  read it, and stores nothing but the on/off choice (`fistful_enabled`).
- The cookie names no person and opens no data. Fistful answers with the
  household's name and the name of the connection, nothing else.
- The connection ends when the user disconnects in the script's settings or on
  fistful.app, or after its expiry date.
- The script asks Fistful whether it is connected. It does not watch the
  window: Google's sign-in page can cut the link between two windows, and
  `window.closed` then reads true while the user is still signing in.
- **Fistful is off by default.** While it is off, the script sends nothing to
  fistful.app. Monarch uploads do not change either way.

## Consequences

### Positive

- No credential in GM storage, exports, sync or logs. The guard in
  `test/guards/noStoredCredentials.test.js` needs no exception.
- A leaked cookie can add data to one household, and cannot read any.

### Negative / Trade-offs

- `@connect fistful.app` is in the header for every user, including those who
  never turn Fistful on.
- It depends on the userscript manager attaching cookies of another site, and
  on the browser keeping them.
- Each connection check is a request. It is made only when the Fistful tab is
  open or while the user is connecting.

### Neutral

- Uploading to Fistful is not part of this decision.

## Alternatives Considered

| Alternative | Why Rejected |
|-------------|-------------|
| Sign in with Google inside the script | Runs on the bank's page, and leaves the script holding a token |
| A pairing code or API key pasted into the settings | A stored credential, which ADR-010 forbids |
| Use the website's own session cookie | It can read the household's data; the script needs only to add to it |
| Run the script on fistful.app and pass a token through GM storage | Same stored credential, by another route |

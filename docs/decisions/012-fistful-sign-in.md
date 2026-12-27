# ADR-012: Fistful Sign-In Leaves No Credential in the Script

> **Status:** Accepted  
> **Date:** 2026-12-25  
> **Author:** @meseer  
> **Supersedes:** —  
> **Superseded by:** —  

## Context

Users can sign in to Fistful (fistful.app) from the settings, or when they sync.
The first sync waits until they sign in or skip it, later ones never wait. It is
optional, and uploads to Monarch do not depend on it. The script runs on the
banks' pages, and ADR-010 forbids it to store a credential.

## Decision

**The user signs in on fistful.app, never inside the script.** With Google, or
with a passkey they made there before. The script opens that page in its own window, and stores only whether somebody is signed in, and
that the user answered the first offer.

**What it sends about its use never says who the user is.** Two things go to
fistful.app, both without cookies and never in one message:

- Once a day a random number, the script's version, and whether somebody is
  signed in, so that devices can be counted. The first offer and the settings
  say so.
- After a sync the bank, the result, the time, how many accounts and
  transactions, and a word for where it failed. Never a name, an amount or an
  error message. It starts with the sync after the one that shows a note about
  it, and a switch in the settings turns it off.

## Consequences

- No credential in GM storage, exports or logs, so the guard in
  `test/guards/noStoredCredentials.test.js` needs no exception.
- `@connect fistful.app` is in the header for every user, including those who
  never sign in.

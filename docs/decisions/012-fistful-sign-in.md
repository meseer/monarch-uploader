# ADR-012: Fistful Sign-In Leaves No Credential in the Script

> **Status:** Accepted  
> **Date:** 2026-12-25  
> **Author:** @meseer  
> **Supersedes:** —  
> **Superseded by:** —  

## Context

Users can sign in to Fistful (fistful.app) from the settings. It is optional,
and uploads to Monarch do not depend on it. The script runs on the banks'
pages, and ADR-010 forbids it to store a credential.

## Decision

**The user signs in on fistful.app, never inside the script.** The script opens
that page in its own window, and stores only whether Fistful is on. Fistful is
off by default, and while it is off the script sends nothing to fistful.app.

## Consequences

- No credential in GM storage, exports or logs, so the guard in
  `test/guards/noStoredCredentials.test.js` needs no exception.
- `@connect fistful.app` is in the header for every user, including those who
  never turn Fistful on.

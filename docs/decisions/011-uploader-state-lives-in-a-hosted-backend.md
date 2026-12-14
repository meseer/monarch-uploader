# ADR-011: Uploader State Lives in a Hosted Backend

> **Status:** Draft  
> **Date:** 2026-12-13  
> **Author:** @meseer  
> **Supersedes:** —  
> **Superseded by:** —  

## Context

Everything the uploader remembers lives in the userscript manager's storage
(`GM_setValue`): account mappings and settings, category and holdings mappings,
last sync dates, balance checkpoints, cardholders, sync locks, and the record of
uploaded transactions that prevents duplicate uploads (the dedup store).

That storage has proved unable to carry the dedup store:

- **Writes can be lost silently.** Violentmonkey's Manifest V3 build keeps each
  tab's copy of the script's values in its service worker's memory and builds it
  only when the page loads. After the worker restarts, which a computer sleep
  makes likely, it drops every `GM_setValue` from tabs loaded before the restart.
  Those tabs still read their own writes, so nothing looks wrong. In December
  2026 a sync made this way recorded nothing. The next sync uploaded one pending
  and one settled transaction to Monarch a second time.
- **A page cannot tell.** Every read is served from the tab's own copy, and the
  manager never reports a dropped write. The mitigations shipped in 11.2.0 (skip
  pending transactions Monarch already holds; warn before syncing from a page
  that slept) narrow the window but cannot close it: once a transaction has
  settled, nothing in Monarch identifies it as already uploaded.
- **It is per browser.** A second computer, browser or profile starts empty and
  re-uploads everything in its lookback window. The uploader cannot be used from
  more than one place.
- **It is per user script manager, not per user.** Clearing the manager, or
  switching between Violentmonkey and Tampermonkey, loses all state.

Two earlier designs addressed cross-device use. `docs/design/cloud-sync.md`
(Firebase) syncs GM storage to the cloud but keeps it as the local copy, so a
dropped local write is still dropped, and then synced. The mobile app's
`docs/design/mobile-app/backend.md` makes a backend the source of truth but
targets Supabase and only the planned app.

## Decision

**A hosted backend on Cloudflare is the system of record for all uploader
state, and the userscript stops keeping state in userscript manager storage.**

1. **One service for all users.** The project runs one multi-tenant backend
   for everyone who installs the public userscript, and later for the mobile
   app. Each user's data is isolated from everyone else's.
2. **Server-acknowledged writes.** A change counts as saved only when the
   backend has confirmed it. A sync does not report success, and does not move
   on to the next account, until the transactions it uploaded are recorded.
3. **Fail closed.** When the backend cannot be reached or the user is not signed
   in, syncing stops with a clear message. It never falls back to uploading
   without a dedup check.
4. **No state in GM storage.** Userscript manager storage holds only
   device-local preferences whose loss is harmless (debug level, development
   toggles), and the Monarch CSRF token that ADR-007 and ADR-010 already allow.
   Caching backend data there is not part of this decision. It may be added
   later only for rarely changing data, only as a cache that the backend can
   always overrule, and only if measurements show a need.
5. **Credentials still never leave the browser.** ADR-010 applies unchanged,
   and extends to the backend: it never receives an institution's or Monarch's
   credentials. The user's own backend session is held by the browser (an
   `HttpOnly` cookie on the backend's domain) and is never read or stored by the
   script.
6. **Identity is the backend's own.** Users sign in to the backend with an
   identity provider. The backend is not tied to a Monarch login, and never sees
   Monarch credentials.

How this is built is described in
[Backend State Service](../design/backend-state-service.md).

## Consequences

### Positive
- Lost writes stop causing duplicate uploads: the record of what was uploaded
  is written to, and confirmed by, a store that does not drop writes silently.
- The uploader works across browsers, profiles and computers with one set of
  mappings and one dedup store.
- Sync locks can be real: a lease held by the backend stops two devices, not
  just two tabs, from syncing the same account at once.
- The planned mobile app gets the backend it needs.
- Reinstalling or switching userscript managers no longer loses anything.

### Negative / Trade-offs
- The uploader needs the network and the backend to sync. An outage of the
  service stops every user's syncs.
- The project now operates a service that holds other people's personal data:
  account names, mappings, transaction dates and merchant names, cardholder
  names, balance checkpoints. That brings privacy, security, data deletion and
  export obligations, and running costs.
- Users have to sign in to a second service.
- Every storage access becomes asynchronous. The client's storage layer (49
  `GM_getValue` sites, 138 `accountService` calls in 31 files) has to be
  reworked.
- Requests to the backend's domain need a new `@connect` entry in the
  userscript header. That is a major version.

### Neutral
- Existing users' data is imported once from GM storage. After that, GM storage
  is no longer the source of anything.
- The following are left to the design and later decisions: the identity
  providers, the storage engine, whether data is encrypted on the client, and
  whether any GM cache is worth having.

## Alternatives Considered

| Alternative | Why Rejected |
|-------------|-------------|
| Keep GM storage; add more detection (sleep warning, Monarch checks) | Cannot detect a dropped write from the page; settled duplicates stay possible; still one browser only |
| Sync GM storage to a backend (`cloud-sync.md`) | Keeps GM storage as the local copy, so a dropped write is still lost before it can sync; adds CRDT merge complexity |
| Store the dedup record in Monarch (IDs in transaction notes) | Settled rows lose their IDs at reconciliation by design; Monarch's CSV `id` column does not round-trip (ADR-008); no place for mappings and settings |
| Switch users to Tampermonkey | Does not fix cross-device use; behaviour under Manifest V3 is unverified; users cannot be made to switch |
| Self-hosted backend per user | Every user would have to deploy and run Cloudflare resources; most will not |
| Supabase / Postgres (`mobile-app/backend.md`) | The project is moving to Cloudflare; per-user Durable Objects give serialized, strongly consistent writes without a shared database |

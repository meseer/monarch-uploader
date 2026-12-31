# ADR-021: A Sync Loads an Account Once and Gives It to Every Sink

> **Status:** Accepted  
> **Date:** 2026-12-31  
> **Author:** @meseer  
> **Supersedes:** [ADR-017](017-transactions-to-fistful-as-well.md), only for "A sync reads recent transactions from the institution a second time"  
> **Superseded by:** —

## Context

ADR-001 separates sources from sinks, but it left the loading to hooks that live
in the Monarch sink. When Fistful came as a second sink (ADR-017), it got a reader
of its own that asks the institution again. So one sync loads the same account
twice. A cache for the time of a sync hides a part of it, and each institution
needs its own.

## Decision

**The source loads, the orchestrator holds, and a sink gets.** A sink does not know
where the data came from, and can't ask for it. It gets no API client.

**A sync loads an account once.** Before that, the orchestrator asks each sink how
far back it needs the account. It loads from the earliest of these days, and cuts
the data to what each sink asked for.

**Monarch keeps getting each institution's own rows.** The ids of its transactions
are made from them, so anything else could upload transactions again. Fistful gets
the neutral facts of ADR-017, which the source makes.

**A sink that does not answer holds up nobody.** The sync goes on without it after
a few seconds. Its step shows as failed, and the next sync makes up for it.

**What an institution's data means belongs to its source.** So a rule that two
sinks need, such as what counts as pending, is in `source/`.

**A cache for the time of a sync is only for answers that cover several accounts**,
such as a list of all accounts or exchange rates.

## Consequences

- Institutions move one at a time. Until one has, it works as before.
- Two tests hold the direction. `test/guards/sinksDoNotFetch.test.js` lists what in a
  sink can still ask an institution, and `test/integrations/recordedSyncs/` lists
  what a sync still asks for twice. Both lists only get shorter.
- `recordedSyncs` also records what Monarch gets from two syncs of every
  institution. Moving one must not change its record.
- A source has to be able to cut what it loaded to a later day, with the same result
  as loading from that day.
- A new sink needs no code for each institution, unless it wants more than the facts.

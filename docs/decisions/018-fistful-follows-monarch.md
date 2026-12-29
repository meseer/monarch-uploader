# ADR-018: Fistful Follows What the User Does in Monarch

> **Status:** Accepted  
> **Date:** 2026-12-29  
> **Author:** @meseer  
> **Supersedes:** [ADR-017](017-transactions-to-fistful-as-well.md), only for "A sync sends only what the institution says"  
> **Superseded by:** [ADR-019](019-every-migrated-account-goes-on.md), only for accounts that Monarch connects by itself  

## Context

After the migration, only the institution's side went on. So a category that was
picked during a sync never reached Fistful, and new transactions stood there
without one. A purchase that was pending on the day of the migration kept its
"Pending" tag for good, and an account that was closed or hidden in Monarch was
not in Fistful.

## Decision

**With transaction sync on, both sides of an account go on.** After the
institution's rows, a sync reads the account's recent transactions from Monarch
and sends them the way the migration does. The two stay apart: the institution's
rows still carry nothing from Monarch.

**That includes accounts that were not migrated**, from the month in which
transaction sync was turned on. The migration is about the history before that.
The setting says that categories, tags and notes are sent.

An account that is only migrated in part goes on in the migration, and is left
out here until that is finished.

**What Monarch says about migrated accounts is compared after each sync.** Only
one that was renamed, closed, hidden or otherwise changed is sent again. For an
account that this script does not sync, the balance counts as well.

**The "Pending" tag becomes a status.** Monarch takes what this script uploads as
posted, so the tag is what tells. One that is older than 60 days was forgotten,
and counts as posted.

## Consequences

- A sync reads recent transactions from Monarch, one request for each hundred.
- A change in Monarch to a transaction from before those recent months does not
  arrive, and neither does the deletion of a posted one.
- Accounts that Monarch connects by itself get new balances, but no new
  transactions.

# ADR-019: Every Migrated Account Goes On in Fistful

> **Status:** Accepted  
> **Date:** 2026-12-29  
> **Author:** @meseer  
> **Supersedes:** [ADR-018](018-fistful-follows-monarch.md), only for "Accounts that Monarch connects by itself get new balances, but no new transactions"  
> **Superseded by:** [ADR-022](022-migrate-again.md), only for "A changed one from before stays as it was"  

## Context

An account that Monarch connects by itself, or that the user keeps there by hand,
stopped at the day of its migration: later transactions stayed in Monarch. With
them, somebody can use both for as long as they like.

What does not follow was only written down as a consequence. It is a promise about
what the user will find, so it belongs with the decisions.

## Decision

**Every migrated account goes on, whoever connects it.** With each sync, whichever
institution it is for, the uploader reads the recent transactions of the migrated
accounts that it does not sync itself, all of them with the same requests. That
includes a mapped account whose sync the user turned off. It sends
an account only when its description, its balance or one of those transactions
changed.

**Recent means from the month of two weeks before the last time**, or from the
month of the oldest transaction that is still pending in Fistful. Somebody who does
not sync for months misses nothing.

**An account that is new in Monarch is migrated first**, with "Migrate more".

**What follows from Monarch, and what does not:**

| In Monarch | In Fistful |
| --- | --- |
| A new transaction | Arrives with the next sync |
| A changed one from the recent months | Changes with the next sync |
| A changed one from before | Stays as it was |
| A deleted one | Stays |
| A closed, hidden or renamed account | Changes with the next sync |
| An attachment | Stays in Monarch |

The user reads the two that matter at the end of a migration.

## Consequences

- A sync asks Monarch once more for each hundred recent transactions of those
  accounts, also when nothing is new.
- To follow deletions and old edits, the whole history would have to be read again
  with each sync.

# ADR-022: Accounts Can Be Migrated Again

> **Status:** Accepted  
> **Date:** 2026-12-31  
> **Author:** @meseer  
> **Supersedes:** [ADR-019](019-every-migrated-account-goes-on.md), only for "A changed one from before stays as it was"  
> **Superseded by:** —  

## Context

A sync follows the recent months of Monarch. For an older edit, the user had to
delete everything in Fistful and migrate from the start, which sends and stores
each transaction anew.

## Decision

**"Migrate again" in the settings reads migrated accounts from start to end once
more.** It sends the same rows under the same ids, so what did not change is left
as it is, and what did change is updated. Nothing is deleted first.

**It is the same migration.** It can be paused, and goes on where it stopped. All
migrated accounts are ticked at first. Until one is through, it stays migrated and
goes on following Monarch.

**A transaction that was deleted in Monarch still stays in Fistful.** The user
reads that at the end.

## Consequences

- It asks Monarch as much as the first time: a request for each hundred
  transactions.
- Syncs stay as they are, and never read the whole history.

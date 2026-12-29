# ADR-020: Every Account Has Holdings in Fistful

> **Status:** Accepted  
> **Date:** 2026-12-29  
> **Author:** @meseer  
> **Supersedes:** —  
> **Superseded by:** —  

## Context

An account in Monarch has either a balance or holdings, and with holdings its
balance is whatever Monarch adds up, without looking at currencies. Fistful does
not need that choice: cash is a holding of its currency, so one account can have
several currencies, securities and a balance.

## Decision

**A sync sends the whole list of what an account holds today.** Every holding has
its own currency, and cash is one of them. An account without securities sends
none, because its balance already says the same.

**The institution's balance is sent as before.** It counts for its day. Holdings
only stand in for it on days without one.

**The institution comes first.** Monarch's list is only used for accounts that
this script does not sync. Monarch keeps no currency for a security, so its values
are taken as the account's currency.

**All of the list or nothing.** What is missing in the list counts as sold. When a
part can't be read, or an answer comes without it, the sync sends its transactions
and balances without holdings.

## Consequences

- One more entry for each investment account and day.
- Past holdings are not known. The list starts with the first sync.
- Institutions that list no securities, such as Canada Life, only have a balance.

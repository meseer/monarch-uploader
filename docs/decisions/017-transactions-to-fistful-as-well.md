# ADR-017: Transactions Can Go to Fistful as Well, Locked in the Browser

> **Status:** Accepted  
> **Date:** 2026-12-27  
> **Author:** @meseer  
> **Supersedes:** —  
> **Superseded by:** [ADR-018](018-fistful-follows-monarch.md), only for "A sync sends only what the institution says", and [ADR-021](021-load-once-and-give-to-every-sink.md), only for reading a second time  

## Context

A user who keeps the setup on Fistful (ADR-014) can want the transactions there
too. Fistful should not be able to read them.

## Decision

**It is optional, and in addition to Monarch.** A sync to Monarch goes exactly as
before. What goes to Fistful is sent after it, account by account, whatever became
of the sync to Monarch. A failure shows as a step of its own, and the next sync
makes up for it.

**A sync sends only what the institution says.** No Monarch category, no Monarch
account and no mapping. Every integration has a `BankFactsReader` for it: a
description of the account, and a function that reads whole months. Everything
else is shared. `SyncHooks.bankFacts` is required, so an integration that sends
nothing has to say so with `null`. Money in is plus, whatever sign the institution uses. A row that
can't be read is reported and left out, never guessed.

**Rows are locked in the browser before they are sent.** The script gets the half
of a key that locks, and never the half that opens. So neither Fistful nor
whoever reads the script's storage can open a transaction once it was sent.

**The keys are part of the synced setup.** Every browser of the user sends
transactions once it was turned on in one, and stops once it was turned off.

**Every sync sends the recent months whole.** It needs no record of its own of
what was sent: a row has the same id in every sync, so a repeated one changes
nothing, and one that the institution took back goes away.

**The history comes from Monarch.** It goes back further than most institutions
do, and has the user's categories, tags, notes and splits. So the user is asked
once whether to bring it, for all accounts or some, and the settings have it at
any time. It is copied page by page with Monarch's own API, which is only read,
and goes on where it stopped. A split transaction arrives as its parts.

An account whose history came from there starts at the month before that day, so
that the user's devices can pair both records of the same transaction. An account
without it starts at the month in which sending was turned on. After that, both
go on the same way.

## Consequences

- Monarch's comments and files are not copied.
- Monarch keeps no currency. In an investment account, the notes or the currency
  tag of a transaction say what its amount is in. Any other account has amounts in
  its own currency, and the notes add what the shop charged. An account's currency
  is the one its institution gives, or what its name says.
- A purchase of a security takes money out, also where Monarch has it as positive.
- A sync reads recent transactions from the institution a second time.
- A new integration needs a `BankFactsReader`, about 100 to 300 lines.
- Investment accounts send their activity and balance, not what they hold.
- `@noble/post-quantum` is a new dependency, because browsers don't have the
  algorithm yet.

# ADR-014: The Setup Is Kept on Fistful in Parts, and Locked Where It Is About Accounts

> **Status:** Accepted  
> **Date:** 2026-12-26  
> **Author:** @meseer  
> **Supersedes:** —  
> **Superseded by:** —  

## Context

The setup (settings, category choices, accounts and their mappings) lives in the
userscript manager's storage of one browser. A second browser starts from
nothing, and a lost storage loses it all. Users who sign in to Fistful
(ADR-012) can have it kept there. It names their bank accounts and some of the
shops they use, so Fistful should not be able to read all of it.

## Decision

**It is optional.** Only a user who turned it on has a copy. The setup in this
browser stays, and every change is saved to both.

**With it on, a sync starts only once it has the newest setup.** This browser
alone can't tell what another one has uploaded
([ADR-013](013-fistful-records-what-was-uploaded.md)). When Fistful can't be
reached, the user can try again or turn the copy off, and nothing is uploaded
until then.

**The setup is kept in parts.** Each institution's settings are one part and
readable. Category choices and everything about accounts are locked in the
browser, with a key that comes from a passkey only the user has. Category
choices are locked because some institutions name no category, and then the
choice is kept under the shop's name.

**The key is held in memory only.** A window of fistful.app gives it to the
page, locked with a one-time code that only the two know, and closes by itself.
Without the key, settings are still saved, and the rest waits for the next sync.
This follows ADR-010: nothing that opens something is ever stored.

**Changes are merged setting by setting.** The script remembers what both sides
agreed on last. That tells it which side changed what. When both changed the
same setting, the later save wins. When two setups meet for the first time,
gaps are filled from both sides, and Fistful's value wins where they differ. The
one exception is the choice not to share how syncs go: a no wins. The user then
sees what this browser had chosen differently, and can use that instead.

**A setup belongs to one Monarch household.** Its mappings name Monarch
accounts, which exist nowhere else. When Monarch knows none of them, the user is
asked before the setup is used and before a sync. Otherwise the sync would ask to
map every account again, and that would change it in every browser.

**A lost value is not a removed one.** When the storage loses a value or can't
be read, its parts come back from Fistful. A user who removes everything leaves
an empty list behind, which tells the two apart. It is checked when the page
opens, before anything can write over the gap.

**The copy belongs to one person.** When somebody else signs in to Fistful in
the same browser, nothing is sent, and they are asked first.

**What never leaves the browser:** Monarch's request token, credentials that old
versions left behind. The record of uploaded transactions is shared, but not as
part of the setup: it has its own rules (ADR-013).

## Consequences

- A window opens at the first sync after a page load, and the sync waits for it.
- A version that finds parts in a newer shape leaves them alone and asks for an
  update.
- `src/core/storageAdapter.ts` decides what belongs to the setup. A new stored
  value has to go to the right one of its two stores.

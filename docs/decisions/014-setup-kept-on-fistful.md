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
browser stays until the user removes it, and every change is saved to both.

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

**The key is stored, so a browser is unlocked once.** A window of fistful.app
gives it to the page, locked with a one-time code that only the two know, and
closes by itself. The script stores it once it has opened the setup, because each
institution's page would otherwise open the window again.
The window that signs the user in gives it too, so in a new browser one use of
the passkey signs in and brings the setup.
Without the key, settings are still saved, and the rest waits for the next sync.
This key opens the synced setup and nothing else: no institution, not Monarch,
and not the user's passkeys. It is of no use without being signed in to Fistful,
where the setup is. It is deleted when the user signs out, disconnects the
browser, makes a new key or turns sync off. ADR-010 still holds for the
credentials of institutions.

**Changes are merged setting by setting.** The script remembers what both sides
agreed on last. That tells it which side changed what. When both changed the
same setting, the later save wins. When two setups meet for the first time,
gaps are filled from both sides, and Fistful's value wins where they differ. The
one exception is the choice not to share how syncs go: a no wins. The user then
sees what this browser had chosen differently, and can use that instead.

**A browser stores none of the setup once Fistful has it.** There is no setting
for that. After it was turned on, and after each sync, the script reads all of it
back from Fistful and tells it every upload that only this browser knew. When
both are the same, it removes the setup here. While a sync is running or the user
still has to settle a conflict, it waits for the next time. From then on the
setup is in the memory of an open page and nowhere else here:

- A page that was just opened gets it before a sync or the settings. When it
  does not come, for whatever reason, nothing is synced: an empty setup would map
  every account anew and upload everything again.
- A change that is not saved yet is tried again, and holds the page back when it
  is closed.
- When the user makes a new key, the record of uploads is gone with the old one,
  so the user is asked once before a sync.
- Turning cross-device sync off can bring it back.
- Whoever loses the passkey and has no recovery code loses the setup, because no
  browser has another copy.

**Every account's record is saved, not only the one that syncs.** Another
browser gets all accounts at once. If the record of one of them is missing, it
uploads that account's transactions again. So turning the copy on saves the
records first and the accounts after them, and each sync saves what is left.

**A browser that leaves takes the record along.** Before the copy is turned off
or the user signs out, the browser gets what the others uploaded. Otherwise its
next sync would upload that again.

**A setup belongs to one Monarch household.** Its mappings name Monarch
accounts, which exist nowhere else. When Monarch knows none of them, the user is
asked before the setup is used and before a sync. Otherwise the sync would ask to
map every account again, and that would change it in every browser.

**A lost value is not a removed one.** When the storage loses a value or can't
be read, its parts come back from Fistful. A user who removes everything leaves
an empty list behind, which tells the two apart. It is checked when the page
opens, before anything can write over the gap. A browser that stores none of the
setup keeps one value, which says so. If that one is lost, it looks like a new
browser: it has no accounts, so before a sync it offers to get the setup, even
if the user answered that before.

**A new key starts a new record of uploads.** What a browser told Fistful before
counts as not told then. It tells it again with its next sync, if it still stores the setup.

**The copy belongs to one person.** When somebody else signs in to Fistful in
the same browser, nothing is sent, and they are asked first.

**What stays in the browser's storage in any case:** Monarch's request token,
because the banks' pages have no other way to get it. The locks between tabs, the
log level, and which offers were answered. A no to sharing how syncs go, because
it has to count before the setup is there. Monarch's request token never leaves
the browser, and neither do credentials that old versions left behind. The record of uploaded transactions is shared, but not as
part of the setup: it has its own rules (ADR-013).

## Consequences

- Whoever can read the script's storage and is signed in to Fistful in that browser
  can read the synced setup. Before, the same storage held the setup itself.
- A browser that was unlocked stays so when the user removes the passkey or recovery
  code it was unlocked with. Disconnecting it, or signing out of all other browsers,
  locks it: the script forgets the key as soon as Fistful no longer knows the browser.
- A window opens at the first sync in a browser, and the sync waits for it.
- A version that finds parts in a newer shape leaves them alone and asks for an
  update.
- Until an account was synced on an open page, a browser that stores none of the
  setup shows no uploaded transactions for it in the settings.
- `src/core/storageAdapter.ts` decides what belongs to the setup. A new stored
  value has to go to the right one of its two stores.

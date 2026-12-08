# Shipping

Only when the user says the candidate build works and asks to ship.

## Checklist

- Version: major bump for a new institution (`npm run version:bump -- X.0.0`);
  shared-code changes ride along.
- README Supported Institutions table (alphabetical) and the install list of
  sites; say plainly what a ✅ means if it's partial (e.g. balance history
  from cash flows, not market value).
- Plan doc status and change log current.
- `npm run build:full` passes with zero warnings.

## Squash

Early commits often contain real values from discovery, so the branch is
published as **one** commit:

```bash
git fetch origin main
BEFORE=$(git rev-parse HEAD^{tree})
git reset --soft "$(git merge-base HEAD origin/main)"
git commit   # conventional message, no real values, Co-Authored-By trailer
[ "$BEFORE" = "$(git rev-parse HEAD^{tree})" ] && echo "tree identical"
```

The identical tree means the tested build is what ships. If `main` moved,
rebase and re-run `npm run build:full` instead.

`git reset --soft` keeps the index of the old `HEAD`: an edit still in the
working tree (such as a last leak fix) is not in the new commit. Run
`git add -A` before committing, and confirm `git status --short` is empty
afterwards.

Check the author: `git log -1 --format='%an <%ae>'` must be the user's usual
identity (as on `main`), not a machine hostname address.

## Leak scan

Grep the squashed commit (diff and message) for every real value seen during
discovery and testing: account, contract, person and card numbers, balances,
amounts, unit prices, names, emails, authorization codes, merchant names and
locations, and the dates and times of specific transactions. Real values leak
through code comments and examples as easily as through fixtures (a real
authorization time once ended up in a comment explaining time zones). Keep the list in your working notes (never in the
repo) and run it before each commit, not just at the end:

```bash
git show HEAD | grep -nE '<value1>|<value2>|…'
```

## PR

Draft the title and body (summary, shared-code changes and who they affect,
docs, known limits, what was tested live) in a scratchpad file. When
superseding a contributor's PR, keep their `Co-authored-by:` line in the
commit and the body. Publish only when the user asks, then follow the
`ship-pr` skill (CI `test (24.x)`, squash merge, delete the branch, pull
`main`).

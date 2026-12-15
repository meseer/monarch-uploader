# Decisions to settle with the user

After discovery, put these to the user (with `AskUserQuestion` where there
are clear options), each with a recommendation. Record every answer in the
plan's decisions log; mark your own calls as yours so the user can revisit
them.

| Topic | Question | Usual default |
|---|---|---|
| Account model | One Monarch account per source account, or split/merge (e.g. Regular and Employer portions, joint cards, sub-accounts)? | One per source account; split only when the source reports balances and transactions per part. Hard to change after release because IDs include it |
| Account type | Monarch type/subtype for each product (credit card, chequing, TFSA, RRSP, margin…)? | Reuse an existing integration's mapping for the same product |
| Signs | Direction of each row type in Monarch; how contributions, buys and sells appear for investment accounts | Money out negative. Investments: contribution = Transfer +, buy = Buy −, sell = Sell + (Wealthsimple, iA) |
| Holdings | Sync positions? | Only if Monarch can represent them well; mutual funds usually not |
| First-sync start date | From what? | Account open date or oldest transaction, else 90 days |
| Balance history | Reconstruct history? From what? | Statements (MBNA) or cash flows on top of the last known balance (iA). Never invent market value |
| Pending transactions | Include? What is the matching key, and which imperfections are acceptable? | Yes if pending and settled share a stable ID, or a key built from shared fields (authorization code and date, or date, amount, merchant and card) gives the same value for both versions. Identical same-day purchases collapsing into one pending row is acceptable; a key that can differ between pending and settled is not |
| Categories | Map institution categories? Which field is the key and which the label? | Stable code as key, label for display (PC Financial) |
| Where the UI goes | Which pages and where on them? | The dashboard plus any page the user lands on to check balances |
| Display name and logo | Settings tab name; Monarch logo | Short enough for the 250px tab column; logo from the user's Monarch upload |

Unknowns you can't settle (no sample of a withdrawal, one contract only, a
language you didn't check) go in the plan's open questions with how they'd be
resolved, and the code skips and reports such rows instead of guessing.

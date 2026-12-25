# Plan doc template

Copy to `docs/design/integration/<name>-integration-plan.md` at kickoff, add
it to `docs/README.md`, and keep it current. Real values never go in it.

```markdown
# <Institution> Integration Plan

> **Status:** Draft  
> **Updated:** YYYY-MM-DD  
> **Author:** @handle  
> **Note:** Living document. Real account numbers, IDs and balances from discovery are deliberately not recorded; placeholders only.  

## 1. Summary

| | |
|---|---|
| **Institution** | |
| **Hosts** | |
| **Products** | |
| **Capabilities** | Balance · Transactions · Dedup · Holdings · Credit limit · Balance history · Pending · Categories |

## 2. Discovery

### 2.1 Pages and endpoints
| Purpose | Request | Returns | Scope (account / user) | Steps that need it | Typical time |

### 2.2 Sources and parity
| Field | API / export | HTML | Chosen |

### 2.3 Auth
Source (in order of preference: page storage → cookies → in-memory capture), minimal headers, signed-out behaviour.

### 2.4 Stable IDs
Which fields survive a new login session; generated ID recipe if none.

### 2.5 Amounts, signs, dates
Direction field, time zone, posted vs. transaction date, pagination.

### 2.6 Languages
English verified; others if checked.

## 3. Account model
## 4. Balance
## 5. Transactions
## 6. UI injection
| # | Page | URL pattern | Anchor | Layout |

## 7. Implementation stages
## 8. Open questions
| # | Question | Status |

## 9. Decisions log
| # | Decision | Status |

## Change log
| Date | Change |
```

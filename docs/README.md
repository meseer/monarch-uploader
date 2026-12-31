# Monarch Uploader — Documentation

> **Status:** Active  
> **Updated:** 2026-12-26  
> **Author:** @meseer  

All project documentation lives here. See the [root README](../README.md) for project setup and installation.

---

## 📐 Design (`design/`)

Architecture reference documents. These explain *how* the system works and *why* it is designed that way.

| Document | Status | Description |
|----------|--------|-------------|
| [Modular Integration Architecture](design/modular-integration-architecture.md) | **Active** | Core architecture: manifest, registry, source/sink, SyncHooks, generic UI |
| [Cardholder → Owner & Tag Mapping](design/cardholder-mapping.md) | **Active** | Mapping institution cardholders to the Monarch Owner column and/or tags |
| [Native Monarch Transaction IDs](design/monarch-native-transaction-ids.md) | Draft | Replacing notes-embedded `{prefix}:{hash}` ids with Monarch's CSV `id` column. Phase 1 (write ids) shipped; **later phases blocked upstream** — see ADR-008 |
| [Monarch-Native Pending Status](design/monarch-native-pending-status.md) | Deprecated | Design for setting Monarch's own `pending` field. **Never built** — the field is read-only; see ADR-009. Kept for the reasoning and the probe technique |
| [Cloud Sync Design](design/cloud-sync.md) | Superseded | Cross-device settings sync via Firebase |
| [Metrics & Instrumentation](design/metrics-and-instrumentation.md) | Draft | Telemetry and usage analytics design |
| [Eliminate Upload Services Plan](design/eliminate-upload-services-plan.md) | Draft | Refactoring upload services into the modular architecture |
| [Settings UI Unification Plan](design/settings-unification-plan.md) | Implemented | Consolidated account storage design (now live) |
| [Skip Categorization Plan](design/skip-categorization-plan.md) | Draft | Per-account option to skip category mapping |
| [TypeScript Migration Plan](design/typescript-migration-plan.md) | Active | Phased migration from JavaScript to TypeScript (105/105 files, shared types consolidated) |
| [MBNA Integration Plan](design/integration/mbna-integration-plan.md) | Implemented | Planning document for the MBNA reference implementation |
| [iA Financial Group Integration Plan](design/integration/ia-integration-plan.md) | Draft | Discovery findings, account/balance/transaction mapping and injection points for the iA group retirement portal |
| [TD Direct Investing (WebBroker) Integration Plan](design/integration/tdwebbroker-integration-plan.md) | Draft | Discovery findings, account/currency model, holdings, activity and order sync for TD WebBroker |
| [Webull Canada Integration Plan](design/integration/webull-integration-plan.md) | Implemented | Discovery findings, account/currency model, balances, transactions and balance history for Webull Canada |
| **Mobile App** | | |
| [Mobile App Architecture](design/mobile-app/architecture.md) | Draft | High-level design: on-device API calls, WebView auth, background sync, backend, phased roadmap |
| [Mobile App — WebView Auth](design/mobile-app/webview-auth.md) | Draft | Token/cookie capture mechanics, per-integration strategy, silent re-login, network allowlist |
| [Mobile App — Backend](design/mobile-app/backend.md) | Superseded | Settings/state backend: API surface, data model, multi-device sync, Phase 2 data ownership |

---

## 📖 Runbooks (`runbooks/`)

Step-by-step operational guides. These explain *how to do specific tasks*.

| Document | Description |
|----------|-------------|
| [Adding a New Integration](runbooks/adding-a-new-integration.md) | Complete guide with incremental milestones from manifest stub to production-ready integration. AI agents run it through the `add-integration` skill (`.agents/skills/add-integration/`) |
| [Adding a New Integration — Optional Stages](runbooks/adding-a-new-integration-optional-stages.md) | Stages 7–9: balance reconstruction, pending transactions, category mappings |

---

## 🏛️ Architecture Decision Records (`decisions/`)

Immutable records of significant architectural decisions and the reasoning behind them.

| # | Decision | Status | Date |
|---|----------|--------|------|
| [ADR-001](decisions/001-modular-integration-architecture.md) | Adopt Modular Integration Architecture | Accepted | 2026-01-10 |
| [ADR-002](decisions/002-mbna-as-reference-implementation.md) | Use MBNA as the Reference Implementation | Accepted | 2026-01-15 |
| [ADR-003](decisions/003-manifest-as-source-of-truth.md) | Integration Manifest as Single Source of Truth | Accepted | 2026-01-15 |
| [ADR-004](decisions/004-docs-folder-reorganization.md) | Reorganize Documentation into docs/ | Accepted | 2026-02-20 |
| [ADR-005](decisions/005-typescript-migration.md) | Migrate Codebase to TypeScript | Accepted | 2026-03-06 |
| [ADR-006](decisions/006-shared-type-system.md) | Introduce Shared Monarch Domain Type System | Accepted | 2026-03-11 |
| [ADR-007](decisions/007-monarch-session-cookie-auth.md) | Migrate Monarch Auth from Token to Session Cookie | Accepted | 2026-05-14 |
| [ADR-008](decisions/008-monarch-csv-transaction-id-matching-does-not-work.md) | Monarch's CSV Transaction-ID Matching Does Not Work; Keep Notes-Based Tracking | Accepted | 2026-09-09 |
| [ADR-009](decisions/009-monarch-pending-field-is-read-only.md) | Monarch's `pending` Field Is Read-Only; Keep the `Pending` Tag | Accepted | 2026-09-18 |
| [ADR-010](decisions/010-credentials-are-never-stored.md) | Credentials Are Never Stored | Accepted | 2026-10-16 |
| [ADR-012](decisions/012-fistful-sign-in.md) | Fistful Sign-In Leaves No Credential in the Script | Accepted | 2026-12-25 |
| [ADR-013](decisions/013-fistful-records-what-was-uploaded.md) | Fistful Records What Was Uploaded | Draft | 2026-12-26 |
| [ADR-014](decisions/014-setup-kept-on-fistful.md) | The Setup Is Kept on Fistful in Parts, and Locked Where It Is About Accounts | Accepted | 2026-12-26 |
| [ADR-015](decisions/015-oxlint-and-typescript-7.md) | Lint with Oxlint so TypeScript Can Move to 7 | Accepted | 2026-12-26 |
| [ADR-016](decisions/016-format-with-oxfmt.md) | Format with oxfmt | Accepted | 2026-12-26 |
| [ADR-017](decisions/017-transactions-to-fistful-as-well.md) | Transactions Can Go to Fistful as Well, Locked in the Browser | Superseded in part by ADR-018 and ADR-021 | 2026-12-27 |
| [ADR-018](decisions/018-fistful-follows-monarch.md) | Fistful Follows What the User Does in Monarch | Superseded in part by ADR-019 | 2026-12-29 |
| [ADR-019](decisions/019-every-migrated-account-goes-on.md) | Every Migrated Account Goes On in Fistful | Superseded in part by ADR-022 | 2026-12-29 |
| [ADR-020](decisions/020-every-account-has-holdings.md) | Every Account Has Holdings in Fistful | Accepted | 2026-12-29 |
| [ADR-021](decisions/021-load-once-and-give-to-every-sink.md) | A Sync Loads an Account Once and Gives It to Every Sink | Accepted | 2026-12-31 |
| [ADR-022](decisions/022-migrate-again.md) | Accounts Can Be Migrated Again | Accepted | 2026-12-31 |

See [`decisions/README.md`](decisions/README.md) for ADR conventions and the template.

---

## Document Conventions

### Status Values

| Status | Meaning |
|--------|---------|
| **Active** | Current, authoritative, reflects the codebase |
| **Draft** | Proposed but not yet implemented |
| **Implemented** | Completed — kept for historical context |
| **Superseded** | Replaced by a newer document (see link) |
| **Deprecated** | No longer applicable |

### Updating Documents

- **Living docs** (`Active` status): Edit in place, update the `Updated` date in the front-matter.
- **Historical docs** (`Implemented`, `Superseded`): Do not edit; create a new document and link them together.
- **ADRs** (`decisions/`): Never edit once `Accepted`. Write a new ADR that supersedes the old one.
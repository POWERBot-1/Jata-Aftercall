# PR #157 Owner Acceptance Walkthrough — Integration Programme (Website Studio, Automation Engine, AI Front Desk)

**Repository:** `POWERBot-1/Jata-Aftercall`
**Pull Request:** `#157` (`arena/0e76ed7c-jata-aftercall` -> `main`)
**Platform Owner:** GITANYA KARIUKI
**Date:** 2026-12-11
**Supersedes / Reconciles:** PR #157's earlier `docs/evidence/programme-integration-2026-12-07/review/OWNER-WALKTHROUGH.md` (recorded at `282a97ab852f2a24974bb639c72363556430d95f` before `main` advanced to `71aa736ca41473f14447fcd3a8f9316a06018cf9`) and activates the mandatory D1/D5 restoration clause in `docs/agents/DESCOPED_AUTOMATION_GATES_2026-12-11.md`.

---

## 1. Authoritative Repository References (Verified Paths Only)

Every path below exists in the repository and governs this release:

- `docs/agents/OWNER_DECISIONS_AND_ACCEPTANCE.md` — Platform Owner policy, scope, and gate decisions (including 2026-12-11 D1/D5 restoration for PR #157).
- `docs/agents/DESCOPED_AUTOMATION_GATES_2026-12-11.md` — Security and testing prerequisites binding any Automation Engine release (D1 SQL/CAS proof, D5 schema-qualified rollback & multi-migration cleanup).
- `docs/agents/OWNER_DIRECTIVE_2026-12-09_FULL_PROGRAMME_COMPLETION.md` — Verbatim owner directive prohibiting PGlite substitution, completeness bypasses, or PR-author self-review as independent review.
- `docs/agents/PR170-VERIFICATION-2026-12-11.md` — Verification record of `main` (`71aa736ca41473f14447fcd3a8f9316a06018cf9`), documenting CI timeout fixes and aggregate gate posture.
- `docs/agents/RELEASE_GATE_AND_RUNBOOK.md` — Baseline P0–P3 release gate checklist and deployment preparation controls.
- `INTERACTIVE_BUSINESS_E2E_RUNBOOK_2026-10-02.md` — Authoritative Interactive Business §66 17-step E2E runbook (`tests/e2e/interactive-business-journey.test.ts`, `.github/workflows/interactive-business-e2e.yml`). *(Note: `INTERACTIVE_BUSINESS_E2E_RUNBOOK.md` without the date suffix does not exist in this repository.)*
- `WEBSITE_STUDIO_2_0_RELEASE_VERIFICATION.md` — Website Studio 2.0 release verification baseline.
- `docs/integration/ARCHITECTURE.md` — Integration Programme architecture across Website Studio, Automation Engine, and AI Front Desk.
- `docs/integration/ROLLBACK-20261207-integration-programme.md` — Level 1 / Level 2 / Level 3 rollback runbook enforced by `scripts/db/rollback-integration-programme.mjs`.
- `docs/evidence/programme-integration-2026-12-07/review/OWNER-WALKTHROUGH.md` — Prior D1–D5 walkthrough captured at `282a97ab852f2a24974bb639c72363556430d95f` (preserved verbatim).
- `docs/agents/PROGRAMME_READINESS.json` — 46-requirement administrative readiness register verified by `scripts/admin/check-programme-readiness.mjs`.
- `docs/release/EVIDENCE-MANIFEST.sha256` — Cryptographic SHA-256 manifest of 69 required release governance artifacts verified by `scripts/ci/verify-evidence-manifest.mjs`.

---

## 2. Preservation & Reconciliation Lineage

| Ref / Artifact | Exact Commit SHA | Preservation Status |
| --- | --- | --- |
| `origin/main` (base) | `71aa736ca41473f14447fcd3a8f9316a06018cf9` | Untouched |
| Preserved PR #157 head (`origin/arena/0e76ed7c-jata-aftercall`) | `282a97ab852f2a24974bb639c72363556430d95f` | Preserved in full merge history (no rebase, no force-push) |
| Merge-base (`main` <-> PR #157) | `ee59d95fb499136cb0a68640c9ac820b35b2aa4f` | Preserved |
| Auxiliary preservation branches (`remediation/pr157-d3-build-20261208`, `docs/owner-descope-d1-d5-2026-12-11`, `execution/ai-front-desk-upgrade`) | `4540e71db464...`, `37e16133a720...`, `64c6953eff58...` | Untouched |
| Reconciliation merge commit on `arena/7ae0f85a-jata-aftercall` | `17dcbea` (see `git log`) | Non-fast-forward merge retaining both parents (`71aa736c` and `282a97ab`) |

### Explicit Resolution of All 6 Merge Conflicts & Overlapping Files

| File | Conflict Type | Resolution Applied | Verification Rationale |
| --- | --- | --- | --- |
| `docs/agents/PROGRAMME_READINESS.json` | Content conflict | Kept `main` verbatim | `main` already records the §032 540-line spec and all 46 2026-12-09 Platform Owner dispositions; passes `check-programme-readiness.mjs`. |
| `package.json` | Content conflict (`ws` range) | Kept `main` pins (`next` `16.5.1`, `ws` `8.23.1`, `eslint-config-next` `16.5.1`) + `main` script `test:e2e:mjengo` + PR #157 scripts `test:db:trigger-cas`, `test:db:rollback-gate` | Preserves D3 `ws` 8.23.1 security pin (GHSA-37g9-w4hg-h9qr) and MJENGO E2E script while exposing restored D1/D5 runners. |
| `package-lock.json` | Content conflict | Kept `main` verbatim | Only scripts differed in `package.json`; keeps 0 production audit advisories. |
| `prisma/migrations/20261122000000_product_lifecycle_execution_ledger/migration.sql` | Add/Add conflict | Kept `main` byte-for-byte | Baseline migrations must remain immutable (`scripts/ci/rehearse-candidate-migrations.mjs` enforces exact baseline digest match); preserves 61-byte index name `ProductLifecycleExecutionTask_product_business_subscription_idx`. |
| `prisma/schema.prisma` | Content conflict (4 hunks) | Kept all `main` models (`Agent*`, `Payment.verifiedAt`, `Mjengo*`, `ProductLifecycleExecution*` with explicit 61-byte `map:`) and added PR #157's 9 Integration Programme models + `Business` back-relations | Guarantees zero schema drift against `scripts/ci/schema-drift-baseline.json` (`entries: []`). |
| `tests/unit/repair-guards.test.ts` | Content conflict (2 hunks) | Combined `main`'s `20261209`–`20261211` migrations + `authorizedPaymentVerificationTimestamp` with PR #157's `20261207000000_integration_programme` and `20261207120000_event_lease` | Preserves full additive migration guard across all migrations on disk. |
| `lib/db.ts` *(auto-merged overlap)* | Duplicate key hazard | Removed duplicate `productLifecycleExecutionRun`/`Task`/`Event` keys introduced at two different positions | Prevents TypeScript `TS1117` duplicate object literal key failure. |
| `tests/unit/autopilot-execution-rollback-isolation.test.ts` & `tests/unit/autopilot-phase1-hardening.test.ts` *(auto-merged overlap)* | Fixture date drift | Kept `main`'s deterministic `vi.useFakeTimers()` grace-window dates (`2026-11-*`) | Preserves deterministic real grace-window assertions from `main`. |
| `app/api/paystack/verify/route.ts` *(auto-merged overlap)* | Clean additive merge | Retained both `main`'s `mjengoSubscription` / `verifiedAt` handling and PR #157's idempotent `!settled.alreadySettled` `emitPaymentVerified` hook | Verified no silent drop of either payment path. |
| `app/globals.css` *(auto-merged overlap)* | Clean additive merge | Retained `main`'s MJENGO OS homepage styles and PR #157's Website Studio `.studio-shell` rules strictly above `.ws-notice` | Verified CSS ordering and cascade isolation. |

---

## 3. Hardening Changes Applied on the Reconciled Candidate

1. **AI Front Desk Single-Invocation Fix (`lib/frontdesk-graph/orchestratedTurn.ts`, `tests/unit/frontdesk-graph-runtime.test.ts`):**
   - Defect fixed: PR #157 previously invoked `handleAIFrontDeskTurn` once in `orchestratedTurn.ts` and a second time inside the `ground` node of `cachedGraph` (causing duplicate message/order/enquiry/escalation side effects when `AI_FRONTDESK_GRAPH` was enabled; PR #157's `tests/unit/ai-chat-graph-grounding.test.ts` mocked `handleAIFrontDeskTurnWithGraph` and therefore did not observe it).
   - Fix applied: Build the turn-scoped graph inside the fail-soft `try` boundary with `turn: async () => authoritative` and `detectInjection: deps.detectInjection`, preserving `__setGraphForTests` overrides for unit tests. Verified with two new unit tests asserting `turn` is called exactly once on both normal completion and fail-soft checkpoint failure.
2. **D1 Static-SQL Safety Hardening (`lib/automation/triggerProjection.ts`, `tests/unit/automation-trigger-projection.test.ts`):**
   - Addresses `docs/agents/DESCOPED_AUTOMATION_GATES_2026-12-11.md` §2: replaced dynamic `${inList}` / `${versionClause}` template interpolation inside `$executeRawUnsafe` with two compile-time static SQL constants (`CLAIM_SQL_STATUS_ONLY`, `CLAIM_SQL_WITH_VERSION`) and positional `$1..$8` bindings covering all 4 `CLAIMABLE_STATUSES`, verified by a static-SQL invariant unit test.
3. **D5 Schema-Qualified Rollback & Multi-Migration Unregistration (`scripts/db/rollback-integration-programme.mjs`, `tests/integration/rollback-command-gate.test.ts`):**
   - Addresses `docs/agents/DESCOPED_AUTOMATION_GATES_2026-12-11.md` §3:
     - Strictly validates `activeSchema` against `/^[A-Za-z_][A-Za-z0-9_]*$/`.
     - Explicitly schema-qualifies all evidence reads (`SELECT * FROM "${activeSchema}"."${table}"`) and drops (`DROP TABLE IF EXISTS "${activeSchema}"."${table}"`).
     - Asserts `EVIDENCE_TABLES` is a strict subset of `DROPS_IN_ORDER` at module load.
     - Unregisters **both** integration-programme migrations (`20261207000000_integration_programme` and `20261207120000_event_lease`) from `"${activeSchema}"."_prisma_migrations"` without touching any other migration rows.
4. **CI Gate Restoration (`.github/workflows/release-validation.yml`):**
   - Added mandatory job `automation-gates-d1-d5` on real `postgres:18` (native Prisma Client, zero PGlite substitution) executing:
     1. `node scripts/verification/native-concurrency-proof.mjs` (D1 SQL concurrency proof)
     2. `npm run test:db:trigger-cas` (D1 real-module version-CAS gate)
     3. `npm run test:db:rollback-gate` (D5 real CLI rollback gate)
     4. Migrated & synthetically seeded PG 18 Integration Programme acceptance suite (11 real-PostgreSQL integration test files covering Automation Engine, API routes, worker leasing, cross-platform journeys, workflow authoring, Website Studio publication state machine, and order/booking/enquiry/payment producers).
   - Wired `automation-gates-d1-d5` into `release-gate`'s `needs:` and failure checks so the aggregate gate blocks on any D1, D5, or staging-acceptance failure.

---

## 4. Mandatory Release Gate Matrix (Truthful Status Tracking)

Statuses are populated ONLY from observable runs on the exact reconciled SHA. No evidence may be carried over from pre-reconciliation SHAs (`282a97ab` or `71aa736c`).

| Gate | Description | Required Evidence / Workflow | Status on Reconciled SHA |
| --- | --- | --- | --- |
| **G0 — Governance & Manifest** | `check-programme-readiness.mjs`, `verify-evidence-manifest.mjs`, `check-building-instructions.mjs --ci`, `check-workflow-expressions.mjs`, gate self-tests | Local + `.github/workflows/release-validation.yml` (`static-checks`) + `.github/workflows/admin-instructions.yml` | *Pending exact CI run on reconciled SHA* |
| **G1 — Static Build & Security (incl. D3 `ws` 8.23.1)** | `npm run lint`, `npm run typecheck`, `npm audit --omit=dev` (0 advisories), `npm run build` | `.github/workflows/release-validation.yml` (`static-checks`, `production-build`) | *Pending exact CI run on reconciled SHA* |
| **G2 — D1 Concurrency & Version-CAS (Native PG 18)** | `native-concurrency-proof.mjs` + `npm run test:db:trigger-cas` on real PostgreSQL 18 (no PGlite) | `.github/workflows/release-validation.yml` (`automation-gates-d1-d5`) | *Pending exact CI run on reconciled SHA* |
| **G3 — D5 Level-3 Rollback Gate (Native PG 18)** | `npm run test:db:rollback-gate` against disposable PostgreSQL 18 schemas (refusals, dry-run byte-for-byte digest, destructive execute, multi-migration ledger cleanup, `Business` survival) | `.github/workflows/release-validation.yml` (`automation-gates-d1-d5`) | *Pending exact CI run on reconciled SHA* |
| **G4 — Migration Ledger, Zero Drift & Rehearsal (PG 18)** | `prisma migrate deploy`, `migrate status`, `ADMIN-014` backup/restore, `migrate diff` (0 drift), `verify-migrations.mjs`, idempotency, negative failure-path control, `rehearse-candidate-migrations.mjs` | `.github/workflows/release-validation.yml` (`migrations-pg18`, `failure-path-controls`, `schema-reconciliation-proposal`) + `.github/workflows/candidate-rehearsal.yml` | *Pending exact CI run on reconciled SHA* |
| **G5 — Database-Backed Synthetic Staging Acceptance (PG 18)** | Real migrated & synthetically seeded PG 18 execution of all 11 Integration Programme integration suites + full Vitest non-E2E suite | `.github/workflows/release-validation.yml` (`automation-gates-d1-d5`, `migrations-pg18`) | *Pending exact CI run on reconciled SHA* |
| **G6 — Interactive Business E2E & Product Suites (PG 16 / Browser)** | `INTERACTIVE_BUSINESS_E2E_RUNBOOK_2026-10-02.md` 17-step E2E (`interactive-business-e2e.yml`), `website-studio-2-0.yml`, `pos-erp-verify.yml`, `password-reset-e2e.yml`, `telnyx-voice-verify.yml`, `full-local-suite.yml` | GitHub Actions PR workflows on reconciled SHA | *Pending exact CI run on reconciled SHA* |
| **G7 — D4 Website Studio Visual Inspection** | Owner D4 PASS recorded in PR #157 comment #50 (2026-12-08) for the Studio layout/inspector changes; re-verified unchanged in CSS/component diff after merge reconciliation | PR #157 comment #50 + `website-studio-2-0.yml` + `premium-screenshots.yml` | **Prior Owner PASS (2026-12-08); CI browser verification pending on reconciled SHA** |
| **G8 — Independent Human Review & Owner Release Sign-Off** | Per `docs/agents/OWNER_DIRECTIVE_2026-12-09_FULL_PROGRAMME_COMPLETION.md`, PR-author self-review does not substitute for independent review; ruleset `main-protection` (`Migration target guard`, unresolved review threads = 0) must be satisfied without bypass | GitHub PR #157 reviews + required checks | *Pending completion of G0–G7 and explicit owner verification* |

---

## 5. Production Cutover Boundaries (Must Remain Closed Until All Gates Pass)

1. **No production migration or deployment** before every mandatory gate (`G0`–`G8`) reports `PASS` on the exact reconciled SHA.
2. **Feature flags remain fail-closed at initial deploy:** `AUTOMATION_WORKER_ENABLED` (`false`/unset) and `AI_FRONTDESK_GRAPH` (`false`/unset) until post-migration smoke verification passes.
3. **Live external integrations remain unactivated:** No live Paystack/payment, WhatsApp, or Telnyx production credentials or webhooks are activated by this walkthrough.
4. **Emergency rollback remains enforced by executable gate:**
   - Level 1: Unset/disable `AI_FRONTDESK_GRAPH` and `AUTOMATION_WORKER_ENABLED` (zero data loss).
   - Level 2: Revert application deployment commit while keeping the purely additive tables intact (zero data loss).
   - Level 3 (destructive): Only via `node scripts/db/rollback-integration-programme.mjs --tenant <businessId> --schema <schema> --dry-run` followed by `--execute --evidence-dir <dir>`, which refuses to drop anything unless audit evidence is exported, validated, digested, preserved durably, and read back byte-for-byte.

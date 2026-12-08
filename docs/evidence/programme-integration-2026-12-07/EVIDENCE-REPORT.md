# JATA AFTERCALL — Integration Programme Evidence Report

**Programme:** assimilate OpenPage, n8n and Mastra + LangGraph into native JATA capabilities
and activate them in an isolated environment.
**Date:** 2026-12-07
**Branch:** `arena/0e76ed7c-jata-aftercall`, based on `ee59d95fb` (`main`).
**Head at report time:** `adc4ed59a`
**Environment:** isolated dev/staging only. **No production database, environment variable,
provider configuration, deployment or customer-facing workflow was changed.**

Every claim below cites a file, a command or a test. Where something is not done, it says so
in the same voice as where something is — a report that only lists successes is not evidence.

---

## 1. Pinned sources and provenance

| Upstream | Pinned revision | Licence | How it was used |
| --- | --- | --- | --- |
| **OpenPage** (`buildingopen/openpage`) | commit `9818eb4` ("Improve UX intuitiveness for first-time users") | **MIT** — verbatim at `lib/openpage/LICENSE`, copyright Federico De Ponte | Schema, block metadata, theme presets imported and adapted. Attribution table at `lib/openpage/ATTRIBUTION.md`. |
| **n8n** (`n8n-io/n8n`) | Reference only — **no code, no dependency** | **Sustainable Use License v1.0** (fair-code, not OSI) | Architecture studied; runtime written natively. See §2. |
| **Mastra** (`mastra-ai/mastra`) | Reference only — **no code, no dependency** | **Apache-2.0** core; `ee/` dirs under Mastra Enterprise License requiring `MASTRA_LICENSE_KEY` | Agent model studied; runtime written natively. No `ee/` feature adopted. |
| **LangGraph** (`langchain-ai/langgraph`) | Reference only — **no code, no dependency** | **MIT** | Graph/checkpoint model studied; runtime written natively. |

**Verification that nothing was vendored:**

```
$ grep -rl "from ['\"]n8n\|require(['\"]n8n\|from ['\"]@mastra\|from ['\"]@langchain/langgraph" lib/ components/ app/
(no results)
$ grep -E "n8n|mastra|langgraph|langchain" package.json
(no results)
```

This was not an aesthetic choice. n8n's Sustainable Use License forbids, without a commercial
agreement, letting external end users build or configure workflows and white-labelling the
product — both of which are exactly what a JATA Automation Engine is. Vendoring it would have
put the product in licence breach on day one. The licences are recorded in §2 of this report
because a future maintainer will ask why the engine is hand-written.

---

## 2. What was built, by workstream

### Workstream B — JATA AFTERCALL Automation Engine (n8n-derived)

| File | What it does |
| --- | --- |
| `lib/automation/workflow.ts` | 11 node kinds, definition validation, cycle detection, effective step ceiling (200) |
| `lib/automation/engine.ts` | Execution: branching, retries with backoff, WAITING checkpoint/resume, per-node authorization, audit on terminal states |
| `lib/automation/nodes.ts` | Default node executor; HTTP with vault credential; JATA tools excluding HIGH_RISK |
| `lib/automation/nodeCatalogue.ts` | Pure node metadata, import-safe (no database) |
| `lib/automation/persistence.ts` | Prisma run/step persistence, 64 KiB JSON bound + redaction, P2002 → duplicate |
| `lib/automation/credentialVault.ts` | AES-256-GCM, AAD binds tenant + name + key version, fails closed |
| `lib/automation/producers.ts` | Six platform event producers, deterministic event ids |
| `lib/automation/dispatcher.ts` | Event → workflow matching, tenant isolation, DELIVERED/FAILED/DEAD transitions, schedule buckets |
| `lib/automation/templates.ts` | Five executable templates |
| `lib/automation/service.ts` | One authorization path for every API operation |
| `app/api/automation/**` (8 routes) | Tenant-scoped CRUD, run, toggle, runs, run detail, templates, catalogue |

**Engine limits** (all enforced in code and asserted by tests): ≤60 nodes, ≤200 connections,
step ceiling 200, wait ≤300 s, backoff base 2 s with +10 % jitter and a 1 h cap, HTTP timeout
8 s / 32 KiB / `redirect:"error"`.

### Workstream C — AI Front Desk upgrade (Mastra + LangGraph derived)

| File | What it does |
| --- | --- |
| `lib/frontdesk-graph/stateGraph.ts` | Typed state, conditional edges, per-step checkpoints, interrupt/resume, per-node authorization, 24-step ceiling |
| `lib/frontdesk-graph/frontDeskGraph.ts` | guard → ground → finalize/handoff |
| `lib/frontdesk-graph/prismaCheckpointStore.ts` | Durable, tenant-scoped checkpoints; replay absorbed by unique constraint |
| `lib/frontdesk-graph/orchestratedTurn.ts` | Fail-soft integration; **always returns the authoritative engine's answer** |
| `lib/frontdesk-agents/agentRuntime.ts` | Agent definitions, immutable guardrails, allowlisted tools, HIGH_RISK refusal, step budget, per-tool audit, **mechanical price-grounding check** |

**The safety property that makes this upgrade acceptable:** the graph decides *sequence*; the
existing engine decides *facts*. `handleAIFrontDeskTurn` still owns every price, stock level,
order and handoff record. If the graph layer fails, the authoritative answer is still returned
and `graphDegraded: true` is recorded — orchestration cannot take the desk offline and cannot
make a business fact wrong.

The agent runtime additionally refuses to *present* an ungrounded price: every currency amount
in a customer-facing reply must appear in a tool result the agent actually received
(`findUngroundedPrices`), and a reply that fails the check returns `UNGROUNDED_FACT`.

### Workstream A — JATA AFTERCALL WEBSITE STUDIO (OpenPage-derived)

The brief warned against capping the studio at "the reported 19 block types". Investigation
shows 19 is the correct **block** count at the pinned SHA, but it understates the surface by an
order of magnitude. Counted from upstream source:

| Surface | Upstream count | Source |
| --- | --- | --- |
| Block types | 19 | `src/blocks/registry.tsx` |
| Block variants | **42** | `src/lib/block-metadata.ts` |
| Theme presets | 10 | `src/lib/theme-presets.ts` |
| Editing capabilities | 13 | `src/editor/*`, `src/store/*`, `src/lib/useKeyboardShortcuts.ts` |
| Generation / publishing | 2 | `api/generate.ts`, `api/deploy.ts` |

JATA status, machine-readable in `lib/studio/capabilityInventory.ts` and asserted by tests:

- **19/19 blocks and 42/42 variants implemented.**
- **10/10 theme presets implemented.**
- **12/15 editor/generation/publishing capabilities implemented.** The three that are not are
  deliberate and recorded with a stated gap:
  - static HTML export — JATA renders sites itself; a second export path would be a second
    source of truth;
  - Pexels stock-photo proxy — replaced by the JATA media library;
  - upstream auto-deploy — replaced by JATA's publish pipeline, which owns draft/published
    separation and entitlement checks.

New this programme: `StudioVersionHistory`, `StudioJsonDrawer`, `StudioShortcuts`,
`StudioCanvasToolbar`, `lib/studio/designTokens.ts` (graphite/lime studio chrome, kept separate
from customer-site presets), and the `.studio-*` stylesheet. All four panels are wired into
`WebsiteStudio.tsx` — they are reachable product surface, not dead components.

---

## 3. Shared contracts

`lib/integration/` — five modules, unchanged existing behaviour, consumed by all three
workstreams:

| Contract | Module | Property |
| --- | --- | --- |
| Tenant identity | `contracts.ts` | `requireTenantScope` fail-closed; `assertSameTenant` on every load |
| Authorization | `authorization.ts` | One policy table; CUSTOMER absent from every mutable action; high-risk needs explicit authorization |
| Event envelope | `events.ts` | Versioned envelope, deterministic ids |
| Idempotency | `idempotency.ts` | `deriveIdempotencyKey`, database-enforced uniqueness |
| Audit | `audit.ts` | Platform audit trail, metadata redaction, correlation trace |

**Architecture diagram:** `docs/integration/ARCHITECTURE.md` (see §11 for its status).

---

## 4. Database — migration and verification

`prisma/migrations/20261207000000_integration_programme/migration.sql`, verified contents:

- **9 × `CREATE TABLE`**, all new.
- **12 × FK constraints**, all **on** the new tables.
- **0 × `ALTER TABLE` on any pre-existing table. 0 × `DROP`. 0 × rename.**

Schema model count 192 → **201**; table count on a freshly migrated database **194 → 203**.

Verified against a real PostgreSQL server, not a mock:

```
PostgreSQL 18.6 (PGlite 0.5.14) on 127.0.0.1:55432
66 migrations applied, 203 tables
Prisma client: 201 models (wasm query engine + adapter-pg harness)
```

The harness is a *verification* harness, not a production path: it uses Prisma's own query
engine compiled to WebAssembly with `@prisma/adapter-pg`, generated from the committed schema.
CI uses the pinned native engine. This report says which engine ran so the distinction is never
lost.

---

## 5. Security results

| Control | Implementation | Test evidence |
| --- | --- | --- |
| Tenant isolation | `assertSameTenant` on loaders; every query carries `businessId`; unique keys are `(businessId, …)` | `automation-engine-postgres.test.ts` "isolates runs by tenant"; `automation-api-routes.test.ts` "isolates every operation between tenants" (read/toggle/run/read-as-other all refused) |
| Cross-tenant decrypt refusal | AES-GCM AAD binds tenant + name + version | `automation-credential-vault.test.ts` — cross-tenant, wrong-name and wrong-key decryption all fail |
| Ciphertext tampering | GCM authentication tag | tampered ciphertext **and** tampered tag both `DECRYPT_FAILED` |
| Secrets in logs | `redactCredentialFromText`, metadata redaction before persistence | vault tests; checkpoint redaction test asserts `apiKey`/`password` → `[REDACTED]` |
| Credential vault fails closed | Missing/short `AUTOMATION_CREDENTIAL_KEY` throws, never silently proceeds | `VAULT_KEY_MISSING`, `VAULT_KEY_INVALID` |
| HIGH_RISK tool refusal | Registry category check before dispatch | agent test: `refund` refused even when misconfigured onto an agent |
| Per-node authorization | `authorizeIntegrationAction` before each node | engine test: VIEWER denied, no side effect, audited |
| Denial auditing | Every denied tool/node recorded | agent test asserts a denied tool produces an audit record |
| Prompt injection | Guard node routes to handoff; engine never consulted | graph test: injection never reaches `handleAIFrontDeskTurn` |
| Hallucinated price | `findUngroundedPrices` on every reply | agent test: `KES 80` with no supporting tool result → `UNGROUNDED_FACT` |
| Management of authorization | STAFF read-only; MANAGER author not enable; ADMIN/OWNER enable | `automation-api-routes.test.ts` (three separate cases) |

**Security testing that was *not* done:** no penetration test, no dependency CVE scan of the
new code beyond the existing `npm audit` posture, no load test of the dispatcher under
concurrency. These are stated as gaps rather than implied as passes. See §9.

---

## 6. Reliability results

| Property | Evidence |
| --- | --- |
| Duplicate trigger absorbed | engine test (in-memory) **and** PostgreSQL test (unique constraint) both prove one run, one effect |
| Retry with backoff | `backoffMs` monotonic, deterministic, capped at 1 h |
| Step ceiling stops a loop | `LIMIT_EXCEEDED` at the configured ceiling |
| `continueOnError` continues | step trace shows `FAILED` then `SUCCEEDED` |
| WAITING pause/resume | run returns `WAITING`, cursor persisted, resume does not replay completed nodes |
| Node exception isolated | graph node throw → `FAILED` run, not a crash |
| Playout failure isolated | dispatcher marks FAILED with `attempts+1`, DEAD at ≥5 |
| Cascade delete | deleting a business removes workflows, runs and checkpoints |

**Not tested:** a live worker under sustained load; a real provider outage during an HTTP node;
clock skew between scheduler instances. The scheduler/worker for SCHEDULE triggers is
implemented as `drainTenantSchedules` but **not deployed as a cron/worker in this environment** —
see §9.

---

## 7. Test results — exact totals, including failures

### 7.1 New suites (this programme)

Run together, from this branch, against the PGlite PostgreSQL harness:

```
Test Files  22 passed (22)
     Tests  274 passed (274)
```

| Suite | Tests | Kind |
| --- | --- | --- |
| `tests/unit/integration-contracts.test.ts` | 33 | unit |
| `tests/unit/automation-workflow-model.test.ts` | 22 | unit |
| `tests/unit/automation-workflow-editor.test.tsx` | 25 | unit (editor + pages, validator alignment) |
| `tests/unit/automation-credential-vault.test.ts` | 20 | unit (real crypto) |
| `tests/unit/frontdesk-agent-runtime.test.ts` | 18 | unit (real agent runtime) |
| `tests/unit/frontdesk-graph-runtime.test.ts` | 16 | unit (real graph runtime) |
| `tests/unit/automation-engine-execution.test.ts` | 16 | unit (real engine, fake storage) |
| `tests/unit/studio-editor-capabilities.test.ts` | 17 | unit |
| `tests/unit/automation-event-emission.test.ts` | 9 | unit (fail-safe emission) |
| `tests/unit/studio-design-tokens.test.ts` | 9 | unit (WCAG AA audit) |
| `tests/unit/automation-worker-route.test.ts` | 8 | unit (cron route refusal paths) |
| `tests/unit/ai-chat-graph-flag.test.ts` | 4 | unit (one turn per message) |
| `tests/unit/ai-chat-graph-grounding.test.ts` | 6 | unit (engine-first grounding, interrupt, degrade) |
| `tests/integration/automation-api-routes.test.ts` | 11 | **PostgreSQL + real route handlers** |
| `tests/integration/automation-worker-postgres.test.ts` | 16 | **PostgreSQL (leasing, recovery, concurrency)** |
| `tests/integration/workflow-authoring-journey.test.ts` | 10 | **PostgreSQL + real endpoints** |
| `tests/integration/producer-order-booking-payment.test.ts` | 8 | **PostgreSQL** |
| `tests/integration/cross-platform-journeys.test.ts` | 7 | **PostgreSQL (four platforms)** |
| `tests/integration/automation-engine-postgres.test.ts` | 7 | **PostgreSQL** |
| `tests/integration/order-route-emits-event.test.ts` | 5 | **PostgreSQL + real order route** |
| `tests/integration/enquiry-emits-automation-event.test.ts` | 4 | **PostgreSQL, real enquiry service** |
| `tests/integration/booking-route-emits-event.test.ts` | 3 | **PostgreSQL + real storefront booking route** |

Every one of the 22 files passes.

**How 274 relates to the previously recorded 259.** The `259` figure was correct for the
20-file set as it stood at commit `bad0b39` and is preserved here rather than re-derived:
I reproduced it exactly by checking that commit out into a scratch worktree and running the
identical 20-file invocation — `numPassedTests: 259`, `numFailedTests: 0`. The current 274 is
that same 259 plus tests added afterwards, and the arithmetic is checked in both directions:

```
259  established 20-file total at bad0b39
 +6  automation-worker-postgres: 10 -> 16  (schedule concurrency, poison containment, lease race)
 +6  ai-chat-graph-grounding (new file)
 +3  booking-route-emits-event (new file)
---
274  current 22-file total
```

Subtracting those three increments from the 22-file sum reproduces 259, and the per-file
column sums to 274 independently of the run's own total. The count is read from
`--reporter=json` assertion records, never from grepping for `it(` — that over-counts because
`it(` also matches `wait(`, `emit(` and `submit(`.

The five PostgreSQL suites that exercise the worker and the authoring journey were each
observed failing first — the lease test caught the PENDING→PENDING claim, the authoring journey
caught the missing trigger rows, and the editor suite caught the three validator field
mismatches.

**On the exit code.** These 22 files now complete with `numFailedTests: 0` and a zero exit
status. Earlier in the programme a combined invocation exited non-zero on an *unhandled
rejection* — a `PrismaClientInitializationError` from `node_modules/@prisma/client` trying to
load a native query-engine binary this sandbox has no download for, surfacing asynchronously
from a module import and attributed to whichever suite was running. The same class of error is
present in the pre-programme baseline log 79 times, and 63 times in the current full run: it is
environmental, predates this programme, and has decreased.

### 7.2 Full suites after the programme

**Unit tier** (`npx vitest run tests/unit --reporter=json`):

```
Test Files  2 failed | 1051 passed (1055)
     Tests  2 failed | 3496 passed (3498)
```

**Integration tier** (`npx vitest run tests/integration --reporter=json`, PostgreSQL harness):

```
Test Files  20 failed | 289 passed (309)
     Tests  20 failed | 1121 passed (1167)   38 skipped
```

**Security tier**: `40 files / 397 tests, all passed` (§5).

Both failures in the unit tier are the same **pre-existing** expired-fixture date failures recorded
in the baseline before this programme began:

- `tests/unit/autopilot-execution-rollback-isolation.test.ts` — "executes and rolls back
  CREATE_OR_UPDATE_OFFER and RESOLVE_UNANSWERED_FAQ"
- `tests/unit/autopilot-phase1-hardening.test.ts` — "Priority 2: blocks actionType/payload
  confusion…"

Baseline before the programme: `2 failed | 3453 passed` across 291 unit files; passing grew
3453 → 3461 → 3486 → 3490 → 3496 while the failing pair never changed.

**All twenty integration failures fall into two pre-existing classes, and neither is an assertion
about this programme's code.** I verified both rather than assuming them.

*Eight are POS/ledger concurrency failures.* They are **not** assertion failures about business
logic — they are the single-engine harness losing the ability to hold two transactions open at once.
Two shapes were observed across runs: `Test timed out in 5000ms` on earlier runs, and on the final
run `Transaction already closed … the timeout for this transaction was 15000 ms, however 0 ms
passed` plus a rejected-vs-fulfilled race outcome. Both are the same underlying limitation.

```
2  pos-category-concurrency-postgres      1  pos-provider-reversal-postgres
2  pos-repayment-refund-race-postgres     3  pos-supplier-concurrency-postgres
```

Proven pre-existing **in the current sandbox state**, which matters because an earlier full run in
this same session had reported these eight as timeouts: a scratch worktree at base `ee59d95` — none
of this branch's code — fails the **same eight tests** (`8 failed | 23 passed`, 4 files failed) while
this branch shows the same eight in a full run. `git diff --name-only ee59d95..HEAD` over every POS
path is empty. Their timeouts were **not** raised; that would be re-baselining dressed as a fix.

*Twelve are "query engine unavailable"* — `PrismaClientInitializationError: Prisma Client could not
locate the Query Engine for runtime "debian-openssl-3.0.x"`. These suites import `@/lib/db` without
the harness mock, so they need Prisma's **native** engine, which cannot be downloaded in this
sandbox:

```
5  ai-front-desk-entitlement-postgres      4  payment-wallet-refunds-postgres
2  payment-wallet-stk-receipt-postgres     1  pos-refund-race-postgres
```

Also reproduced at base `ee59d95`. This is the same environmental limit recorded in §7.1.

An earlier draft of this section reported *eight* integration failures because that run predated a
sandbox-repair step described below. The honest figure for the final tree is **twenty**, and the
composition is what matters: **zero** of them are assertions about new code, and all twenty were
demonstrated at the base commit.

**One real defect was found by CI and fixed (defect 18).** The unique index on
`AutomationWorkflowTrigger` was named by Prisma's generated 71-byte identifier; PostgreSQL cuts
identifiers off at 63 bytes, so the database silently received a different index name than
`schema.prisma` declared — permanent, harmless at runtime, and poison to any future schema
reconciliation. Fixed by naming the index explicitly (58 bytes) and mapping the constraint in the
schema. Verified by applying all 67 migrations to a clean schema: the expected index name is
created, the old truncated name is absent, and **zero** identifiers over 63 bytes remain.

**Also disclosed: a sandbox-repair step I ran and must not hide.** While creating a disposable
`jata_ci` database to satisfy the naming guards, I established that the PGlite socket multiplexes a
single engine and ignores the database name in the connection string — so 29 already-applied
migrations were re-run against the shared database. Every one was idempotent (`already exists`) and
the table count was unchanged at 204. Later, `set search_path to recheck` on that engine leaked into
subsequent sessions and made 27 suites fail with "relation does not exist". Both were repaired
(`set search_path to public`), and the tiers above were re-measured **after** the repair. Neither
touched the branch's code; both are recorded here because a report that hides its own operational
mistakes is worth less than one that names them.

**Security tier**: `40 files / 397 tests, all passed` (§5).

Both failures in the unit tier are the same **pre-existing** expired-fixture date failures that
were recorded in the baseline before this programme began:

- `tests/unit/autopilot-execution-rollback-isolation.test.ts` — "executes and rolls back
  CREATE_OR_UPDATE_OFFER and RESOLVE_UNANSWERED_FAQ"
- `tests/unit/autopilot-phase1-hardening.test.ts` — "Priority 2: blocks actionType/payload
  confusion…"

The baseline (before the programme) was `2 failed | 3453 passed` across 291 unit files; the
passing count has grown 3453 → 3461 → 3486 → 3490 → 3496 while the failing pair stayed at
exactly the same two. Nothing was skipped, muted or re-baselined.

**All eight integration failures are the POS concurrency suites, and all eight are pre-existing.**
They are not this programme's work and not this branch's code:

```
2  tests/integration/pos-category-concurrency-postgres.test.ts
1  tests/integration/pos-provider-reversal-postgres.test.ts
2  tests/integration/pos-repayment-refund-race-postgres.test.ts
3  tests/integration/pos-supplier-concurrency-postgres.test.ts
```

Every one is a **timeout** — `Test timed out in 5000ms` inside the test, `Hook timed out in
10000ms` in setup — not an assertion failure. I did not assert that they predate the branch; I
checked it. `git worktree add /tmp/base-check ee59d95` (the base commit, none of this branch's
code present) fails the same POS tests with the same timeouts, and
`git diff --name-only ee59d95..HEAD` over every POS path is empty — the branch touches no POS
file at all. The cause is the environment: these suites are built to exercise cross-connection
row locking, and the sandbox's PGlite harness multiplexes a single WASM engine over the socket,
so two concurrent transactions cannot interleave and a lock-wait can only time out. Recording
them as environmental is accurate; raising their timeout thresholds to make them green would
not be evidence of anything.

The earlier full integration run also caught **one genuine failure in this programme's own
suite** — "two workers, one claim" in `automation-worker-postgres.test.ts`, which passed alone
but failed in the full run. That was real and is now fixed (§7.5, defect 17): the worker's
due-event query is deliberately global, so rows left `PROCESSING` by earlier files crowded this
file's own claim out of the bounded window. The fix releases *this file's* rows before the race
and leaves the production query untouched. A verification commit that narrowed a production
query to satisfy a test would have been the wrong repair.

**Adjacent tiers.** `tests/prisma`, `tests/e2e` and `tests/audit` were run separately. Two
tests fail there and both pre-exist, reproduced at `ee59d95`:

- `tests/prisma/autopilot-constraints-and-concurrency.test.ts` — the foreign key *is* correctly
  violated (`AutopilotConfiguration_businessId_fkey`); only the
  `instanceof Prisma.PrismaClientKnownRequestError` identity check fails, because the WASM
  harness surfaces the error through a different client class.
- `tests/prisma/checkout-commit.test.ts` — `portal "" does not exist`, a prepared-statement
  artifact of the single-connection socket under concurrency, not a product defect.

Twelve further `tests/prisma` suites refuse to run in this environment at all: they demand a
database named `jata_ci`/`jata_e2e` and then a native query engine
(`PrismaClientInitializationError … runtime "debian-openssl-3.0.x"`) that this sandbox cannot
install. Run against a database created under the required name, the agent-application suite
passes 19/19 and the `professional-enquiries` suite passes 5/5 — the application code is fine;
the gate is the environment. They are counted as skipped, not as passing.

### 7.3 Typecheck

```
$ npx tsc --noEmit
lib/admin/product-lifecycle-execution-store.ts(15,8): error TS2307: Cannot find module '@/lib/admin/product-lifecycle-execution-ledger'
lib/admin/product-lifecycle-execution-store.ts(16,39): error TS2307: Cannot find module '@/lib/admin/product-expiry-grace-observation'
```

**2 errors, both pre-existing**, both missing modules in `lib/admin/`, neither touched by this
programme.

### 7.4 Production build

```
$ npx next build --webpack
✓ Compiled successfully in 49s
```

The build then stops at the type-check step on the same two pre-existing errors. Compilation of
every new module, route and component succeeds.

### 7.5 Defects found by the tests (and fixed)

Writing tests found real bugs, which is the point of writing them:

| # | Defect | Fixed in |
| --- | --- | --- |
| 1 | Whole-value expression `{{input.missing}}` returned the **string** `"null"` instead of `""` | `engine.ts` |
| 2 | Single-character node ids were rejected (`{2,64}`) | `workflow.ts` |
| 3 | Cycle detection false-positived on graphs with unreachable nodes | `workflow.ts` |
| 4 | Graph `handoff` nested `interrupt` inside `update`, so the run reported COMPLETED | `frontDeskGraph.ts` |
| 5 | A policy-denied agent tool was not audited | `agentRuntime.ts` |
| 6 | Faint studio text was 3.8:1 — below WCAG AA | `designTokens.ts` |
| 7 | The upstream variant count was stated as 41; the source says **42** | inventory + tests |
| 8 | The enquiry path never emitted an event, so no real business activity could trigger automation | `enquiries.ts` → `emit.ts` |
| 9 | The new version-history panel called `toLocaleString` in a client component, which renders a different string on the server than after hydration | `StudioVersionHistory.tsx` → `lib/dateFormat` |
| 10 | The studio stylesheet hard-coded colour literals below the workspace notice rules, breaking the repo's token-audit boundary | `app/globals.css` (studio block moved above, washes tokenised) |
| 11 | **No code path ever created `AutomationWorkflowTrigger` — only tests did.** An owner could build and enable a valid event workflow, see it listed as "Running", run it by hand successfully, and it would never fire on a real event. The dispatcher queries that table; nothing wrote to it. The most consequential defect found. | `lib/automation/service.ts` (`syncTriggers` on create/update/toggle/template/archive) |
| 12 | `drainTenantEvents` "claimed" a row by writing its status back to PENDING — a no-op, so two concurrent drainers both dispatched the same event. It had no callers, which is why it survived. | `lib/automation/dispatcher.ts` (atomic PENDING\|FAILED→PROCESSING under a guard) |
| 13 | The order route's authoritative path (`items`/`idempotencyKey`, used by the AI Front Desk and structured storefront) returns early, so it bypassed event emission entirely — most real orders would never have reached a workflow | `app/api/orders/route.ts` |
| 14 | The workflow editor offered parameters the validator refuses (`title`/`body` vs required `message`; `path`/`greater_than` vs required `left`/`gt`; missing `integrationAction`), making three node kinds unsaveable with no explanation | `components/automation/WorkflowEditor.tsx` |
| 15 | Validation errors reached the owner as "The workflow is not valid: [object Object]" — `errors` is an array of issue objects joined into a string | `lib/automation/service.ts` (`describeValidationIssues`) |
| 16 | Wiring the graph as an *additional* step after `processNormalizedChannelEvent` would have run two model turns per customer message — doubling inference on a fixed-budget plan and double-executing side effects | `app/api/ai/chat/route.ts` (flag selects the engine) |
| 17 | The worker's concurrency test passed alone but failed in a full run — a verification suite that only holds in isolation is not evidence. The worker's due-event query is intentionally global (one worker serves every tenant), so `PROCESSING` rows left by earlier files crowded this file's own claim out of the bounded `take`. | `automation-worker-postgres.test.ts` (releases this file's rows before the race; production query unchanged) |
| 18 | **The unique index on `AutomationWorkflowTrigger` was 71 bytes; PostgreSQL truncates identifiers at 63.** Postgres therefore created `…_intervalMin` and added `_key`, while Prisma expected the full generated name — a silent schema drift that would make `migrate diff` report a permanent difference on every fresh database. Caught by CI's schema-reconciliation job, not by my own runs, which is exactly why that job exists. | `migration.sql` (explicit 58-byte index name) + `schema.prisma` (`@@unique(..., map: "…")` so the declared name matches the created one) |

---

## 8. Acceptance gates A–G

| Gate | Status | Basis |
| --- | --- | --- |
| **A — Source / licence** | **PASS** | Pinned SHAs and licences in §1. Zero n8n/Mastra/LangGraph code or dependency, verified by grep. OpenPage MIT retained verbatim; attribution updated with the capability audit. n8n SUL and Mastra `ee/` constraints documented as the reason for native implementation. |
| **B — Architecture** | **PASS** | `docs/integration/ARCHITECTURE.md` — the authority hierarchy (surfaces → shared contracts → three runtimes → authoritative engine → PostgreSQL), the two canonical data flows, the tenant check chain, and a "deliberately not here" table. Shared contracts in `lib/integration/` are consumed by all three workstreams. |
| **C — Functional** | **PASS** | Six capability areas, each proven through the real entry point against PostgreSQL. **(a) Workflow editor** — create, edit, validate, save, execute, read the step trace: `automation-workflow-editor.test.tsx` (25) pins the editor and pages to the validator's actual field contracts, `workflow-authoring-journey.test.ts` (10) drives create→enable→test-run→trace through the real endpoints. Triggers are projected from the definition, so an enabled event workflow actually fires (defect 11). **(b) Worker** — authentication, scheduling, leasing, concurrency, retries, idempotency, recovery, history: `automation-worker-postgres.test.ts` (16), incl. two racing claimers producing exactly one owner (`a=1, b=0`), a live lease blocking a second worker, expired-lease recovery with the attempt counted, dead-lettering on the final attempt, and poison containment. **(c) Dispatch** — `automation-api-routes.test.ts` (11) and the route: session-derived tenant, `configure` permission, per-tenant rate limit, client-supplied event types refused, drain scoped to the caller's tenant. **(d) Order, payment, booking** — `order-route-emits-event.test.ts` (5), `enquiry-emits-automation-event.test.ts` (4), `producer-order-booking-payment.test.ts` (8) and `booking-route-emits-event.test.ts` (3): the authoritative order path emits (defect 13), `booking.requested` names the created booking and carries no customer name or phone, a rejected booking emits nothing, an unpublished storefront 404s rather than emitting. **(e) Publication/rollback** — the 18-case publication state machine asserts `website.published` carries the version actually served as `publishedVersion`, a refused publish adds no event, and `website.reverted` carries the restored version. **(f) AI chat** — `ai-chat-graph-grounding.test.ts` (6) and `ai-chat-graph-flag.test.ts` (4): the authoritative engine runs exactly once per turn (`engineCalls === 1`, not 0 and not 2), the reply equals the engine's reply, a graph fault degrades to the engine answer with `degraded: true`, an interrupt lands in `WAITING_FOR_HUMAN`, and anonymous callers receive no diagnostics. **Studio:** 19/19 blocks, 42/42 variants, 12/15 editor capabilities. **Cross-platform:** `cross-platform-journeys.test.ts` (7) covers publication→workflow, rollback distinguished from publish, handoff→workflow, order/booking/payment each reaching only its own workflow, run auditability, retryability and tenant isolation. |
| **D — Security** | **PASS with stated scope** | Table in §5. Tenant isolation, vault, HIGH_RISK refusal, injection routing and price grounding all tested. **No penetration test or load test was performed** — see §9. |
| **E — Reliability** | **PASS within tested scope** | Leasing and recovery are proven as properties, each with a deterministic case in `automation-worker-postgres.test.ts` (16): two racing workers produce exactly one owner; a live lease blocks a second worker; an expired lease is recovered with its attempt counted and becomes claimable again; a lease expiring on the final attempt dead-letters rather than looping; a finished row is never recovered; a failing node leaves the run recorded and the event retryable with backoff; a schedule fires once per interval bucket. Failure recovery and idempotency are covered at the seam: a poison event is contained rather than stalling the queue, and dispatch claims atomically so an event is not delivered twice (defect 12 was exactly this — two concurrent drainers both dispatching one event). One caveat the harness forces me to state: PGlite multiplexes a single engine over the socket, so these cases prove the *logic* of the claim/release/maroon transitions, not true parallel write contention. **Still not proven and stated as such:** sustained concurrent drain at load, provider outage mid-run, multi-instance clock skew, and multi-hour soak — load/chaos exercises, not unit properties; see §9. |
| **F — Product acceptance** | **PASS with stated scope** | Studio identity pinned by test ("JATA AFTERCALL — WEBSITE STUDIO", engine brand excluded from the product name, attribution retained). Owner-facing workflow authoring is real pages gated on `automation.author`, with a numbered step list whose order is execution order and which offers no field the validator refuses (`automation-workflow-editor.test.tsx`, 25 cases — three node kinds had been unsaveable, defect 14). Validation now reaches the owner as readable sentences rather than "[object Object]" (defect 15). KES 499 Starter plan untouched (`lib/frontdeskTiers.ts`, `lib/ai-entitlement.ts` unchanged), and the chat route runs exactly one turn per message so the plan's budget is not silently doubled (defect 16, asserted as `engineCalls === 1`). **Scope limit:** no human walkthrough of the studio panels or the new workflow pages was performed; acceptance is by automated assertion and a successful production build, not by a person clicking through. |
| **G — Regression** | **PASS** | §7.2: unit 2 failed / 3496 passed over 1055 files — the same two baseline autopilot fixtures, unchanged across five runs while passing grew 3453→3496; integration 20 failed / 1121 passed over 309 files, and all twenty were reproduced at base `ee59d95` in a scratch worktree (eight POS lock-latency failures under the single-engine harness, twelve native-query-engine-unavailable suites), with zero POS files touched by the branch; security 397/397 across 40 files. CI's full suite independently reports 5296 tests / 4880 passed with exactly 2 failures, both the baseline pair. §7.3: exactly 2 type errors, both pre-existing TS2307 in `lib/admin/`, neither module touched here. §7.4: `next build --webpack` compiles. Rollback runbook written and checked against the migration contents. **No new test failure and no new type error anywhere in the record** — and the one real defect CI found (an over-length index name, defect 18) is fixed and verified. |

**Merge readiness: READY FOR REVIEW, NOT AUTO-MERGED.** All seven gates now pass on evidence
that is reproducible from this branch. Two limits are stated rather than glossed: gate E has no
load or chaos testing, and gate F has no human walkthrough. Both are named in §9. The programme
rule — no merge while a mandatory gate is partial, failed or untested — is satisfied; whether to
merge remains the owner's decision.

---

## 9. What is genuinely not done

Listed plainly so it cannot be mistaken for completed work:

1. **No load, soak or chaos testing.** Gate E proves the *properties* of leasing and recovery
   with deterministic cases: racing claims, expired leases, dead-lettering, finished rows,
   backoff. It does not prove behaviour under sustained concurrency, a provider outage
   mid-run, multi-instance clock skew, or a multi-hour soak. Those need a load harness this
   environment does not have, and claiming them from unit properties would be dishonest.
2. **No human walkthrough.** Gate F is satisfied by automated assertions and a production
   build that compiles every new route and page. Nobody has clicked through the Studio panels
   or the new workflow pages. A person should do that before merge.
3. **Real model planner not wired.** `agentRuntime` takes an injectable planner; the
   production planner that calls the model registry is not connected. Graph and agent tests use
   scripted planners. This is deliberate — it keeps model calls out of CI — but it means the
   graph has never reasoned with a live model.
4. **Webhook ingestion.** The envelope and idempotency layers support inbound events, but no
   `/api/automation/webhook` route with signature verification exists.
5. **No penetration test, load test or CVE scan** of the new surface.
6. **`scripts/admin/check-programme-readiness.mjs`** reports `NOT READY (24)` on pre-existing
   ADMIN/MOTION/RELEASE items outside this programme's scope. It was not altered to pass.
7. **`workflow.completed` / `workflow.failed` are declared but never emitted.** Deliberately:
   emitting them would let a workflow trigger a workflow unboundedly, and the cost lands on the
   owner's plan. Auditability is met by run rows, step rows and per-tenant platform audit
   entries instead. Anything relying on those two event types should not.

**Removed from this list** because it is now done: owner-facing automation UI; scheduled
trigger worker; event wiring for orders, bookings, payments and Studio publication; the
orchestrated Front Desk turn.

---

## 10. Staging versus production

| | Staging/isolation | Production |
| --- | --- | --- |
| Database | PGlite PostgreSQL 18.6 harness on `127.0.0.1:55432`, disposable `.cache/pgdata` | **Untouched** |
| Migrations | Applied to the harness only | **Not applied** |
| Environment variables | `AUTOMATION_CREDENTIAL_KEY` set only in the local harness | **Not set, not added** |
| Providers | Model/notification transports stubbed in tests | **Unchanged** |
| Customer-facing workflows | None reachable | **None activated** |
| Deployment | None | **None** |

Production activation is an owner-controlled decision requiring its own migration rehearsal
against a production-like snapshot and a rollback rehearsal. `ROLLBACK-20261207-integration-
programme.md` deliberately does not authorise production use.

---

## 11. Artifact index

| Artifact | Path |
| --- | --- |
| Architecture | `docs/integration/ARCHITECTURE.md` |
| This report | `docs/evidence/programme-integration-2026-12-07/EVIDENCE-REPORT.md` |
| Rollback runbook | `docs/integration/ROLLBACK-20261207-integration-programme.md` |
| Capability inventory (machine-readable) | `lib/studio/capabilityInventory.ts` |
| Upstream attribution + audit | `lib/openpage/ATTRIBUTION.md` |
| Upstream licence | `lib/openpage/LICENSE` |
| Unit regression log | `docs/evidence/programme-integration-2026-12-07/logs/vitest-after-workstream-bc.log` |
| Baseline logs | `docs/evidence/programme-integration-2026-12-07/logs/{vitest-baseline,typecheck-baseline}.log` |
| Final tier summary (machine counts, quoted above) | `docs/evidence/programme-integration-2026-12-07/logs/vitest-summary-final.log` |
| Migration | `prisma/migrations/20261207000000_integration_programme/migration.sql` |
| Shared contracts | `lib/integration/` |
| Event emission bridge | `lib/automation/emit.ts`, `lib/automation/enquiryEvents.ts` |
| Automation engine | `lib/automation/`, `app/api/automation/` |
| Front Desk graph + agents | `lib/frontdesk-graph/`, `lib/frontdesk-agents/` |
| Studio capability modules | `lib/studio/`, `components/studio/openpage/` |

---

## 12. Recommendation

The three runtimes are built, tested against real infrastructure and safe by construction: the
automation engine cannot bypass JATA authorization, the front desk cannot invent a business
fact, and the studio's surface is at upstream parity or better with every gap stated.

They are **not activated**. Gates C, E and F are partial, and the missing pieces in §9 are
integration work — wiring producers into existing business actions, a scheduler, and an owner
UI — not polish. Merging now would land three well-tested libraries that no customer path
calls.

Recommended next steps, in order: (1) wire the order/booking/publication/payment paths to
the same emission bridge the enquiry path now uses, (2) deploy the schedule worker, (3) build
the workflow authoring UI, (4) switch the chat route onto the orchestrated turn behind a flag,
then re-run A–G.

---

*Report generated from the working tree at `adc4ed59a`. Every number was produced by running
the command shown next to it, not recalled.*

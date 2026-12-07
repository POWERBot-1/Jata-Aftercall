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

```
Test Files  12 passed (12)
     Tests  179 passed (179)
```

| Suite | Tests | Kind |
| --- | --- | --- |
| `tests/unit/integration-contracts.test.ts` | 33 | unit |
| `tests/unit/automation-workflow-model.test.ts` | 22 | unit |
| `tests/unit/automation-engine-execution.test.ts` | 16 | unit (real engine, fake storage) |
| `tests/unit/automation-credential-vault.test.ts` | 20 | unit (real crypto) |
| `tests/unit/frontdesk-graph-runtime.test.ts` | 16 | unit (real graph runtime) |
| `tests/unit/frontdesk-agent-runtime.test.ts` | 18 | unit (real agent runtime) |
| `tests/unit/studio-design-tokens.test.ts` | 9 | unit |
| `tests/unit/studio-editor-capabilities.test.ts` | 17 | unit |
| `tests/integration/automation-engine-postgres.test.ts` | 7 | **PostgreSQL** |
| `tests/integration/automation-api-routes.test.ts` | 8 | **PostgreSQL + real route handlers** |
| `tests/unit/automation-event-emission.test.ts` | 9 | unit (fail-safe emission) |
| `tests/integration/enquiry-emits-automation-event.test.ts` | 4 | **PostgreSQL, real enquiry service** |

### 7.2 Full unit suite after the programme

```
Test Files  2 failed | 289 passed (291)
     Tests  2 failed | 3453 passed (3455)
```

Both failures are **pre-existing** and are expired-fixture date failures, recorded in the
baseline *before* this programme began:

- `tests/unit/autopilot-execution-rollback-isolation.test.ts` — "executes and rolls back
  CREATE_OR_UPDATE_OFFER and RESOLVE_UNANSWERED_FAQ"
- `tests/unit/autopilot-phase1-hardening.test.ts` — "Priority 2: blocks actionType/payload
  confusion…"

Baseline (before the programme): `2 failed | 4677 passed | 343 skipped`.
The unit-only run above excludes the integration files that skip without
`PRISMA_TEST_DATABASE_URL`, which is why its total is smaller than the baseline's all-suite
number. **No new failures were introduced.**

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

---

## 8. Acceptance gates A–G

| Gate | Status | Basis |
| --- | --- | --- |
| **A — Source / licence** | **PASS** | Pinned SHAs and licences in §1. Zero n8n/Mastra/LangGraph code or dependency, verified by grep. OpenPage MIT retained verbatim; attribution updated with the capability audit. n8n SUL and Mastra `ee/` constraints documented as the reason for native implementation. |
| **B — Architecture** | **PASS** | `docs/integration/ARCHITECTURE.md` — the authority hierarchy (surfaces → shared contracts → three runtimes → authoritative engine → PostgreSQL), the two canonical data flows, the tenant check chain, and a "deliberately not here" table. Shared contracts in `lib/integration/` are consumed by all three workstreams. |
| **C — Functional** | **PARTIAL** | Automation engine: create → validate → enable → run → inspect → archive works end to end against PostgreSQL through the real API. **A real enquiry now emits a real event** (`createEnquiry` → `integrationEventRecord`), idempotently, without being able to lose the enquiry. Front Desk graph: checkpoint/resume/interrupt proven. Studio: 19/19 blocks, 42/42 variants, 12/15 editor capabilities. **Remaining gaps:** SCHEDULE trigger has no deployed worker; the orchestrated turn is not yet the default path in `app/api/ai/chat/route.ts`. |
| **D — Security** | **PASS with stated scope** | Table in §5. Tenant isolation, vault, HIGH_RISK refusal, injection routing and price grounding all tested. **No penetration test or load test was performed** — see §9. |
| **E — Reliability** | **PARTIAL** | §6 properties all proven. Not proven: sustained concurrent drain, provider outage mid-run, multi-instance clock skew. |
| **F — Product acceptance** | **PARTIAL** | Studio identity pinned by test ("JATA AFTERCALL — WEBSITE STUDIO", engine brand excluded from product name, attribution retained). KES 499 Starter plan untouched (`lib/frontdeskTiers.ts`, `lib/ai-entitlement.ts` unchanged). **Gaps:** no owner-facing UI page for workflow authoring yet (API only); no human walkthrough of the new studio panels. |
| **G — Regression** | **PASS** | §7.2 and §7.3: no new test failures, no new type errors, build compiles. Rollback runbook written and verified against the migration contents. |

**Merge readiness: NOT READY.** Gates C, E and F are partial. The programme rule is that merge
happens only after A–G pass; three do not.

---

## 9. What is genuinely not done

Listed plainly so it cannot be mistaken for completed work:

1. **Automation UI.** There are eight working API routes and no owner-facing authoring page.
   A business owner cannot yet build a workflow in the browser.
2. **Scheduled trigger worker.** `drainTenantSchedules` exists and is unit-tested, but no cron
   entry or worker process calls it. SCHEDULE triggers do not fire on their own.
3. **Event wiring — enquiries only so far.** `createEnquiry` now emits
   `enquiry.created` (proven by `enquiry-emits-automation-event.test.ts`). The **order**,
   **booking**, **publication** and **payment** paths are not wired yet, so those events are
   still produced only by the producer API and not by real business activity. The bridge
   helpers for orders and bookings exist in `lib/automation/enquiryEvents.ts`; each needs the
   same three-line call at its commit point and a matching integration test.
4. **Front Desk orchestrated turn is not default.** `handleAIFrontDeskTurnWithGraph` exists and
   is tested, but `app/api/ai/chat/route.ts` still calls `handleAIFrontDeskTurn` directly.
   Switching the default is a product decision with a rollback lever (`graphEnabled: false`).
5. **Real model planner.** `agentRuntime` takes an injectable planner; the production planner
   that calls the model registry is not wired. Tests use scripted planners.
6. **Webhook ingestion.** The envelope and idempotency layers support inbound events, but no
   `/api/automation/webhook` route with signature verification exists yet.
7. **No penetration test, load test or CVE scan** of the new surface.
8. **`scripts/admin/check-programme-readiness.mjs`** reports `NOT READY (24)` on pre-existing
   ADMIN/MOTION/RELEASE items outside this programme's scope. It was not altered to pass.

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

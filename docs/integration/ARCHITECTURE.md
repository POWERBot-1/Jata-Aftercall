# JATA AFTERCALL — Integration Architecture

**Scope:** how the three assimilated capabilities (Website Studio, Automation Engine, AI Front
Desk) sit inside JATA AFTERCALL, what each one is allowed to decide, and where the shared
contracts sit between them.
**Date:** 2026-12-07 · **Branch:** `arena/0e76ed7c-jata-aftercall` @ `ee59d95` base

---

## 1. The one rule everything else follows

> **JATA's business engine owns facts. Everything added in this programme owns *sequencing*,
> *presentation* and *transport* — never a fact.**

A price, a stock level, a delivery fee, an order state, a payment state, a booking or a
tenant's ownership of a record is decided by code that already existed before this programme.
The new layers may *ask* for those facts, *order* requests for them, *retry* a request, *pause*
for a human, and *render* the answer. They may not compute one, and they may not present one
they did not receive.

Every design decision below is a consequence of that sentence. Where a reviewer is unsure why
something is shaped the way it is, this is the answer.

---

## 2. Layers

```
┌──────────────────────────────────────────────────────────────────────────────┐
│  SURFACES                                                                    │
│                                                                              │
│  Website Studio          Automation (API)        AI Front Desk (chat, voice) │
│  components/studio/      app/api/automation/     app/api/ai/chat/            │
└───────────┬──────────────────────┬──────────────────────────┬────────────────┘
            │                      │                          │
            ▼                      ▼                          ▼
┌──────────────────────────────────────────────────────────────────────────────┐
│  SHARED CONTRACTS — lib/integration/                                         │
│                                                                              │
│  contracts.ts      tenant identity, TenantScope, integration errors           │
│  authorization.ts  one policy table: role × action × entitlement × high-risk  │
│  events.ts         versioned event envelope, correlation ids                  │
│  idempotency.ts    deriveIdempotencyKey — deterministic, DB-enforced          │
│  audit.ts          platform audit trail, redaction, correlation trace         │
└───────────┬──────────────────────┬──────────────────────────┬────────────────┘
            │                      │                          │
            ▼                      ▼                          ▼
┌───────────────────────┐ ┌───────────────────────┐ ┌──────────────────────────┐
│ STUDIO ENGINE         │ │ AUTOMATION ENGINE     │ │ FRONT DESK RUNTIMES      │
│ (OpenPage-derived)    │ │ (n8n-derived)         │ │ (Mastra + LangGraph)     │
│                       │ │                       │ │                          │
│ lib/openpage/         │ │ lib/automation/       │ │ lib/frontdesk-agents/    │
│ lib/studio/           │ │  workflow  engine     │ │  agentRuntime            │
│ lib/experience/       │ │  nodes     persistence│ │ lib/frontdesk-graph/     │
│                       │ │  producers dispatcher │ │  stateGraph              │
│ decides: layout,      │ │  templates vault      │ │  frontDeskGraph          │
│ theme, section order  │ │  service              │ │  orchestratedTurn        │
│                       │ │                       │ │ decides: turn order,     │
│                       │ │ decides: when a       │ │  handoff, resumption     │
│                       │ │ workflow runs, retry, │ │                          │
│                       │ │ branch, wait          │ │                          │
└───────────┬───────────┘ └───────────┬───────────┘ └────────────┬─────────────┘
            │                         │                          │
            └─────────────┬───────────┴──────────────┬───────────┘
                          ▼                          ▼
┌──────────────────────────────────────────────────────────────────────────────┐
│  AUTHORITATIVE JATA BUSINESS ENGINE  —  UNCHANGED AND AUTHORITATIVE          │
│                                                                              │
│  lib/experience/         business site documents, publish, validate          │
│  lib/ai-front-desk.ts    handleAIFrontDeskTurn — prices, stock, orders       │
│  lib/ai-tools.ts         executeBusinessTool — the only way AI reads/writes  │
│  lib/tenant.ts           guardTenantMutation — fail-closed tenancy          │
│  lib/ai-entitlement.ts   plan + subscription + verified payment              │
│  orders · payments · bookings · products · stock · delivery                  │
└──────────────────────────────────────────────────────────────────────────────┘
                          │
                          ▼
┌──────────────────────────────────────────────────────────────────────────────┐
│  PostgreSQL (Prisma)                                                         │
│  201 models. Nine new tables, all additive, all cascade from Business.       │
└──────────────────────────────────────────────────────────────────────────────┘
```

---

## 3. The three runtimes, and what each replaced

### 3.1 Studio — OpenPage (MIT)

Upstream is a Vite SPA with its own editor, stores and theme runtime. Only the
runtime-independent, JSON-first layer was imported: schema, block metadata, theme presets,
layout plans. The renderer remains JATA's own storefront, which is why the studio can show a
true preview: it draws the same components a customer sees.

The studio chrome is JATA's identity (graphite + lime, `lib/studio/designTokens.ts`), held
separately from the ten customer-site presets. An owner cannot re-skin the editor, and a dark
customer theme cannot make the editor's controls unreadable.

### 3.2 Automation — n8n (Sustainable Use License)

n8n's architecture is the reference: a typed node graph, a trigger-first document, an engine
that walks the graph, per-node credentials and an execution history. Its licence forbids
exactly JATA's use case (letting end users build and run workflows in a white-labelled
product), so the runtime is native and shares nothing but the shape of the idea.

The engine is storage- and network-agnostic by construction: `WorkflowRunPersistence` and
`NodeExecutor` are interfaces, which is why the same engine runs against an in-memory store in
unit tests and against PostgreSQL in integration tests without a flag or a mock of itself.

### 3.3 Front Desk — Mastra (Apache-2.0) + LangGraph (MIT)

Two ideas, deliberately kept apart:

- **LangGraph's** contribution is the *graph*: typed state, conditional edges, a checkpoint
  after every step, and resumability. `stateGraph.ts` implements that in ~350 lines with no
  external dependency.
- **Mastra's** contribution is the *agent*: named configuration, allowlisted tools, a step
  budget, structured output and tracing. `agentRuntime.ts` implements that, plus one addition
  upstream does not have — the grounding check.

They are separate because they answer different questions. The graph answers *"what should
happen next for this conversation?"*. The agent answers *"what does this turn need to look
up?"*. Neither answers *"what does the ugali cost?"* — that is the engine's job, and
`handleAIFrontDeskTurn` is still the only code that answers it.

---

## 4. Data flow: an enquiry becomes a notification

This is the canonical path and the one most likely to be extended first.

```
1. Customer submits an enquiry            (existing business code)
        │
        ├─► the enquiry row is committed   ← AUTHORITATIVE FACT, unchanged code path
        │
        └─► producePlatformEvent({ type: "enquiry.created", subjectId })
                │  deterministic eventId = deriveIdempotencyKey([...])
                │  P2002 → { duplicate: true }  ← the database decides duplicatedness
                ▼
2. IntegrationEventRecord (PENDING)
                │
                ▼
3. drainTenantEvents(businessId)          ← tenant-scoped, never cross-tenant
        │  matches workflows where:
        │    businessId = tenant
        │    isEnabled AND status = ACTIVE
        │    eventTypeMatches(trigger.eventType, "enquiry.created")
        │  claim: status PENDING → PROCESSING via updateMany (atomic)
        ▼
4. executeWorkflow(scope, definition, payload)
        │  run idempotency: workflowId + trigger + eventId + attempt
        │  per node: authorizeIntegrationAction → then and only then dispatch
        │  step rows persisted with redacted JSON
        ▼
5. Terminal state
        ├─ SUCCEEDED → event DELIVERED
        ├─ FAILED    → attempts+1, availableAt = now + backoff (cap 1 h)
        └─ attempts ≥ 5 → DEAD (visible, not retried, not deleted)
```

Two properties are worth calling out:

- **The business fact is committed before the event is produced.** If the producer fails, the
  enquiry still exists. A notification engine must never be able to lose a customer's enquiry,
  so the event is a *consequence* of the fact and never a precondition for it.
- **Duplicatedness is decided by the database**, not by an in-memory set. A unique constraint on
  `(eventId, direction)` means two workers racing the same event produce one row, and the loser
  gets `P2002` and reports `duplicate: true`.

---

## 5. Data flow: a customer message reaches the front desk

```
Customer message
      │
      ▼
handleAIFrontDeskTurnWithGraph          lib/frontdesk-graph/orchestratedTurn.ts
      │
      ├──► 1. handleAIFrontDeskTurn      ← AUTHORITATIVE ANSWER, runs first, always
      │        prices · stock · orders · handoff records
      │
      └──► 2. runGraph(guard → ground → finalize | handoff)
               │
               ├─ guard:   prompt injection? → handoff, engine never consulted
               ├─ ground:  calls the same engine, copies its verdict into graph state
               ├─ handoff: top-level interrupt → checkpoint INTERRUPTED, thread resumable
               └─ finalize: emits the engine's reply
                       │
                       ▼
               graphToTurnResult()  ← ENGINE'S FACTS WIN, graph supplies orchestration only
                       │
                       ▼
      If the graph throws: the engine's answer is still returned, graphDegraded: true.
```

The ordering — engine first, graph second — is what makes the upgrade safe to ship. A defect in
the graph degrades orchestration. It cannot degrade an answer.

---

## 6. Tenant identity, and why it is a type

`TenantScope` is a frozen object built only by `requireTenantScope`, which throws on a missing
or mismatched tenant. Code that needs a tenant takes a `TenantScope`, not a `string`, so
"forgot the tenant check" is a compile error rather than a code review note.

Three independent checks apply to every operation:

1. **Session → business** — `assertBusinessRole` in `lib/tenant.ts` asks whether this user may
   act on this business at all.
2. **Role → action** — `authorizeIntegrationAction` asks whether that role may perform this
   action, optionally gated on an entitlement or an explicit high-risk authorization.
3. **Record → scope** — `assertSameTenant` on every row loaded, and `businessId` in every
   query's `where`.

The API tests exercise all three: a member of business B is refused at check 1, a STAFF member
is refused at check 2, and a workflow id belonging to A read under B's tenant returns 404 at
check 3.

---

## 7. What is deliberately not here

| Not built | Why | Consequence |
| --- | --- | --- |
| A second site renderer | JATA's storefront is the renderer | No HTML export; publish is the route |
| A per-workflow credential decrypt cache | A cached secret is a secret in two places | One decrypt per node, audited |
| Arbitrary code nodes | An arbitrary node is a remote code execution | Eleven fixed node kinds |
| Model-driven tool discovery | A model that can choose any tool can choose `refund` | Allowlist per agent, HIGH_RISK refused |
| A generic webhook receiver | Signature verification is table stakes | Not built yet — see §8 |
| Agent-authored business facts | That is the whole risk | Grounding check rejects ungrounded prices |

---

## 8. Where the next integration goes

These are the seams the architecture was shaped to accept, in dependency order:

1. **Producers on existing business actions.** `producePlatformEvent` is ready; the enquiry,
   order, booking and publication code paths do not call it yet. This is the highest-value
   next change and touches four existing files minimally.
2. **A schedule worker.** `drainTenantSchedules` is implemented and tested; a cron entry or
   worker that calls it per tenant is a deployment concern, not a design one.
3. **A webhook route.** `IntegrationEventRecord` already models inbound direction, attempts and
   delivery state; what is missing is the route and its signature verification.
4. **The production planner.** `agentRuntime` takes an injectable `AgentPlanner` precisely so
   the model call can be added without touching the runtime's guarantees.
5. **The orchestrated turn as default.** One line in `app/api/ai/chat/route.ts`, with
   `graphEnabled: false` as the rollback lever.

---

## 9. Reading order for a new maintainer

1. `lib/integration/contracts.ts` — the vocabulary (scope, error, envelope).
2. `lib/integration/authorization.ts` — the one policy table.
3. `lib/automation/engine.ts` — the execution model, and its interfaces at the top.
4. `tests/unit/automation-engine-execution.test.ts` — the same model as executable examples.
5. `lib/frontdesk-graph/orchestratedTurn.ts` — where the graph and the engine meet, and the
   ordering that keeps them safe.
6. `lib/frontdesk-agents/agentRuntime.ts`, function `findUngroundedPrices` — the single
   mechanism that stops the product inventing a price.

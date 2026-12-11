# Rollback — Integration Programme 2026-12-07

**Scope:** the JATA AFTERCALL integration programme: the n8n-derived Automation Engine
(workstream B), the Mastra/LangGraph-derived AI Front Desk upgrade (workstream C), the shared
integration contracts, and the OpenPage Website Studio capability work (workstream A).
**Branch:** `arena/0e76ed7c-jata-aftercall`, branched from `ee59d95` on `main`.
**Environment:** isolated dev/staging only. **No production database, environment variable,
provider configuration or customer-facing workflow has been changed by this programme.**

This document is written so that a rollback is a decision a second person can execute safely,
without re-deriving what the change did. It states what changed, what the blast radius is, how
to verify state before and after, and what rollback cannot undo.

---

## 1. Summary of what changed

### 1.1 Code (revertible by git)

| Area | Paths | Nature |
| --- | --- | --- |
| Shared contracts | `lib/integration/{contracts,authorization,events,idempotency,audit}.ts` | New modules, no existing imports changed |
| Automation Engine | `lib/automation/{workflow,engine,nodes,nodeCatalogue,persistence,producers,dispatcher,templates,credentialVault,service}.ts` | New modules |
| Automation API | `app/api/automation/**/route.ts` | New route handlers, new URL space |
| AI Front Desk graph | `lib/frontdesk-graph/{stateGraph,frontDeskGraph,prismaCheckpointStore,orchestratedTurn}.ts` | New modules |
| AI Front Desk agents | `lib/frontdesk-agents/agentRuntime.ts` | New module |
| AI tool metadata | `lib/ai/toolRegistry.ts` | Registry **moved** out of `lib/ai-tools.ts`; `lib/ai-tools.ts` re-exports it |
| Local verification | `scripts/dev/local-postgres-{harness,bootstrap}.mjs` | Dev-only tooling, not deployed |

The one change to an existing module that is not purely additive is the split of
`AI_TOOL_REGISTRY` out of `lib/ai-tools.ts` into `lib/ai/toolRegistry.ts`. `lib/ai-tools.ts`
still re-exports it, so every existing import path keeps working; a revert must restore the
original definition in `lib/ai-tools.ts` **and** delete `lib/ai/toolRegistry.ts`, or leave the
re-export in place (either is safe, but not a half-split).

`lib/ai-front-desk.ts` gained one **optional** field on `AIOperationalDiagnostics`
(`graph?`). It is optional, so removing it requires no call-site changes.

#> **Identifier-length note (fixed during review).** The unique index on `AutomationWorkflowTrigger` was originally named by Prisma's generated 71-byte name. PostgreSQL truncates identifiers at 63 bytes, so the database received a *different* name than the schema expected — invisible at runtime, but it makes schema reconciliation report drift forever. The migration now states the index name explicitly (`AutomationWorkflowTrigger_workflow_kind_event_interval_key`, 58 bytes) and `schema.prisma` maps the unique constraint to the same name. No other identifier in either migration exceeds 63 bytes.

## 1.2 Database (two additive migrations)

`prisma/migrations/20261207000000_integration_programme/migration.sql` — verified contents:

- **9 × `CREATE TABLE`** (all new): `AutomationWorkflow`, `AutomationWorkflowTrigger`,
  `AutomationWorkflowRun`, `AutomationWorkflowStep`, `AutomationCredential`, `FrontDeskAgent`,
  `FrontDeskGraphCheckpoint`, `IntegrationAuditEvent`, `IntegrationEventRecord`.
- **12 × `ALTER TABLE … ADD CONSTRAINT`**, all foreign keys **on the new tables**.
- **0 × `ALTER TABLE` on any pre-existing table. 0 × `DROP`. 0 × column rename.**
- Schema model count goes 192 → 201; table count 194 → 203 on a freshly migrated database.

Because every new table references `Business` with `onDelete: Cascade` and nothing pre-existing
references a new table, **dropping the nine tables restores the previous schema exactly**.

`prisma/migrations/20261207120000_event_lease/migration.sql` — verified contents:

- **3 × `ALTER TABLE "IntegrationEventRecord" ADD COLUMN`**, each **nullable and without a
  default**: `leaseOwner TEXT`, `leaseExpiresAt TIMESTAMP(3)`, `receivedAt TIMESTAMP(3)`.
- **1 × `CREATE INDEX`** on `(status, leaseExpiresAt)`.
- **0 × `DROP`. 0 × `NOT NULL` added to a populated column. 0 × backfill required.**

This second migration exists so a worker can hold an event without two workers processing it.
Rolling it back is safe in either order:

| Rollback depth | Statement | Effect |
| --- | --- | --- |
| Undo the lease | `DROP INDEX "IntegrationEventRecord_status_leaseExpiresAt_idx"; ALTER TABLE "IntegrationEventRecord" DROP COLUMN "leaseOwner", DROP COLUMN "leaseExpiresAt", DROP COLUMN "receivedAt";` | Events keep flowing through the producer and dispatcher; the worker cannot run. No data loss, because the columns hold operational metadata only. |
| Undo the programme | Drop the nine tables above, **then** this index/columns (they live on a table being dropped). | Back to the pre-programme schema. |

A row left `PROCESSING` by a worker when the lease columns are dropped **is** a data-loss risk:
nothing can recover or retry it. Before rolling back the lease migration, reset any such rows:

```sql
-- Inspect first; expect zero rows in a healthy system.
SELECT id, "businessId", "eventType", attempts, "leaseOwner", "leaseExpiresAt"
FROM "IntegrationEventRecord" WHERE status = 'PROCESSING';

-- Then either return them to the queue or dead-letter them deliberately.
UPDATE "IntegrationEventRecord" SET status = 'FAILED', "lastError" = 'lease_rollback'
WHERE status = 'PROCESSING';
```

**Order matters in one direction only:** drop the lease columns *after* the worker route is
disabled, never before. A running worker against a table without its lease columns fails
closed, but it will log errors while doing so.

### 1.3 Configuration

| Variable | Plane | Required by | Rollback action |
| --- | --- | --- | --- |
| `AUTOMATION_CREDENTIAL_KEY` | staging/dev only | `lib/automation/credentialVault.ts` | Unset it. The vault fails closed; no workflow can use a stored credential. |
| `AUTOMATION_EVENTS_DISABLED` | staging/dev only | `lib/automation/emit.ts` | Set to `true` to switch **all** event emission off without a deploy. The Level 1 lever for a misbehaving event flow. |
| `AUTOMATION_WORKER_ENABLED` | staging/dev only | `app/api/cron/automation-worker/route.ts` | Absent = the worker route answers 503 and does nothing. This is the default. Set to `true` only in an environment where the worker should run. |
| `AUTOMATION_WORKER_SECRET` | staging/dev only | same route | The shared bearer secret, 32–512 bytes. Unset or rotate it to invalidate any scheduled caller immediately. |
| `AUTOMATION_WORKER_ID` | staging/dev only | same route | Optional stable worker name, recorded on claimed rows. Unset it and each pass generates its own. |
| `AUTOMATION_WORKER_SCHEDULES` | staging/dev only | same route | Set to `false` to keep dispatching events but stop running scheduled workflows. |
| `DATABASE_URL` | already existed | Prisma | Unchanged by this programme |
| Any model/provider key | unchanged | AI Front Desk | Unchanged by this programme |

**No production environment variable was added or modified.** `AUTOMATION_CREDENTIAL_KEY` is
not present in any production configuration; the code refuses to operate without it, so its
absence in production is the safe default rather than a misconfiguration.

---

## 2. Rollback levels

Rollback is deliberately layered, least-disruptive first. **Level 1 is the expected rollback**
for almost every incident: it removes all customer-visible and event-driven behaviour while
keeping the code and data in place for diagnosis.

### Level 1 — Disable activation (no deploy required)

Turns the programme off at the product level while leaving code and data intact.

1. **Disable every automation workflow** for the affected tenant(s). Workflows start disabled
   by design (`isEnabled: false`, `status: "DRAFT"`), so only explicitly enabled workflows need
   this:

   ```sql
   -- staging only; scoped by tenant, never unscoped
   UPDATE "AutomationWorkflow"
      SET "isEnabled" = false, status = 'ARCHIVED'
    WHERE "businessId" = $tenantId;
   ```

   This stops event dispatch from matching anything and stops scheduled drains from claiming
   work. Existing runs are untouched.

2. **Stop draining.** Do not run `drainTenantEvents` / `drainTenantSchedules`. If a worker is
   deployed for them, scale it to zero. Events accumulate in `IntegrationEventRecord` with
   `status = 'PENDING'` and are replayed later, in order, once draining resumes — that is
   what the table is for.

3. **Route the Front Desk back to the direct engine path.** Callers that use
   `handleAIFrontDeskTurnWithGraph` should call `handleAIFrontDeskTurn` directly, or set
   `graphEnabled: false`. Either way the graph is bypassed and the authoritative engine answers
   exactly as it did before this programme. This is safe because the graph never owned a
   business fact: the engine produced every price, order and handoff record before it and
   continues to do so without it.

4. **Verify:** `GET /api/automation/workflows?businessId=$tenantId` returns every workflow with
   `isEnabled: false`; `IntegrationEventRecord` shows no new `DELIVERED` rows.

### Level 2 — Revert the application code

1. Deploy the previous commit (`ee59d95` or the last known-good merge base). The new route
   handlers disappear; the previous schema and new tables coexist harmlessly because the old
   code never reads them.
2. `lib/ai-front-desk.ts` reverts with the code; the `graph?` diagnostics field disappears and
   no other module requires it.
3. **Verify:** the app boots; `handleAIFrontDeskTurn` answers a scripted turn; no route under
   `/api/automation` resolves (expected 404).

### Level 3 — Revert the database

Only needed if the schema itself must return to its previous shape. Because the migration is
additive and nothing pre-existing depends on the new tables, this is a clean drop.

> **Do not run the SQL below by hand. Use the command in §2.1.** It performs the audit export,
> validates it, stores it durably, verifies the read-back, and only then executes these drops —
> in one transaction. The SQL is reproduced here so you can review exactly what will be executed,
> not so that it can be pasted into a shell.

#### 2.1 The rollback command (mandatory path)

```bash
# 1. Rehearse. Runs the full gate, prints the digest and evidence path, drops NOTHING.
node scripts/db/rollback-integration-programme.mjs \
  --tenant "$TENANT_ID" --dry-run --evidence-dir ./rollback-evidence

# 2. Only if step 1 exited 0 and the preserved file is where you expect it:
node scripts/db/rollback-integration-programme.mjs \
  --tenant "$TENANT_ID" --execute --evidence-dir ./rollback-evidence
```

**The gate is fail-closed.** It refuses, exits `1`, and drops nothing if:

| Condition | Message |
|---|---|
| `IntegrationAuditEvent`, `AutomationWorkflowRun`, `AutomationWorkflowStep` and `IntegrationEventRecord` are all empty for the tenant | `the audit export is empty` |
| the export query throws | `the audit export could not be generated` |
| a row has no `businessId` | `the audit export failed validation` |
| the digest does not survive serialisation | `the audit export digest failed to verify` |
| the evidence directory cannot be written | `the audit export could not be preserved` |
| read-back differs from what was written | `the stored audit export does not match` |
| the target looks like a production database | `the target looks like a production database` |

An empty export is a refusal on purpose: before a rollback of a programme that ran, zero rows
means the trail is missing, not that the programme was quiet.

There is **no bypass flag.** `ALLOW_PRODUCTION_ROLLBACK=true` exists only to let the production
guard be satisfied deliberately, and it still runs the gate. To skip the gate entirely you would
have to edit the script, which makes the decision visible in review.

Record the printed digest and evidence path in the incident log. Without them the rollback has no
verifiable record of what the programme did.

Exit codes: `0` success · `1` refused, nothing dropped · `2` usage error.

#### 2.2 What the command executes

```sql
-- staging only. Order matters: children before parents. Executed by the command above.
BEGIN;
DROP TABLE IF EXISTS "AutomationWorkflowStep";
DROP TABLE IF EXISTS "AutomationWorkflowTrigger";
DROP TABLE IF EXISTS "AutomationWorkflowRun";
DROP TABLE IF EXISTS "AutomationCredential";
DROP TABLE IF EXISTS "AutomationWorkflow";
DROP TABLE IF EXISTS "FrontDeskGraphCheckpoint";
DROP TABLE IF EXISTS "FrontDeskAgent";
DROP TABLE IF EXISTS "IntegrationEventRecord";
DROP TABLE IF EXISTS "IntegrationAuditEvent";
DELETE FROM "_prisma_migrations"
 WHERE migration_name = '20261207000000_integration_programme';
COMMIT;
```

Notes that make this safe rather than merely possible:

- Every FK on these tables is **to** `Business`/`AutomationWorkflow`/`AutomationWorkflowRun`,
  never **from** a pre-existing table, so no other table is left with a dangling reference.
- `onDelete: Cascade` means dropping `AutomationWorkflow` also removes its runs and steps;
  the explicit drops above simply make the order obvious.
- Removing the `_prisma_migrations` row is what allows the migration to be re-applied later.
  Leave it if the intent is "schema down, history up".
- **The export is no longer advice.** The command in §2.1 exports these tables, verifies the
  digest, writes the envelope to `--evidence-dir`, reads it back byte-for-byte, and only then
  drops. The manual `COPY` commands this paragraph used to suggest have been removed: advice was
  the defect.

- **Verify:** `information_schema.tables` no longer lists the nine tables; `business` row count
  and every pre-existing table's row count are unchanged.

### Level 4 — Credential key rotation (only if a key is suspected compromised)

1. Generate a new 32-byte base64 key: `openssl rand -base64 32`.
2. Re-seal each credential with `rotateSecret()` (vault-level, keyed by tenant + name + version)
   before removing the old key from the environment — rotation re-seals without changing the
   credential's identity.
3. Remove the old key. Ciphertexts sealed under it fail with `DECRYPT_FAILED`, which the engine
   reports as a node failure rather than as a silent empty credential.

**Do not** simply replace the key without re-sealing: every stored credential would become
undecryptable, and the vault fails closed, so workflows would fail — loudly, but unhelpfully.

---

## 3. What rollback cannot undo

Be explicit about this before choosing Level 3.

1. **Business transactions already executed by the engine.** If an automation created an order,
   captured a lead, sent a notification or raised a handoff, that business fact exists in the
   authoritative business tables and in the customer's experience. Rolling back the automation
   platform does not roll back the order. It must be cancelled/refunded through the normal JATA
   business workflow, by a human, with its own audit trail.
2. **Notifications already delivered** (email, SMS, in-app). Not retractable.
3. **Checkpoints already written** for in-flight conversations. Dropping
   `FrontDeskGraphCheckpoint` loses the resume point, so a conversation that was mid-handoff
   restarts from its next message instead of continuing. The engine's own conversation record
   (`AIConversation`) is unaffected and still holds the transcript.
4. **Audit records exported or read by a person.** Deleting `IntegrationAuditEvent` deletes the
   platform's copy; anyone who exported it still has it.

---

## 4. Verification checklist (run before and after any rollback)

| # | Check | Command / query | Expected after Level 1 | Expected after Level 3 |
| --- | --- | --- | --- | --- |
| 1 | No enabled workflows | `SELECT count(*) FROM "AutomationWorkflow" WHERE "isEnabled" AND "businessId"=$t;` | `0` | table absent |
| 2 | No new deliveries | `SELECT count(*) FROM "IntegrationEventRecord" WHERE status='DELIVERED' AND "updatedAt" > $cutoff;` | `0` | table absent |
| 3 | Front Desk answers | scripted `handleAIFrontDeskTurn` call | OK | OK |
| 4 | Pre-existing tables intact | row counts of `Business`, `Order`, `Product`, `AIConversation` | unchanged | unchanged |
| 5 | Schema state | `SELECT count(*) FROM information_schema.tables WHERE table_schema='public';` | `203` | `194` |
| 6 | Migration registry | `SELECT migration_name FROM _prisma_migrations ORDER BY finished_at DESC LIMIT 3;` | programme migration present | programme migration absent if Level 3 applied |
| 7 | Credential vault closed | `isVaultConfigured()` with the key unset | `false` | `false` |

---

## 5. Rollback of this programme's *tests* is not a rollback of the product

Two names recur in the evidence report and must not be confused:

- The **two failing unit tests** (`autopilot-execution-rollback-isolation`,
  `autopilot-phase1-hardening`) are **pre-existing** expired-fixture failures recorded in the
  baseline before this programme began (`docs/evidence/programme-integration-2026-12-07/logs/`).
  They are not caused by, and are not fixed by, anything here.
- The **`343 skipped`** database-backed tests in the baseline skip when
  `PRISMA_TEST_DATABASE_URL` is unset. They are not a rollback signal; they are a coverage
  signal, and the programme's own database-backed suites run when that variable is set (see
  `docs/evidence/programme-integration-2026-12-07/`).

Disabling or deleting a failing test to make a gate green is explicitly forbidden by the
programme's rules and is not a rollback strategy.

---

## 6. Emergency contacts / decision authority

Rollback to Level 2 or 3 is an **owner decision**, not an engineering convenience: it destroys
the integration tables. Record the decision (who, when, why, which level) in the evidence
folder alongside the gate results. Level 1 requires no approval and should be taken immediately
if customer-facing behaviour is wrong, then escalated.

**Production is not covered by this document.** This programme did not touch production, and a
production activation — if it ever happens — needs its own migration rehearsal, its own
rollback rehearsal against a production-like snapshot, and a separate owner sign-off. Do not
apply this document to production and assume it is sufficient.

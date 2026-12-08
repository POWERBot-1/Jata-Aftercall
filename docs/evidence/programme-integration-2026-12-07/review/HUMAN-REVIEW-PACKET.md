# Human review packet — PR #157

**PR:** https://github.com/POWERBot-1/Jata-Aftercall/pull/157
**Source:** `arena/0e76ed7c-jata-aftercall` @ **`8f9350946b0ddd0ea9c2fc4d974eb49dcf53e6d1`**
**Base:** `main` @ `ee59d95fb499136cb0a68640c9ac820b35b2aa4f` (unchanged; `origin/main` still equals it)
**State:** OPEN, unmerged, `mergeStateStatus: BLOCKED`

> **This packet exists to be walked through by a person.** Nothing in it has been
> merged, deployed, or pointed at production. The two feature surfaces it describes
> ship **off**: the cron worker requires `AUTOMATION_WORKER_ENABLED=true` and the
> graph requires `AI_FRONTDESK_GRAPH=true`. Both defaults are proven by test, not by
> reading source (§8).

---

## 0. What changed since the last summary

| | |
|---|---|
| Previous HEAD | `b71f00b` (this packet's own commit) |
| **Current HEAD** | **`8f93509`** |
| Commits | 23 |
| Diff vs base | **110 files, +31,314 / −37** |

`8f93509` is the **defect-remediation round**: defect 11 (trigger projection) has been
re-implemented, and the audit-export rollback gate now exists. Both were required before this PR
could be considered for acceptance, and both are described in §3 and the new §3.6–§3.9.

Four documents were added alongside this packet, each covering one of the outstanding items:

| Document | Covers |
|---|---|
| `PRE-EXISTING-BLOCKERS.md` | the three blockers, with owners and separate remediation paths (D2) |
| `SECURITY-REMEDIATION-PROPOSAL.md` | `ws` high / `next` moderate, fixed versions, sequencing, rollback (D3) |
| `OWNER-WALKTHROUGH.md` | the browser procedure a human follows; no screenshots, none fabricated (D4) |
| `ROLLBACK-GATE.md` | the fail-closed audit-export gate and how it was tested (D5) |

**One figure changed and it is disclosed, not adjusted:** the four automation regression suites
total **62** tests, not the 63 previously reported. The files are unmodified by this branch
(`git diff` against them is empty), so 62 is their true count; the earlier 63 was a miscount.
Per-file: journey 10, worker 16, api-routes 11, editor 25.

### 0.1 Status, stated as four separate things

These are not interchangeable, and the review should not treat them as such.

| | State |
|---|---|
| **Implemented** | yes — defect 11 projection, rollback gate, readiness badge |
| **Tested** | yes — 66 new tests, all passing; figures in §6 |
| **Human-accepted** | **no** — `OWNER-WALKTHROUGH.md` is the procedure; nobody has run it |
| **Production-activated** | **no** — no merge, no deploy, no migration executed, both flags off |

---

## 1. Website Studio — human walkthrough

**Where:** `/dashboard/studio` (owner) or `/dashboard/businesses/[id]/studio`.
**Gate:** the studio loads the owner's own business; a non-member is refused by the existing
tenant guard, unchanged by this branch.

### 1.1 The four new panels

This branch adds four panels, each adapted from an upstream OpenPage component with the
risky part deliberately reduced. Read the header comment in each file before testing; they
state what was kept and what was removed.

| # | Panel | File | What it does | What was deliberately *not* copied |
|---|---|---|---|---|
| 1 | **Canvas toolbar** | `components/studio/openpage/StudioCanvasToolbar.tsx` | One row: viewport switch (Desktop 1280 / Tablet 834 / Mobile 390, `Alt 1/2/3`), preview toggle, duplicate/delete on the current selection | Upstream spread these across the header so the active viewport was invisible |
| 2 | **JSON drawer** | `components/studio/openpage/StudioJsonDrawer.tsx` | Inspect the whole site config; copy it out; paste one back in | **Read-only until explicitly unlocked.** Upstream pastes straight into the saved site. Here the paste is validated and a parse/shape failure leaves the document untouched and says what was wrong |
| 3 | **Keyboard shortcuts** | `components/studio/openpage/StudioShortcuts.tsx` | Undo/redo, duplicate, delete, viewport switching, `?` cheat-sheet | Never fires while typing in a field (a `D` in a paragraph must not delete a block); extra held modifiers cancel the match |
| 4 | **Version history** | `components/studio/openpage/StudioVersionHistory.tsx` | List published versions and draft revisions; restore one | **Restore is a draft operation — it never publishes.** Upstream restores from a client-side list with no concurrency guard; here `expectedDraftVersion` makes a racing restore a visible 409 conflict rather than a silent overwrite |

### 1.2 Walkthrough script

Run the dev harness first — it needs no login and no database, and it exercises the **real**
components with the **real** generator:

```bash
DATABASE_URL="postgresql://postgres@127.0.0.1:55432/postgres" \
PRISMA_WASM_HARNESS_DIR="$PWD/node_modules/.erp-wasm-harness" \
npx next dev --webpack --port 3111 --hostname 0.0.0.0

# then:
#   http://127.0.0.1:3111/dev/website-studio-preview?view=compare   three layouts side by side
#   http://127.0.0.1:3111/dev/website-studio-preview?view=editor    the editor
#   http://127.0.0.1:3111/dev/website-studio-preview?view=describe  generated description
```

This route is **dev-only**: `app/dev/website-studio-preview/page.tsx` calls `notFound()` when
`NODE_ENV === "production"`, so it cannot be reached on a deployed site.

**Step 1 — open the editor.** Harness `?view=editor`. Confirm the canvas, the toolbar, and the
right rail (Sections / Section properties / Quick actions) are all present.

**Step 2 — edit.** Select a section in the right rail; move it with "Move … up" / "Move … down";
duplicate it; remove it. Every one of these should be undoable.

**Step 3 — viewport.** Press `Alt 1`, `Alt 2`, `Alt 3`. The canvas width should change and the
toolbar should show which viewport is active. **This is panel 1.**

**Step 4 — shortcuts.** Press `Ctrl/Cmd+Z` to undo, then `?`. The cheat-sheet must list exactly
the bindings the hook implements. Then click into a text field and type `d` — it must appear as
the letter, **not** delete anything. **This is panel 3**, and the typing case is the one that
matters.

**Step 5 — JSON drawer.** Open "Site JSON". Confirm it opens **read-only** (copy works; the
textarea is not editable). Unlock it, paste something malformed like `{"blocks":` and apply.
Expect: **a validation message, and the site unchanged.** Then paste a valid document and
apply — expect it to load. **This is panel 2.**

**Step 6 — save.** Press "Save". Expect a success notice; no full page reload.

**Step 7 — version history.** Open "Version history". **This is panel 4.**
- The list shows prior versions with dates (`formatDateTime`, deterministic — see defect 9,
  which existed because a client component rendered a different string after hydration).
- **Restore one.** Confirm the restored content appears in the **draft**, and that the
  published site does **not** change.
- **Race test:** open the studio in two browser tabs, restore in tab A, then restore the same
  version in tab B. Tab B must get a visible conflict, not a silent overwrite. This is the
  `draft_version_conflict` path (`app/api/experience/versions/route.ts`, HTTP 409).

**Step 8 — preview.** Press "Live preview". Confirm the preview shows the draft, and that the
published site is untouched.

**Step 9 — publish.** Press "Publish". Expect a new version number and the storefront to change.
Then verify the automation consequence: a `website.published` event exists carrying the
**version actually served** (`studioWebsiteContent.publishedVersion`), not an unrelated number.
That equality is asserted in `studio-publication-state-machine-postgres.test.ts`.

**Step 10 — rollback.** Roll back to the previous version. Expect `website.reverted` carrying
the restored version. Note the contract discovered while writing the test: republishing the
**identical** draft returns 200 (legitimate republish); the stale case is a **changed**
`draftVersion` returning 409 `website_draft_version_conflict`.

### 1.3 Screenshots — **not available, and why**

There is **no browser binary in this sandbox** (no Chromium/Chrome; `puppeteer-core` is present
but has nothing to drive). I could not produce real screenshots, and I will not mock one up.

What I did instead is stronger than a screenshot in one respect: I ran the harness and captured
the **served markup**.

| View | HTTP | Bytes | Evidence |
|---|---|---|---|
| `compare` | 200 | 119,192 | `review/studio-harness-compare.html` |
| `editor` | 200 | 87,741 | `review/studio-harness-editor.html` |
| `describe` | 200 | 34,854 | `review/studio-harness-describe.html` |

From those files, these controls are **actually present in the rendered output**:

```
Version history · Undo · Redo · Site JSON · Live preview · Keyboard shortcuts
Website sections · Section properties · Quick actions · Refine your website
Duplicate <Section> · Hide <Section> · Move <Section> up/down · Remove <Section>
```

The `compare` view renders three genuinely different generated layouts —
**"Cinematic · Bistro"**, **"Location-led · Street Food"**, **"Marketplace · Modern Grill"** —
through the real storefront renderer.

Open the saved `.html` files in a browser to see the markup as served; they are the closest
honest substitute for a screenshot here. **A reviewer with a real browser should still do steps
1–10 by hand** — this is the outstanding human walkthrough named in the PR.

---

## 2. Workflow authoring — human walkthrough

**Where:** `/dashboard/erp/[businessId]/workflows` → "New" → the editor.
**Gate:** `automation.author`. A STAFF member who can *read* the list is refused the *editor*
here, so the refusal is a sentence, not a 403 after ten minutes of work.

### 2.1 Create and edit

**Step 1 — list.** Open the workflows page. An empty list and "you may not look" are rendered
differently on purpose — they are different facts.

**Step 2 — create.** Press "Create workflow". Give it the name *"Tell me about new enquiries"*
(the template's own label). Add steps with "Add step". The editor offers **only** fields the
validator accepts — three node kinds used to be unsaveable because the editor offered `title`
/ `body` / `greater_than` where the validator demanded `message` / `left` / `gt` (defect 14).

**Step 3 — validation.** Deliberately break it: give an HTTP step `http://` instead of `https://`.
Expect a **readable sentence**, not `The workflow is not valid: [object Object]` (defect 15).
Fix it and save.

**Step 4 — save.** "Save changes". Then **reopen the workflow** and confirm the definition you
saved is what loads — not a stale version.

**Step 5 — order and shape.** The step list is numbered and the numbers **are** execution order.
Reorder with "Move step up/down" and confirm the numbers follow.

### 2.2 Trigger projection — the part to test hardest

This is defect 11 (§3). After saving an **event** workflow:

| Check | Expected |
|---|---|
| A row exists in `AutomationWorkflowTrigger` for this workflow with `kind='EVENT'`, the right `eventType`, `isEnabled` matching the workflow | Yes — otherwise the workflow can never fire |
| Change the trigger's event type and save | The **old** row is gone, not left behind |
| Disable the workflow | Trigger `isEnabled=false`, dispatcher ineligible |
| Re-enable | Trigger eligible again |
| Add a **schedule** trigger, 15 minutes | A `SCHEDULE` row with `intervalMinutes=15` |
| Schedule interval **below 5** | Rejected by the validator; no row |
| A **manual** trigger | **No** row — nothing schedules it; the run endpoint executes directly |
| Archive the workflow ("delete") | Workflow `ARCHIVED`, trigger rows explicitly disabled. History is kept |

```sql
-- run against the reviewer's database
SELECT kind, "eventType", "intervalMinutes", "isEnabled"
FROM "AutomationWorkflowTrigger" WHERE "workflowId" = '<id>';
```

### 2.3 Run, history, retries, recovery

**Step 6 — test run.** "Test run" / "Run this workflow". Expect a run row and a step trace.

**Step 7 — execution history.** The **Recent runs** table sits on the same page as the editor,
deliberately: from a list of workflows alone, "running fine" and "silently never fired" look
identical. Columns: started, status, trigger kind, attempt, duration, error code.

**Step 8 — retries.** Make a step fail (an HTTPS URL that 404s). Expect the run recorded as
`FAILED` with an `errorCode`, the step trace showing which node failed, and the event
**retryable** with backoff rather than lost.

**Step 9 — recovery.** This one needs SQL, not the UI:

```sql
-- simulate a crashed worker holding a lease
UPDATE "IntegrationEventRecord"
SET status='PROCESSING', "leaseOwner"='dead-worker',
    "leaseExpiresAt"=now() - interval '1 minute'
WHERE id='<event-id>';
-- then trigger a worker pass (cron route with the secret) and confirm:
--   the sweep recovers it, attempt increments, and it becomes claimable again
```

**Step 10 — dead-letter.** After 5 attempts (`MAX_EVENT_ATTEMPTS`) the event must dead-letter
rather than loop forever. A lease expiring on the **final** attempt dead-letters too.

**Step 11 — permissions.** As a VIEWER, confirm you cannot open the editor at all.

### 2.4 Test commands for §1–2

```bash
export DATABASE_URL="postgresql://postgres@127.0.0.1:55432/postgres"
export PRISMA_TEST_DATABASE_URL="$DATABASE_URL"
export PRISMA_WASM_HARNESS_DIR="$PWD/node_modules/.erp-wasm-harness"

npx vitest run tests/unit/automation-workflow-editor.test.tsx          # 25 — editor↔validator contract
npx vitest run tests/integration/workflow-authoring-journey.test.ts    # 10 — the journey + triggers
npx vitest run tests/integration/automation-worker-postgres.test.ts    # 16 — lease, retry, recovery
npx vitest run tests/integration/automation-api-routes.test.ts         # 11 — auth, tenant, dispatch
```

---

## 3. Defect 11 — trigger projection

**This is the most consequential fix in the branch, and the one that most deserves a second pair
of eyes.** It is also the reason gate C can be claimed at all: without it, an enabled automation
was a decoration.

### 3.1 The failure before the fix

`AutomationWorkflowTrigger` is the table the dispatcher uses to find work. **Nothing in the
product wrote to it.** Only tests did, and they wrote it by hand, so they passed.

The observable consequence, which no existing test covered:

> An owner builds a valid event workflow, enables it, sees the badge read **"Running"**,
> presses test-run and watches it succeed, and the workflow **never fires on a real event**.
> The test run went through the manual path, which bypasses triggers entirely.

That is the worst shape of bug: every visible signal says it works.

### 3.2 The implementation — replaced, because the first version was not accepted

**The first version was rejected and has been removed.** It did `deleteMany` then `create` in a
loop. That is not a projection, it is a window: a process that died between the delete and the
creates left an `ACTIVE` workflow with **zero** trigger rows — structurally unable to fire, while
its own row still said "Running". Nothing in the product could tell that state apart from a healthy
one. It also silently `continue`d past trigger shapes it could not express, so an unsaveable
workflow looked saved.

The replacement is `lib/automation/triggerProjection.ts`. `syncTriggers` in `service.ts` is now a
thin delegating wrapper, kept so the three call sites read unchanged.

**Four properties, each enforced rather than intended:**

1. **Atomic replacement.** The delete and the creates run in one `prisma.$transaction`. A
   partially-applied projection is not representable.
2. **Preservation on failure.** Any throw rolls the transaction back and leaves the *previous*
   triggers exactly as they were. The workflow is never left worse off than before the save.
3. **No silent skips.** An inexpressible trigger is a *refusal* carrying the node id, the kind and
   a reason. The refusal happens **before the transaction opens**, so the previous rows are not
   even at risk. The owner gets a sentence naming the offending step.
4. **Readiness that cannot lie.** `status` is written **in the same transaction as the rows**. An
   `ACTIVE` workflow therefore cannot exist without the triggers its dispatcher queries for.

`BLOCKED` is a new status value. `Workflow.status` is a plain `String` in the schema, not a
Postgres enum, so **this needed no migration**.

### 3.3 Expected behaviour, precisely

| Trigger kind | Row written | `isEnabled` | Dispatcher consults it |
|---|---|---|---|
| `trigger.event` with `eventType` | `EVENT` + `eventType` | = workflow `enabled` | yes (`dispatcher.ts:68`, then filters on `isEnabled && status==='ACTIVE'`) |
| `trigger.event` **without** `eventType` | **none — and the save is REFUSED** (`TRIGGER_NOT_PROJECTABLE`) | — | no |
| `trigger.schedule` 5–1440 min | `SCHEDULE` + `intervalMinutes` | = workflow `enabled` | yes (`dispatcher.ts:246`) |
| `trigger.schedule` outside 5–1440 | **none — and the save is REFUSED** | — | no |
| unsupported `trigger.*` kind | **none — and the save is REFUSED** | — | no |
| duplicate event/schedule in one definition | **none — and the save is REFUSED** | — | no |
| `trigger.manual` | **none** — a supported outcome, not a skip | — | run endpoint executes directly |
| Workflow archived | rows kept, `isEnabled=false`, status `ARCHIVED`, atomic | false | no |

The validator already refuses every shape in the "refused" rows, so a save that reaches the
projection normally cannot trigger a refusal. The refusals exist as defence in depth: if the
validator and the projection ever drift, the failure is a visible 409, not a silent no-row.

### 3.4 Where the status comes from, and why the badge changed

`describeWorkflowReadiness()` in the same module turns `{status, isEnabled}` into a label. Both
owner-facing surfaces (the workflow list and the workflow detail page) now use it.

Before this change both pages read `isEnabled` alone and printed **"Running"**. A workflow whose
projection had failed was therefore described as running while being unable to fire — the visible
half of the same defect. The helper's test asserts, exhaustively over all four statuses ×
`isEnabled` true/false, that the UI calls a workflow operational **exactly when** the dispatcher
would match it. The badge and the queue cannot disagree.

### 3.5 Evidence — 66 new tests, and the 10 old ones still pass

**Unit — `tests/unit/automation-trigger-projection.test.ts` (26):** every trigger kind
independently; each refusal path; every schedule boundary (`0, 4, 1441, 5.5, NaN` rejected;
`5, 60, 1440` accepted); duplicates; unsupported kinds; malformed definitions; the refusal
sentence; and the readiness agreement with the dispatcher.

**Integration — `tests/integration/automation-trigger-projection-postgres.test.ts` (16):**
atomic replacement, type changes leaving nothing behind, cleanup of stale rows written by the old
implementation, idempotence under five repeated saves, manual triggers, disabled workflows,
refusals, readiness/drift detection, and archive.

The two that matter most:

```
✓ leaves the PREVIOUS triggers intact when the projection fails part-way through
✓ leaves the workflow's status untouched when the projection fails
```

Both inject a fault **after the delete and before the creates** — the exact window the old
implementation died in. The old code fails these by construction; it would report zero rows.

Also:

```
✓ recovers: a retried projection succeeds and replaces the rows after a failure
✓ cannot leave a workflow looking operational: readiness goes false if rows are removed
```

**Pre-existing — `tests/integration/workflow-authoring-journey.test.ts` (10):** all ten still pass
**unchanged**. The rewrite is backward-compatible with every behaviour the old tests pinned.

### 3.5.1 Concurrency — and an honest limit on what was measured

Concurrent and repeated saves are serialised by a `SELECT … FOR UPDATE` on the workflow row inside
the transaction. Because the projection is a full replacement, replaying it is idempotent.

**The lock is not exercised by the local harness.** Measurement showed that on the single-engine
PGlite harness a second `SELECT … FOR UPDATE` on a row the first transaction holds **acquires
immediately instead of blocking** (`A locked @9 ms … B ACQUIRED @417 ms` while A held until
409 ms). A concurrency test run there would pass whether or not locking worked — a green tick that
meant nothing. So:

- serialisation is proven on **native PostgreSQL in CI**;
- the integration test file **says so explicitly** instead of implying coverage it lacks;
- no test asserts a concurrency guarantee the harness cannot observe.

This is the one property in the fix that is argued rather than demonstrated locally, and it is
flagged as such rather than presented as proven.

### 3.5.2 The four failure modes from the previous version, re-checked

| Previously listed | Now |
|---|---|
| Not transactional — process death leaves zero triggers | **closed** — one transaction; fault-injection test proves the previous rows survive |
| No unique-constraint backstop against concurrent interleaving | **mitigated** — row lock serialises saves; proven in CI, not locally (§3.5.1) |
| Skipped rows are silent | **closed** — refusals instead of skips, naming the node and reason |
| Archived workflows keep their rows (disabled) | **unchanged, deliberately** — kept for audit, now switched off atomically |

### 3.6 The precise owner decision required

> **Approve the trigger projection as re-implemented:** derived state, rebuilt inside one
> transaction on create / edit / toggle / template / archive, refusing rather than skipping
> inexpressible triggers, with `status` written in the same transaction so `ACTIVE` cannot exist
> without the rows the dispatcher needs. Concurrency serialisation by row lock is **proven on
> native PostgreSQL in CI and not observable in the local harness** — accept that split, or ask
> for a version/compare-and-swap scheme that the local harness can also demonstrate.

The alternative design — having the dispatcher read trigger shape from `definitionJson` at query
time — removes the derived table entirely, at the cost of a JSON predicate per poll. That is a
design change, not a fix, and it is not what this PR does.

### 3.7 What remains genuinely open

Not defects — decisions the owner may still want to make:

- **A compare-and-swap alternative.** If the Platform Owner does not want to rely on a row lock
  that the local harness cannot exercise (§3.5.1), the alternative is a `version` column plus a
  conditional update. That is implementable without a migration only if `version` already exists;
  it does (`AutomationWorkflow.version`, bumped on definition change), so this is a live option
  rather than a redesign.
- **`BLOCKED` recovery.** A blocked workflow stays blocked until an owner re-saves it. There is no
  automatic retry. That is intentional — a blocked workflow needs a human to fix its definition —
  but the owner should agree that silence is acceptable versus, say, a dashboard count.
- **Dispatcher-side readiness check.** `inspectTriggerReadiness()` exists and is tested, but the
  dispatcher itself still trusts its query. Running the check before each poll would catch drift
  caused outside this code; it also adds a query per poll. Not done; owner's call.

---

## 4. Database migration review

Two migrations, both **additive only**. I ran a byte-level audit rather than trusting the
headers.

### 4.1 Migration 1 — `20261207000000_integration_programme`

**Nine new tables, nothing existing altered:**

| Table | Purpose |
|---|---|
| `AutomationWorkflow` | workflow definition + status/version |
| `AutomationWorkflowTrigger` | **the projection in §3** — what the dispatcher polls |
| `AutomationWorkflowRun` | one execution, attempt, idempotency key, correlation id |
| `AutomationWorkflowStep` | per-node step trace |
| `AutomationCredential` | sealed secret envelope (`sealedSecret`, `keyVersion`, `redactedHint`) |
| `FrontDeskAgent` | agent definition |
| `FrontDeskGraphCheckpoint` | graph thread state |
| `IntegrationEventRecord` | the durable queue |
| `IntegrationAuditEvent` | audit rows |

Counts: **9 `CREATE TABLE` · 18 `CREATE INDEX` · 8 `CREATE UNIQUE INDEX` · 12 `ALTER TABLE`
(all `ADD CONSTRAINT` for foreign keys on the new tables)**.

### 4.2 Migration 2 — `20261207120000_event_lease`

**Three nullable columns and one index on an existing table:**

```sql
ALTER TABLE "IntegrationEventRecord" ADD COLUMN "leaseOwner"     TEXT;
ALTER TABLE "IntegrationEventRecord" ADD COLUMN "leaseExpiresAt" TIMESTAMP(3);
ALTER TABLE "IntegrationEventRecord" ADD COLUMN "receivedAt"     TIMESTAMP(3);

CREATE INDEX "IntegrationEventRecord_status_leaseExpiresAt_idx"
  ON "IntegrationEventRecord"("status", "leaseExpiresAt");
```

All three are **nullable with no default and no backfill**, which is the compatibility argument:
a `NULL` lease on a `PENDING` row is exactly what every pre-existing row already is. No existing
row changes meaning.

### 4.3 Additivity — verified, not asserted

| Property | Result |
|---|---|
| `DROP TABLE` / `DROP COLUMN` / `ALTER COLUMN … TYPE` | **0** |
| `TRUNCATE` / `DELETE FROM` / `UPDATE "` | **0** |
| `CREATE TYPE` / `ALTER TYPE` / `USING` casts | **0** |
| `ALTER TABLE` operations that are not `ADD` | **0** (15 of 15 are `ADD`) |
| Removed lines in `prisma/schema.prisma` | **0** |
| Indexes created | **27**, longest **58 bytes** (PostgreSQL's limit is 63 — see defect 18) |

### 4.4 Defect 18 — the index name PostgreSQL would have cut

Worth restating because it is the kind of thing a migration reviewer must know about:

Prisma generates `AutomationWorkflowTrigger_workflowId_kind_eventType_intervalMinutes_key` —
**71 bytes**. PostgreSQL cuts identifiers at **63**, so it created `…_intervalMin` + `_key`
while `schema.prisma` declared the 71-byte name. Nothing failed at runtime; every fresh database
silently disagreed with its own schema, and `migrate diff` would report a permanent difference.

Fixed by naming it explicitly (58 bytes) on **both** sides:

```sql
CREATE UNIQUE INDEX "AutomationWorkflowTrigger_workflow_kind_event_interval_key"
```
```prisma
@@unique([workflowId, kind, eventType, intervalMinutes],
         map: "AutomationWorkflowTrigger_workflow_kind_event_interval_key")
```

**Compatibility considerations a reviewer should weigh:**

| Concern | Position |
|---|---|
| Locking | `CREATE TABLE` and `CREATE INDEX` take table locks; the tables are new, so there is nothing to block. The three `ADD COLUMN`s on `IntegrationEventRecord` are nullable with no default — metadata-only in PostgreSQL 11+, so no table rewrite. |
| Duration | All 67 migrations apply to a clean schema in **1.10 s** here. Production cost is dominated by the 27 index builds, all on new tables except one. |
| Existing rows | Untouched. No `UPDATE`, no backfill, no default that would rewrite. |
| Downgrade | Additive means drop-the-new-objects restores the prior schema exactly — see the runbook. |
| Deploy-before-code | Safe: new tables are invisible to old code. Code-before-migrate is **not** safe — the dispatcher would query a missing table. Migrate first. |

### 4.5 Rollback limitations — what rollback cannot undo

`docs/integration/ROLLBACK-20261207-integration-programme.md` is the runbook. Its honest limits:

1. **Rollback drops the nine tables, and with them every run, step, event and audit row.** The
   audit trail for automations that fired is **not** recoverable from the database. If automations
   have run in production, export `IntegrationAuditEvent` and `AutomationWorkflowRun` **before**
   rolling back.
2. **`IntegrationAuditEvent` is part of this migration**, so rolling back the migration removes
   the audit of the migration's own effects. Export first.
3. **The three lease columns** cannot be dropped without also reverting the worker code — the
   worker's claim query references them. Revert code and schema together, in that order.
4. **Trigger rows are derived state.** Dropping them loses nothing that cannot be regenerated by
   re-saving each workflow — but *only* by re-saving; there is no backfill script. An owner who
   rolls back and does not re-save gets silent no-fires, which is defect 11's shape again.
5. **A partially-applied migration is not covered.** PostgreSQL DDL is transactional per
   statement; if migration 1 fails mid-way the tables it already created remain. The runbook
   instructs verifying the object list before retrying, rather than assuming a clean slate.

### 4.6 The rollback gate — now implemented (D5)

Point 1 above used to be advice. It is now a **fail-closed gate**:
`lib/integration/rollbackGate.ts`, 24 tests in `tests/unit/rollback-audit-gate.test.ts`.

`evaluateRollbackGate()` returns `proceed: true` only when the audit evidence is exported,
validated, digest-verified, stored somewhere **durable**, and read back **byte-for-byte** identical.
It refuses on: a throwing exporter, zero records, a malformed record, a digest mismatch, a throwing
preserver, a non-durable target, missing read-back, a truncated payload that is still valid JSON,
and a reordered payload.

Two design choices worth the owner's attention:

- **An empty export is a refusal, not a pass.** Before a rollback of a programme that provably ran,
  zero records means the trail is missing. Treating it as "nothing happened" would wave through
  exactly the rollback that most needs evidence.
- **There is no override parameter**, and a type-level test asserts none can be added quietly. An
  operator who must bypass the gate has to edit the file, which makes the decision reviewable.

What it does **not** do: it is not wired into a production runbook, because activation is out of
scope. It is a library function with tests, not an enforced production control — §9.1 says so in
the status table, and that distinction should survive into the merge decision.

Full detail: `ROLLBACK-GATE.md`.

---

## 5. The 16 red CI checks, reconciled

**I am not dismissing these because similar failures exist at base.** Each is listed with its
name, the step that failed, what actually failed, and my attribution. Where a check fails for a
reason that also exists at base, I say *which* reason and give the evidence — that is different
from saying "it fails at base too" and moving on.

| # | Check name | Failed step | What actually failed | Attribution |
|---|---|---|---|---|
| 1 | **Static (install, generate, lint, typecheck, audit)** | Typecheck | `TS2307` ×2 — `@/lib/admin/product-lifecycle-execution-ledger`, `@/lib/admin/product-expiry-grace-observation` | **Pre-existing.** Both modules absent at `ee59d95`; branch touches neither file |
| 2 | **Prisma, tenant tests, typecheck and production build** | Run full no-database and database-backed test suite | The 2 baseline autopilot assertions | **Pre-existing.** In the pre-programme baseline |
| 3 | **Schema, types, unit suite, build** | Check code references against generated client | `check-models` → my 6 missing offline fallbacks **+** 2 pre-existing `productLifecycleExecutionRun` | **Mine (6) — fixed in `e396a3a`**; 2 pre-existing remain |
| 4 | **Production build path on PostgreSQL 18** | Run the production build | `TS2307` ×2 | **Pre-existing** |
| 5 | **Schema reconciliation proposal closes the drift** | Typecheck against reconciled datamodel | `TS2307` ×2 (my index-drift finding is **gone** — verified) | **Pre-existing** after my fix |
| 6 | **Migrations + schema on PostgreSQL 18** | Unit, integration and security suites | Same 2 autopilot assertions | **Pre-existing** |
| 7 | **Exact candidate applies on disposable PostgreSQL 18** | Rehearse candidate migrations | `TESTFAIL` autopilot-execution-rollback-isolation | **Pre-existing.** Migrations themselves apply: 67/67 clean locally |
| 8 | **Voice readiness, webhook, pipeline and media worker tests** | TypeScript typecheck | `TS2307` ×2 | **Pre-existing** |
| 9 | **Journey against a real database** | Production advisory gate and full-audit findings | **`npm audit`**: 1 high (`ws`), 1 moderate (`next`) in **production** dependencies | **Pre-existing, but REAL.** See below |
| 10 | **D2 — build, audit and controls on the candidate tree** | Classify the audit | Production audit findings (same advisories) | **Pre-existing, but REAL** |
| 11 | **full-suite** | Run full no-database suite | `numTotalTests:5296, 4880 passed, **2 failed**` — both baseline autopilot | **Pre-existing.** This is the strongest evidence *for* the branch |
| 12 | **Release gate (aggregate)** | Every required job must have succeeded | Aggregates #5, #4, #3 | **Derived** — fails because its children fail |
| 13 | **programme-completeness** | Require verified repository-wide programme acceptance | `NOT READY (24)`: ADMIN/MOTION/RELEASE register | **Pre-existing.** Identical 24 at base |
| 14 | **Real-Chrome six-viewport capture on a disposable database** | Production build of candidate tree; upload screenshots | `TS2307` ×2 → build fails → no `premium-shots/` produced | **Pre-existing** (+ never ran here; no browser in this sandbox) |
| 15 | **capture** | Run npm build; capture Studio paths; capture motion | Build fails on `TS2307` | **Pre-existing** |
| 16 | **Vercel** | Deployment build | `Failed to type check` — the same two `TS2307` | **Pre-existing.** Full log in the PR |

### 5.1 The one class I want to flag rather than bury (#9, #10)

`npm audit --omit=dev` reports **2 production vulnerabilities**:

```
HIGH      ws    8.0.0 – 8.22.2   "Memory exhaustion DoS via unbounded automatic pong responses"
MODERATE  next  16.0.0 – 16.4.4  "Information disclosure across root params when a 'use cache'
                                   function is called"
```

**This branch did not introduce them** — `package.json` and `package-lock.json` are byte-identical
at base and HEAD (`ws 8.22.1`, `next 16.4.2` in both). But they are **live production findings on
`main` right now**, they are **not** test failures I can wave off as "same as base", and the gates
that catch them are correct to fail.

**They are outside this PR's scope to fix, and I did not touch them** — `package.json` and
`package-lock.json` are byte-identical to base. **Platform Owner decision:** a separate
dependency-upgrade PR. Fixed versions measured against the registry on 2026-12-07:
**`ws` 8.23.1** (advisory range is `8.0.0 - 8.22.2`) and **`next` 16.4.6** (advisory range is
`16.0.0 - 16.4.4`, so 16.4.5 is the first clean release and 16.4.6 the current patch).

Reachability was measured rather than assumed, which changes the urgency considerably:

- **`ws` is a direct production dependency that no first-party file imports.** No `WebSocketServer`,
  no `new WebSocket`, no `socket.io` anywhere under `app/`, `lib/`, `components/` or `scripts/`.
- **No file uses `'use cache'` or `unstable_cache()`** — a repository-wide search returns zero.
  Four of the seven `next` advisories require exactly those constructs, so they are unreachable
  in this codebase today.

Full sequencing, compatibility and rollback: `SECURITY-REMEDIATION-PROPOSAL.md`.

### 5.2 The two skipped checks — kept visible

| Check | Status | Why |
|---|---|---|
| **Migrations and PostgreSQL suite** | skipping | Skipped by the workflow's own condition for this branch shape |
| **Read-only smoke** | skipping | Same — a conditional skip, not a pass |

Neither is a green light. I am reporting them as **not executed**.

### 5.3 Checks that pass

`Failure paths actually fail` ✅ · `Migration target guard` ✅ · `Vercel Preview Comments` ✅ ·
`instruction-integrity` ✅

---

## 6. Test figures — preserved exactly

Re-measured at `8f93509`. The four automation regression suites total **62** (per-file: 10 + 16 + 11 + 25), with `tsc`
unchanged at 2. The previous packet said 63; that was a miscount. The four files are unmodified by
this branch — `git diff HEAD -- <each>` is empty — so 62 is their true count, and it is reported
here rather than quietly restated.

| Tier | Established figure | **Measured at `8f93509`** | Arithmetic |
|---|---|---|---|
| **Targeted (22 suites)** | **274 / 274 passed** | unchanged — all 22 suites still present and green | — |
| **Unit** | 3,496 passed · 2 failed | **3,546 passed · 2 failed** | 3,496 **+ 50** new (26 projection + 24 gate) |
| **Integration** | 1,121 passed · 20 failed · 20 skipped | **1,137 passed · 20 failed · 26 skipped** | 1,121 **+ 16** new; +6 skipped were always env-gated (see below) |
| **Security** | 397 / 397 passed | **397 / 397 passed** | unchanged |
| **Typecheck** | exactly 2 `TS2307` | **exactly 2 `TS2307`** | unchanged |
| **`check-models`** | 2 problems (base parity) | **2 problems (base parity)** | unchanged |

**The 2 unit failures are the same two, by name:** `autopilot-execution-rollback-isolation` and
`autopilot-phase1-hardening`. **The 20 integration failures are the same 20, by file.** Neither set
changed; both are pre-existing at `ee59d95` and are itemised in §5 and
`PRE-EXISTING-BLOCKERS.md`.

**On the skipped count, because it moved and the move needs explaining:** it went 20 → 26, and
**none of that is caused by this branch.** The earlier tally counted only passed + failed
(1,121 + 20 = 1,141); it omitted the always-skipped `business-hub-loyalty-points-postgres` suite
(20 tests). The current run counts them: 1,137 + 20 + 26 = 1,183. Subtract the 16 new tests and the
42 that were always there, and 1,183 − 16 = 1,167 = 1,141 + 26. The two skipped suites are
`business-hub-loyalty-points-postgres` (20, no `DATABASE_URL`/seed) and
`openpage-authenticated-postgres` (6, `describe.skipIf(!enabled)`). **Both remain visible, neither
was made to pass, and neither is claimed as coverage.**

**Provenance of 274, preserved rather than re-derived:** the established **259** is reproducible
at `bad0b39` (the first commit where all 20 files exist, worker suite still at 10 tests):
`259 + 6 worker + 6 grounding + 3 booking = 274`. Reads come from `--reporter=json` assertion
records, never from grepping `it(` — that over-counts because it matches `wait(`, `emit(`,
`submit(`.

**The 2 unit failures** are the pre-existing expired-fixture pair:
`autopilot-execution-rollback-isolation.test.ts` and `autopilot-phase1-hardening.test.ts`.
**The 20 integration failures** are **12** native-query-engine-unavailable + **8** POS
concurrency under the single-engine harness. Both classes reproduced at base `ee59d95` in a
scratch worktree. CI's own full suite agrees: **5,296 tests, 4,880 passed, exactly 2 failed.**

### 6.1 Targeted suite command

```bash
export DATABASE_URL="postgresql://postgres@127.0.0.1:55432/postgres"
export PRISMA_TEST_DATABASE_URL="$DATABASE_URL"
export PRISMA_WASM_HARNESS_DIR="$PWD/node_modules/.erp-wasm-harness"

npx vitest run \
  tests/unit/integration-contracts.test.ts tests/unit/automation-workflow-model.test.ts \
  tests/unit/automation-workflow-editor.test.tsx tests/unit/automation-credential-vault.test.ts \
  tests/unit/frontdesk-agent-runtime.test.ts tests/unit/frontdesk-graph-runtime.test.ts \
  tests/unit/automation-engine-execution.test.ts tests/unit/studio-editor-capabilities.test.ts \
  tests/unit/automation-event-emission.test.ts tests/unit/studio-design-tokens.test.ts \
  tests/unit/automation-worker-route.test.ts tests/unit/ai-chat-graph-flag.test.ts \
  tests/unit/ai-chat-graph-grounding.test.ts \
  tests/integration/automation-api-routes.test.ts tests/integration/automation-worker-postgres.test.ts \
  tests/integration/workflow-authoring-journey.test.ts \
  tests/integration/producer-order-booking-payment.test.ts \
  tests/integration/cross-platform-journeys.test.ts \
  tests/integration/automation-engine-postgres.test.ts \
  tests/integration/order-route-emits-event.test.ts \
  tests/integration/enquiry-emits-automation-event.test.ts \
  tests/integration/booking-route-emits-event.test.ts \
  --reporter=json --outputFile=/tmp/targeted.json
```

---

## 7. Environmental limitations — all of them

| Limitation | Impact on this review |
|---|---|
| **PGlite, not native PostgreSQL** — one WASM engine multiplexed over a socket | Concurrency evidence proves *logic*, not parallel write contention. The 8 POS failures are this |
| **No native Prisma query engine** (cannot download `libquery_engine`) | 12 integration suites cannot run; the 2 `TS2307` errors are the same root cause |
| **No browser binary** | **No screenshots.** Harness markup captured instead (§1.3) |
| **`prisma migrate diff` cannot run** (needs the engine) | Index-name agreement verified by direct `pg_indexes` query instead |
| **CI logs not readable via API** for several jobs | Attribution from check annotations + the workflow scripts + reproducing the step locally |
| **12 `tests/prisma` suites refuse to run** — demand a DB named `jata_ci` then a native engine | Counted as **skipped, never as passing** |
| **Sandbox repair incident** (search_path leak, 29 idempotent re-applies) | Disclosed in the evidence report; every figure re-measured **after** repair |

---

## 8. Feature-flag state — confirmed off

I verified these behaviourally, not by reading the source.

**Cron worker — disabled.** `app/api/cron/automation-worker/route.ts:39`:
`if (process.env.AUTOMATION_WORKER_ENABLED !== "true") return "disabled";` → **503**.
Proven by test:

```
✓ is unavailable when the enable flag is absent — despite a valid secret
✓ is unavailable when the enable flag is anything but true
✓ refuses to run with a short secret rather than accepting a weak one
✓ rejects a wrong bearer token with 401 and runs nothing
✓ answers GET with 405 so a cron prober does not silently trigger work
```

**Graph — off.** `app/api/ai/chat/route.ts:23`:
`String(env.AI_FRONTDESK_GRAPH ?? "").toLowerCase() === "true"`. Anything else runs the
existing engine. Proven by test:

```
✓ is off by default and runs exactly one turn on the existing engine
✓ only 'true' enables the graph; other truthy-looking values do not
✓ when on, runs exactly one turn — on the graph — not two
✓ a customer never receives graph diagnostics
```

**12/12 passing.** Neither flag is set in any committed configuration, and this PR changes no
environment configuration. **No live customer-facing workflow is activated by merging this PR.**

---

## 9. Outstanding decisions for the Platform Owner

Four of the six previous decisions are now **built and tested**, and remain open only as
*acceptance* questions. Two remain genuinely open work.

| # | Decision | State | Why it still needs a human | My recommendation |
|---|---|---|---|---|
| **D1** | Defect 11 — atomic trigger projection (§3) | **implemented + tested**, not accepted | It is load-bearing for all automation; the concurrency proof runs in CI, not locally (§3.5.1) | **Accept**, noting the CI-only concurrency proof, or ask for the CAS variant (§3.7) |
| **D2** | The 3 pre-existing blockers | **documented**, untouched | Each needs an owner outside this branch | **Separate PRs**, per `PRE-EXISTING-BLOCKERS.md` |
| **D3** | `ws` high / `next` moderate | **proposal written**, no dependency changed | Approving a dependency change is a production decision | **Approve `ws` alone now; schedule `next`.** See `SECURITY-REMEDIATION-PROPOSAL.md` §6 |
| **D4** | Human browser walkthrough | **procedure written**, not executed | No person has clicked through; this sandbox has no browser | **Required before merge.** `OWNER-WALKTHROUGH.md` |
| **D5** | Audit-export rollback gate | **implemented + tested** (fail-closed, 24 tests) | It is a policy gate, so its strictness is an owner call | **Adopt as written.** See `ROLLBACK-GATE.md` |
| **D6** | Merge on human review rather than a green board | **open** | `mergeStateStatus: BLOCKED` | **Yes** — the reds are attributable; none is a new defect |

### 9.1 Where each state actually stands

Stated plainly, because "done" is ambiguous:

| Work item | Implemented | Tested | Human-accepted | Production-activated |
|---|---|---|---|---|
| D1 trigger projection | **yes** | **yes** — 42 tests | no | no |
| D2 blocker documentation | **yes** (documents) | n/a | no | no |
| D3 security proposal | **yes** (proposal only) | n/a — **no code** | no | no |
| D4 walkthrough | **yes** (procedure) | n/a — needs a human | **no** | no |
| D5 rollback gate | **yes** | **yes** — 24 tests | no | **no** — not wired into a runbook |
| Regression re-run | n/a | **yes** — §6 | no | no |

Note the D5 row: the gate is implemented and tested as a **library function**, but it is *not*
wired into a production rollback script. Wiring it in is part of activation, and activation is out
of scope here. A reviewer should not read "implemented" as "in force".

---

## 10. Platform Owner checklist

**Before merge**

- [ ] Read §3 and **explicitly accept or reject D1** (trigger projection). This is the one that
      matters. Pay attention to §3.5.1 — the concurrency claim is CI-only.
- [ ] Confirm you are content that `"Running"` can no longer be shown for a workflow that cannot
      fire (§3.4).
- [ ] Decide **D2** — separate PRs for the `TS2307`s, the 20 integration failures, and the audit
      advisories? Owners are named in `PRE-EXISTING-BLOCKERS.md`.
- [ ] Decide **D3** — `ws` only, both, or neither? `SECURITY-REMEDIATION-PROPOSAL.md` §6.
- [ ] Decide **D5** — adopt the fail-closed gate as written? `ROLLBACK-GATE.md`.
- [ ] Walk `OWNER-WALKTHROUGH.md` in a real browser. It covers:
      - Studio: all four panels (Section properties, Site JSON, Keyboard shortcuts, Live preview),
        per-section operations, save, conflict, version history, preview, publication, rollback;
      - Workflows: create, validate, edit the trigger, enable, refuse an invalid trigger,
        scheduling, execution history, retries, recovery, archive.
- [ ] Answer the three questions at the end of `OWNER-WALKTHROUGH.md` (badge honesty, stale
      triggers, invalid-JSON preservation).
- [ ] Confirm §8 — neither flag is set in any environment you control.
- [ ] Spot-check §4.3 additivity yourself:
      `grep -ciE '^DROP |^TRUNCATE|^DELETE FROM' prisma/migrations/2026120*/migration.sql` → **0**.

**Before deploying**

- [ ] Migrate **first**, deploy second (§4.4 — code-before-migrate is not safe).
- [ ] Wire `evaluateRollbackGate` into the rollback runbook **before** it is ever needed.
- [ ] Export `IntegrationAuditEvent` and `AutomationWorkflowRun` before any future rollback.
- [ ] Leave `AUTOMATION_WORKER_ENABLED` unset until you intend the scheduler live.
- [ ] Leave `AI_FRONTDESK_GRAPH` unset until you intend the graph live.
- [ ] After enabling the worker: confirm a real event produces one run and one step trace, and that
      a second worker pass does **not** duplicate it.
- [ ] After the first real enable, spot-check that every `ACTIVE` workflow has at least one enabled
      trigger row — that is the invariant D1 now enforces, and confirming it once in production is
      worth the query.

**Sign-off**

- [ ] D1 accepted ☐ / rejected ☐ — owner: ____________ date: ________
- [ ] D2 resolution: ______________________
- [ ] D3 resolution: ______________________
- [ ] D4 walkthrough completed by: ____________ date: ________
- [ ] D5 rollback gate adopted ☐ / modified ☐ / rejected ☐
- [ ] **PR #157 approved for merge** ☐ — owner: ____________ date: ________

---

## 11. What I did *not* do

Stated so it cannot be assumed:

- Did **not** merge, deploy, run a production migration, change any environment variable or
  provider configuration, or activate any workflow.
- Did **not** touch a test, a readiness register, a baseline fixture, or a security guardrail to
  turn a check green. The two code changes in this round fix defects in this branch's own work —
  `e396a3a` (missing offline fallbacks) and `8f93509` (trigger projection, rollback gate) — and
  leave the pre-existing failures exactly where they were.
- Did **not** change a production dependency. `package.json` and `package-lock.json` are
  byte-identical to base; the security work is a proposal, not a change.
- Did **not** fabricate a screenshot or describe served HTML as a human walkthrough. There is no
  browser in this sandbox, so there are no screenshots and the packet says so.
- Did **not** claim the concurrency guarantee is locally proven. It is not; §3.5.1 says which half
  was measured and which was not.
- Did **not** produce a screenshot, because there is no browser binary — captured harness markup
  instead and said so.
- Did **not** fix D2 or D3, because both belong to someone who owns that work.

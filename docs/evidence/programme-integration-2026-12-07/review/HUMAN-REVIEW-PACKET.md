# Human review packet — PR #157

**PR:** https://github.com/POWERBot-1/Jata-Aftercall/pull/157
**Source:** `arena/0e76ed7c-jata-aftercall` @ `e396a3a2d0111467388eafb0359ebb2606476561`
**Base:** `main` @ `ee59d95fb499136cb0a68640c9ac820b35b2aa4f` (unchanged; `origin/main` still equals it)
**State:** OPEN, unmerged, `mergeStateStatus: UNSTABLE`

> **This packet exists to be walked through by a person.** Nothing in it has been
> merged, deployed, or pointed at production. The two feature surfaces it describes
> ship **off**: the cron worker requires `AUTOMATION_WORKER_ENABLED=true` and the
> graph requires `AI_FRONTDESK_GRAPH=true`. Both defaults are proven by test, not by
> reading source (§8).

---

## 0. What changed since the last summary

| | |
|---|---|
| Previous HEAD | `a29daa5` |
| **Current HEAD** | **`e396a3a`** |
| Commits | 21 |
| Diff | 97 files, +28,472 / −37 |

`e396a3a` is **one code change**: six Prisma models I added had no offline fallback in
`lib/db.ts`. CI's `check-models` step found it. I had never run that check. Details in §4.4 —
it is a genuine defect in this branch, not a baseline artefact, and it is now fixed with the
pre-existing two failures left untouched.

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

### 3.2 Implementation

`syncTriggers()` — `lib/automation/service.ts:139`. It is called from **three** mutating paths:

| Caller | Line | Path |
|---|---|---|
| `createWorkflow` | 274 | create, incl. from template via the same helper |
| `updateWorkflow` | 353 | edit **and** enable/disable (toggle delegates here at :375) |
| `createFromTemplate` | 585 | template instantiation |

Shape of the fix: **delete-then-recreate** the workflow's own trigger rows inside the same
tenant, so an edit cannot leave a stale row behind:

```ts
const triggers = params.definition.nodes.filter((n) => n.kind.startsWith("trigger."));

await prisma.automationWorkflowTrigger.deleteMany({
  where: { businessId: params.businessId, workflowId: params.workflowId },
});

for (const trigger of triggers) {
  if (trigger.kind === "trigger.event") {
    const eventType = typeof trigger.parameters.eventType === "string"
      ? trigger.parameters.eventType : "";
    if (!eventType) continue;                       // an event trigger with no type is skipped
    await prisma.automationWorkflowTrigger.create({
      data: { businessId, workflowId, kind: "EVENT", eventType, isEnabled: params.enabled },
    });
  } else if (trigger.kind === "trigger.schedule") {
    const intervalMinutes = Number(trigger.parameters.intervalMinutes);
    if (!Number.isInteger(intervalMinutes) || intervalMinutes < 5) continue;   // mirrors validator
    await prisma.automationWorkflowTrigger.create({
      data: { businessId, workflowId, kind: "SCHEDULE", intervalMinutes, isEnabled: params.enabled },
    });
  }
  // trigger.manual needs no row: the run endpoint executes it directly.
}
```

Every row is written with `businessId` from the caller's **`TenantScope`**, never from the
request body, and `deleteMany` is scoped to that same tenant **and** that workflow.

`deleteWorkflow` (:391) is an **archive**, not a delete: it sets `isEnabled:false,
status:"ARCHIVED"` and explicitly disables the trigger rows. The dispatcher also filters on
workflow status, so this is belt and braces — but a trigger left enabled on an archived workflow
is exactly the stale row that makes a later *"why did nothing run?"* point at the wrong record.

### 3.3 Expected behaviour, precisely

| Trigger kind | Row written | `isEnabled` | Dispatcher consults it |
|---|---|---|---|
| `trigger.event` with `eventType` | `EVENT` + `eventType` | = workflow `enabled` | yes (`dispatcher.ts:68`, `kind='EVENT'`, `isEnabled:true`, then filters on workflow `isEnabled && status==='ACTIVE'`) |
| `trigger.event` **without** `eventType` | **none** (skipped) | — | no |
| `trigger.schedule` ≥ 5 min | `SCHEDULE` + `intervalMinutes` | = workflow `enabled` | yes (`dispatcher.ts:246`) |
| `trigger.schedule` < 5 min | **none** (skipped) | — | no |
| `trigger.manual` | **none** | — | not applicable — run endpoint executes directly |
| Workflow archived | rows kept, `isEnabled=false` | false | no |

### 3.4 Evidence

Ten cases in `tests/integration/workflow-authoring-journey.test.ts`, **10/10 passing** at
`e396a3a`. Five of them exist solely for this defect:

```
✓ creating an event workflow writes the trigger row the dispatcher queries
✓ editing the trigger type moves the trigger instead of leaving the old one behind
✓ disabling a workflow makes its trigger ineligible, and enabling restores it
✓ a schedule trigger gets a SCHEDULE row with its interval
✓ a manual trigger writes no row, because nothing schedules it
✓ archiving a workflow disables its trigger so the dispatcher cannot match it
✓ create → edit → enable → trigger → run, with the edited shape actually running
✓ a draft never fires, however many events arrive
✓ an invalid edit is refused and leaves the saved workflow untouched
✓ the same name cannot be used for two workflows in one tenant, but can in another
```

The end-to-end case is the one that would have caught the original bug: it creates, edits,
**enables**, then **emits a real event** and asserts the *edited* shape ran — not a hand-inserted
trigger row.

### 3.5 Failure modes that remain

I would rather list these than let a reviewer discover them:

1. **Not transactional.** `deleteMany` then `create` in a loop. A process death between them
   leaves the workflow with **zero** triggers — it silently stops firing. The workflow's own
   row is intact, so the UI still shows "Running". A review decision should be whether this
   warrants wrapping in `prisma.$transaction` (I did not, because the repo's other multi-write
   paths in this module are not transactional either, and changing that is a wider change than
   this fix). **Flagged for the owner.**
2. **No unique constraint backstop.** Two concurrent saves for one workflow can each delete then
   create, interleaving to duplicate or zero rows. The `@@unique` index on
   `[workflowId, kind, eventType, intervalMinutes]` catches *identical* duplicates with a
   constraint error, but cannot catch a delete/create interleave. Concurrency here is
   single-owner-in-a-form, so the practical exposure is low — but it is not zero.
3. **Skipped rows are silent.** An event trigger with a blank `eventType`, or a schedule under
   five minutes, produces no row and **no message** at save time. The validator is expected to
   have refused it earlier; if it ever does not, the owner gets a workflow that looks enabled
   and cannot fire. The validator is the authority here, so this is only a risk if the two
   drift — which is exactly defect 14's class of bug.
4. **Archived workflows keep their trigger rows** (disabled). Deliberate, for audit. A reviewer
   who expects "delete = gone" should know the rows remain.

### 3.6 The precise owner decision required

> **Approve that trigger rows are derived state, projected from the workflow definition at
> write time, and that the projection is adequate for launch at its current guarantees:**
> delete-then-recreate inside one tenant, called on create/edit/toggle/template/archive,
> **not** transactional, **not** concurrency-safe beyond the unique index, with silent skips
> for malformed triggers that the validator is trusted to have rejected.
>
> The alternative — making the dispatcher read trigger shape from `definitionJson` at query
> time — removes the derived state entirely, at the cost of a JSON predicate per poll. That is
> a design change, not a fix, and it is not what this PR does.

Two smaller decisions that follow from it:

- **Wrap `syncTriggers` in a transaction?** Cheap, and removes failure mode 1. Not done here
  because it changes a module-wide pattern; owner's call.
- **Log skipped triggers?** Cheap, and removes failure mode 3's silence. Not done, because the
  validator is meant to be the only gate and a second message risks contradicting it.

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

**They are outside this PR's scope to fix, and I did not touch them** — upgrading `next` across a
minor boundary is a change with its own regression surface and should not ride along in a
97-file integration PR. **Platform Owner decision:** a separate dependency-upgrade PR
(`next` ≥ 16.4.5, `ws` ≥ 8.22.3), before or after this one.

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

Re-measured at `a29daa5`; the `e396a3a` change (`lib/db.ts` only) was regression-checked at
**63/63** across four suites plus `tsc` unchanged at 2.

| Tier | Result | Command |
|---|---|---|
| **Targeted (new suites)** | **274 / 274 passed**, 22 files, exit 0 | 22 explicit paths — see §6.1 |
| **Unit** | **3,496 passed · 2 failed** (1,055 files) | `npx vitest run tests/unit --reporter=json` |
| **Integration** | **1,121 passed · 20 failed** (309 files) | `npx vitest run tests/integration --reporter=json` |
| **Security** | **397 / 397 passed** (40 files) | `npx vitest run tests/security` |
| **Typecheck** | **exactly 2 errors**, both pre-existing `TS2307` | `npx tsc --noEmit` |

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

Ordered by what blocks what.

| # | Decision | Why it needs a human | My recommendation |
|---|---|---|---|
| **D1** | **Accept defect 11 as fixed and adequate** — trigger rows derived at write time, not transactional, silent skips (§3.6) | It is the load-bearing mechanism for all automation, and its guarantees are weaker than "transactional" | **Accept**, and file a follow-up to wrap `syncTriggers` in `$transaction` |
| **D2** | **Are the 3 pre-existing blockers cleared, deferred, or waived?** — 2 `TS2307`, 2 autopilot fixtures, 24-item readiness register | Not this branch's; each needs an owner | **Separate PRs.** I deliberately did not touch them |
| **D3** | **Production `npm audit` findings** — `next` moderate, `ws` high | Real, live on `main`, outside this PR's scope | **Separate dependency PR**, before merge if possible |
| **D4** | **Human walkthrough executed?** (§1.2, §2.2) | No person has clicked through Studio or the workflow pages | **Required before merge.** I could not do it: no browser |
| **D5** | **Rollback: is the audit export mandatory?** (§4.5) | Rolling back destroys run/event/audit history | **Yes — make the export a hard gate on the runbook** |
| **D6** | **Merge on human review rather than a green board** | `mergeStateStatus: UNSTABLE` | **Yes.** The 16 reds are attributable and none is a new code defect after `e396a3a` |

---

## 10. Platform Owner checklist

**Before merge**

- [ ] Read §3 and **explicitly accept or reject D1** (trigger projection). This is the one that matters.
- [ ] Decide **D2** — separate PRs for the `TS2307`s, the two fixtures, the readiness register?
- [ ] Decide **D3** — dependency upgrade before or after this PR?
- [ ] Walk §1.2 steps 1–10 in a real browser (Studio: 4 panels, save, history, restore **conflict**, preview, publish, rollback).
- [ ] Walk §2.2 the trigger table in a real browser **and** with the SQL in §2.2 — confirm rows appear, move and disable.
- [ ] Confirm §2.3 step 9 (lease recovery) and step 10 (dead-letter) against a disposable database.
- [ ] Confirm **D5** — audit export is a hard gate on rollback.
- [ ] Confirm §8 — neither flag is set in any environment you control.
- [ ] Spot-check §4.3 additivity yourself: `grep -ciE '^DROP |^TRUNCATE|^DELETE FROM' prisma/migrations/2026120*/migration.sql` → **0**.

**Before deploying**

- [ ] Migrate **first**, deploy second (§4.4 — code-before-migrate is not safe).
- [ ] Export `IntegrationAuditEvent` and `AutomationWorkflowRun` before any future rollback.
- [ ] Leave `AUTOMATION_WORKER_ENABLED` unset until you intend the scheduler live.
- [ ] Leave `AI_FRONTDESK_GRAPH` unset until you intend the graph live.
- [ ] After enabling the worker: confirm a real event produces one run and one step trace, and that a second worker pass does **not** duplicate it.

**Sign-off**

- [ ] D1 accepted ☐ / rejected ☐  — owner: ____________  date: ________
- [ ] D2 resolution: ______________________
- [ ] D3 resolution: ______________________
- [ ] D4 walkthrough completed by: ____________  date: ________
- [ ] D5 rollback gate confirmed ☐
- [ ] **PR #157 approved for merge** ☐ — owner: ____________  date: ________

---

## 11. What I did *not* do

Stated so it cannot be assumed:

- Did **not** merge, deploy, run a production migration, change any environment variable or
  provider configuration, or activate any workflow.
- Did **not** touch a test, a readiness register, a baseline fixture, or a security guardrail to
  turn a check green. The one code change in this task (`e396a3a`) fixes a defect in this
  branch's own work and leaves the pre-existing failures exactly where they were.
- Did **not** produce a screenshot, because there is no browser binary — captured harness markup
  instead and said so.
- Did **not** fix D2 or D3, because both belong to someone who owns that work.

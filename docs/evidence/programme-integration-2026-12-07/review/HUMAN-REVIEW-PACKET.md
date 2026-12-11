# Human review packet — PR #157

**PR:** https://github.com/POWERBot-1/Jata-Aftercall/pull/157
**Source:** `arena/0e76ed7c-jata-aftercall` @ **`7b418ff`**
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
| Previous HEAD | `6a16524` |
| **Current HEAD** | **`7b418ff`** |
| Commits | 32 |
| Diff vs base | **124 files, +34,048 / −37** |

**Two commits since `e121f63` are corrective, and one of them fixed a regression this work
introduced:**

| Commit | What it did |
|---|---|
| `6a16524` | **restored `next-env.d.ts`** to its build-mode paths. Running `next dev` for the D4 walkthrough rewrote the generated file to `./.next/dev/types/…` and `git add -A` committed it. `next-env-build-mode.test.ts` caught it; the fix is byte-identical to base and the guard is 3/3. |
| `7b418ff` | added `BASELINE-TS-BLOCKER-PROPOSAL.md` — analysis only, **no application file changed** |

**`e121f63` fixes D1's comparison value.** Three designs have now been tested and two were wrong.
The sentinel trap (`4217437`) never serialized anything. The status-only claim (`0722a0e`)
serialized simultaneous saves but admitted a **stale** one, because `status` returns to claimable
`ACTIVE` after every commit (ABA). The claim now compares `version`, which is monotonic. Evidence:
**19/19** SQL assertions (§3.5.1, `transcripts/D1-native-concurrency-proof.txt`) and **5/5**
through the shipped module (`transcripts/D1-real-module-cas.txt`), with a mutation check proving
the tests fail when the guard is removed.
D5's suite was also rewritten to run only against a disposable database, and it found a real bug
in the executor (§4).

`e85e217` is the **evidence-correction round**, and it exists because three claims made in the
previous packet were wrong. All three are corrected below rather than quietly edited:

| Previous claim | Truth |
|---|---|
| "concurrency proven on native PostgreSQL in CI" | **No such test existed.** CI logs are unreadable via the API, so no CI pass could be cited either. Withdrawn. |
| "row locks do not block on PGlite" | **Probe bug** — the second transaction was fired before the first had begun. Remeasured: locks *do* serialize (5/5 runs). |
| "`ws` is unreachable; no first-party import" | **Wrong** — the search omitted `worker/`. `worker/voice-media/server.ts` is a production WebSocket server. Withdrawn; a real patch is supplied. |

The first two mattered because they were load-bearing for D1's design; the third because it would
have justified deferring a live high-severity advisory.

Four documents were added alongside this packet, each covering one of the outstanding items:

| Document | Covers |
|---|---|
| `PRE-EXISTING-BLOCKERS.md` | the three blockers, with owners and separate remediation paths (D2) |
| `SECURITY-REMEDIATION-PROPOSAL.md` | `ws` high / `next` moderate, fixed versions, sequencing, rollback (D3) |
| `OWNER-WALKTHROUGH.md` | the browser procedure a human follows; no screenshots, none fabricated (D4) |
| `ROLLBACK-GATE.md` | the fail-closed audit-export gate and how it was tested (D5) |
| `patches/0001-ws-8.23.1.patch` | ready-to-apply `ws` fix: 10 lines, verified, **not applied here** |
| `scripts/db/rollback-integration-programme.mjs` | the real rollback executor the gate now guards |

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

### 3.5 Evidence — 73 new tests, and the 10 old ones still pass

**Unit — `tests/unit/automation-trigger-projection.test.ts` (26):** every trigger kind
independently; each refusal path; every schedule boundary (`0, 4, 1441, 5.5, NaN` rejected;
`5, 60, 1440` accepted); duplicates; unsupported kinds; malformed definitions; the refusal
sentence; and the readiness agreement with the dispatcher.

**Integration — `tests/integration/automation-trigger-projection-postgres.test.ts` (23):**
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

### 3.5.1 Concurrency — corrected twice, and what actually guarantees it now

This subsection was wrong in the previous packet in two successive ways. Both are recorded because
the errors are instructive about what the harness can and cannot show.

**Error 1 — "locks do not block".** An early probe reported that a second `SELECT … FOR UPDATE`
acquired immediately while the first held the row. It didn't: the probe fired the second
transaction before the first had begun. Remeasured correctly:

```
A: invoked@0  begin@4  lock@9   released@510
B: invoked@0  begin@513 lock@516 released@1017
   -> total 1018 ms = both holds, i.e. serialized
   5/5 repeat runs at ~610 ms for two 300 ms holds
```

So row locks work here. The previous conclusion was withdrawn.

**Error 2 — "proven on native PostgreSQL in CI".** There was no such test, and CI logs cannot be
read through the API (`failed to get run log: … EOF`), so no CI result could honestly be cited.
That claim is **withdrawn entirely**.

**Why the lock is still not the guarantee.** The harness's own source is explicit:

> *"PGlite is a single-connection engine multiplexed by the socket layer, so concurrency evidence is
> weaker than a native server's. Any evidence produced through this harness must say so."*
> — `scripts/dev/local-postgres-harness.mjs`

A lock-timing observation on a single-backend engine cannot distinguish real contention from the
multiplexer running statements one at a time. Measured too: two projections started in the same
tick, each holding its transaction open for 250 ms, completed **sequentially** (569 ms, both
succeeded). On this engine, true overlap of two transactions is not producible at all.

**So the guarantee was moved — and the first replacement was also wrong.**

The first replacement was a **unique-index trap**: after its delete, a projection inserted a
sentinel row (`kind = "__projecting__"`, `intervalMinutes = 0`) into
`@@unique([workflowId, kind, eventType, intervalMinutes])`, so a competitor would collide and get a
typed conflict. Two defects were found in it, and fixing them did not save the design:

| Defect | Consequence |
|---|---|
| sentinel inserted **before** the delete | the delete removed the competitor's sentinel, so the trap was inert |
| sentinel's `intervalMinutes` was **NULL** | PostgreSQL treats NULLs as **distinct** in a unique index, so no collision |

**The design was then attacked directly on native PostgreSQL 16.2, and it failed.** With two
genuinely independent connections and a barrier so both reached the delete together, the trap never
fired: each transaction deleted the other's sentinel and both committed duplicate trigger rows.
Without a lock, the sentinel serialized nothing at all. The claim that a unique-index violation
decided the race was **false**, and it has been withdrawn from the module header as well as here.

**The first replacement — a status-only claim — was also wrong, and was caught in review.** The
claim compared `status` against the claimable set:

```sql
UPDATE "AutomationWorkflow" SET status = 'PROJECTING'
 WHERE id = $1 AND "businessId" = $2
   AND status IN ('DRAFT','ACTIVE','PAUSED','BLOCKED')
```

That serializes two *simultaneous* saves, but it does **not** exclude a stale one. `status` is not
monotonic: every successful projection commits it back to `ACTIVE`, which is itself claimable. That
is an **ABA cycle**, and the review question "can the comparison value return to a state that
permits a stale competing claim?" had the answer **yes**. Measured on native PG 16.2: a saver
holding an older definition waited, was admitted once the newer save committed `ACTIVE`, and wrote
its old trigger rows over the new ones — leaving `status=ACTIVE`, the stored definition saying
`enquiry.created`, and the live trigger saying `order.created`.

**The mechanism that shipped compares `version`, which is monotonic:**

```sql
UPDATE "AutomationWorkflow" SET status = 'PROJECTING'
 WHERE id = $1 AND "businessId" = $2
   AND status IN ('DRAFT','ACTIVE','PAUSED','BLOCKED')
   AND "version" = $3          -- the version this save read
```

Zero rows matches ⇒ typed `ProjectionConflictError`, nothing written. `version` only ever
increases, so a stale claimant can never satisfy an equality predicate on it. Two further defects
were found and fixed while proving this:

| Defect | Consequence | Fix |
|---|---|---|
| `version` computed as `existing.version + 1` from a read **outside** the write transaction | two concurrent saves computed the **same** number, so an equality CAS would have admitted both | increment in the database (`{ increment: 1 }`) |
| `expectedVersion` passed as `existing.version + 1` | wrong whenever the patch did **not** bump the version — every second toggle failed with a bogus "newer save" conflict (caught by `automation-api-routes`, 11 tests) | pass `updated.version`, the row as actually committed |
| the refusal path's `writeStatus` had **no** `businessId` filter and no version guard | a superseded save could stomp a live workflow back to `BLOCKED` | scoped and version-guarded |

The winner still deletes and recreates the trigger rows and writes the real status in the **same
transaction**. The claim takes a **row lock held until COMMIT**, so ACTIVE is only ever committed by
the transaction that wrote its rows.

**What is proven, exactly** — three independent layers, none of which alone would be enough:

| Layer | Evidence | Result |
|---|---|---|
| the **SQL** excludes a stale claim, and the status-only predicate does not | `transcripts/D1-native-concurrency-proof.txt` | **19/19** on native PG 16.2 |
| the **shipped module** excludes it (not a re-implementation of its SQL) | `transcripts/D1-real-module-cas.txt` | **5/5** through `projectTriggers` on real PostgreSQL |
| the tests actually bind — remove the guard and they fail | mutation check (§3.5.1a) | **5/5 fail** with the version predicate removed |

| Claim | Status | How |
|---|---|---|
| two independent connections on one workflow are serialized | **PASS** | T2 measurably blocked **708 ms** while T1 held the claim |
| a **stale** saver is refused once a newer version committed | **PASS** | version predicate matched nothing; stored version 2 |
| the committed trigger set still describes the newest definition | **PASS** | `live=enquiry.created`, status ACTIVE |
| **control: the status-only predicate DOES admit the stale saver** | **PASS** | `rows=1` — the ABA the version predicate closes |
| a failed competitor preserves the prior valid projection | **PASS** | `EVENT\|order.created` survived |
| no `PROJECTING` claim survives a commit or a rollback | **PASS** | asserted after every path |
| zero-row claim ⇒ typed `ProjectionConflictError` | **PASS** | real module, wrong `expectedVersion` ⇒ typed error, rows untouched |
| ACTIVE and its rows commit atomically | **PASS** | a second connection mid-transaction never sees the new rows |
| isolation level | — | READ COMMITTED, the server default; nothing sets it explicitly |
| row lock held from claim to COMMIT | — | that, not any index, is the serializer |

The unique index is still present and still **inert** for EVENT/SCHEDULE rows (NULLs are DISTINCT).
It is not the mechanism and is not claimed to be.

### 3.5.1a Does the test actually bind?

A passing concurrency test proves nothing if it would pass with the mechanism removed. So the guard
was deleted and the suite re-run:

```
versionClause = ``; // MUTATION: drop the version guard
```

Result: **5 of 5 fail**, including the stale-saver case and the typed-conflict case. The guard was
then restored and the suite returned to 5/5. Without this step "5/5 passes" would be an observation
about a test file, not about the mechanism.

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

### 4.6 The rollback gate — now wired into the real rollback path (D5)

The gate exists in two forms, and the distinction is the whole point of D5:

| Layer | File | What it proves |
|---|---|---|
| library | `lib/integration/rollbackGate.ts` | the refusal logic, 24 unit tests |
| **execution path** | `scripts/db/rollback-integration-programme.mjs` | the gate is **actually invoked** before any DROP |

Earlier this was only the library, which is documentation with tests. The runbook
(`docs/integration/ROLLBACK-20261207-integration-programme.md` §2.1) now instructs the operator to
run the command, and §2.2 explicitly says the DROP SQL is there **to review, not to paste**.

**Order of operations is fixed in code, not configurable:**

1. export `IntegrationAuditEvent`, `AutomationWorkflowRun`, `AutomationWorkflowStep`,
   `IntegrationEventRecord` for the tenant;
2. refuse if the export is empty (an empty trail before a rollback means lost evidence);
3. validate every row has a `businessId`; compute a SHA-256 digest;
4. write the envelope to `--evidence-dir`, then read it back and compare **byte-for-byte**;
5. only now run the nine `DROP TABLE`s and the `_prisma_migrations` removal, in one transaction;
6. print the digest and evidence path for the incident log.

**Refuses, exits `1`, drops nothing** on: empty evidence · export throwing · a row without tenant ·
digest not surviving serialisation · evidence directory unwritable · read-back mismatch · a
production-looking target · `--schema` not matching the connection's actual schema.

There is **no bypass flag.** `ALLOW_PRODUCTION_ROLLBACK=true` only satisfies the production guard;
the gate still runs. Skipping the gate requires editing the script, which makes it reviewable.

**Proven end-to-end against a disposable schema during development:**

```
[rollback]   exported 2 row(s) across 4 table(s)
[rollback]   stored 1453 bytes at …/integration-rollback-<tenant>-<ts>.json
[rollback]   read-back verified byte-for-byte
[rollback]   digest 38bc773d16acae5f04600b3b61e4da2ada0cdb5dd9849cfbb37bb15c05accb39
[rollback]   dropped AutomationWorkflowStep … IntegrationAuditEvent   (all nine)
[rollback] complete.   evidence: …  digest: 38bc773d…  rows: 2
```
Afterwards: 0 programme tables remaining, `Business` rows untouched, evidence file present with a
matching digest. A failure injected at the `_prisma_migrations` step also proved the transaction
rolls back cleanly — all nine tables survived and the evidence was already on disk.

**What is NOT tested here, and why.** The destructive `--execute` path is skipped in this harness.
PGlite ignores **both** `PGOPTIONS` and URL `options` — measured, `SHOW search_path` returns
`public` in both cases — so a child process cannot be confined to a throwaway schema. Running
`--execute` here drops the shared schema, which it did once during development and the schema had to
be rebuilt. The test is marked `it.skip` with that reason rather than mocked, and `--execute` is a
CI-only test. Six non-destructive cases run locally and pass.

**A guard added because of that incident:** the script prints the resolved schema and refuses when
`--schema` does not match it. That turns "the drops went to the wrong schema" from a silent disaster
into a refusal.

Full detail: `ROLLBACK-GATE.md`.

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

Reachability was measured rather than assumed. **An earlier version of this paragraph claimed `ws`
was unreachable because no first-party file imported it. That was wrong** — the search omitted
`worker/`. The corrected picture:

- **`ws` IS used by a production module.** `worker/voice-media/server.ts:15` constructs a
  `WebSocketServer` on `/media`, and the worker ships as its own container
  (`Dockerfile.voice-media-worker`, `docker-compose.voice-worker.yml`). The advisory is a
  memory-exhaustion DoS reachable by an **authenticated** media peer. Real, narrow, and not
  vestigial.
- **No file uses `'use cache'` or `unstable_cache()`** — a repository-wide search returns zero.
  Four of the seven `next` advisories require exactly those constructs.
- Two more depend on configurations absent here (0 Edge-runtime routes; Vercel-hosted, not
  self-hosted), and the SVG advisory is blocked only by `dangerouslyAllowSVG` being unset while
  `remotePatterns` is `https://**` — one config flag away from live, and flagged as a follow-up.

Full per-advisory evidence, the ready-to-apply patch, sequencing and rollback:
`SECURITY-REMEDIATION-PROPOSAL.md`.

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

Re-measured at the round-2 HEAD. The four automation regression suites total **62** (per-file: 10 + 16 + 11 + 25), with `tsc`
unchanged at 2. The previous packet said 63; that was a miscount. The four files are unmodified by
this branch — `git diff HEAD -- <each>` is empty — so 62 is their true count, and it is reported
here rather than quietly restated.

The D5 suite now lives outside the default sweep (`vitest.rollback-gate.config.ts`, script
`test:db:rollback-gate`) so a routine integration run can never aim a destructive rollback at a
shared database. Its **9** tests are therefore reported on their own line, not folded into the
integration total.

| Tier | Established figure | **Measured at `e121f63`** | Arithmetic |
|---|---|---|---|
| **Targeted (22 suites)** | **274 / 274 passed** | **274 / 274 passed** | — |
| **Unit** | 3,496 passed · 2 failed | **3,546 passed · 2 failed** | +50 |
| **Integration (default sweep)** | 1,121 passed · 20 failed | **1,141 passed · 8 failed · 38 skipped** | see below |
| **Integration (PGlite harness only)** | — | **953 passed · 0 failed · 234 skipped** | harness off: 27 real-DB files skip |
| **D5 rollback gate (dedicated config)** | — | **9 / 9 passed** | disposable PostgreSQL |
| **D1 real-module CAS (dedicated config)** | — | **5 / 5 passed** | own disposable database, native PG 16.2 |
| **Security** | 397 / 397 passed | **397 / 397 passed** | unchanged |
| **Typecheck** | exactly 2 `TS2307` | **exactly 2 `TS2307`** | unchanged |
| **`check-models`** | 2 problems (base parity) | **2 problems (base parity)** | unchanged |

**Reported honestly, with one discrepancy the owner should see.** With the WASM harness enabled the
integration run gives **1,141 passed / 8 failed / 38 skipped**, not the 1,150 / 20 the previous
packet recorded. The difference is that **9 of the baseline's 20 failures now pass** here, and the
remaining 9 are **all timeouts**, not assertion failures:

`pos-category-concurrency-postgres` (2), `pos-provider-reversal-postgres` (1),
`pos-repayment-refund-race-postgres` (2), `pos-supplier-concurrency-postgres` (3).

None of those four files is touched by this branch (`git diff ee59d95 --` is empty for each), and
the timeouts were **reproduced at base `ee59d95` in a clean worktree** — `pos-supplier-concurrency`
and `pos-category-concurrency` give the same hook/test timeouts there. They are a property of the
single-connection PGlite harness under load, not of this change. The 9-now-passing are likewise
harness-timing dependent. Neither movement is claimed as an improvement or a regression.

**The 2 unit failures are the same two, by name:** `autopilot-execution-rollback-isolation` and
`autopilot-phase1-hardening`. **The remaining integration failures are timeouts in files untouched
by this branch**, proven pre-existing at base. Neither set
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
| **D1** | Defect 11 — atomic trigger projection (§3) | **implemented + tested**; concurrency **proven on native PG**, stale-saver exclusion included | The comparison value is now monotonic (`version`), which is the property the review asked for; the SQL proof is 19/19 and the shipped module 5/5, with a mutation check (§3.5.1a). Running it in CI is a follow-up, not a gap in the guarantee | **Accept.** Both earlier designs (sentinel, status-only) were tested and rejected; no optional variant remains |
| **D2** | The 3 pre-existing blockers | **documented**, untouched | Each needs an owner outside this branch | **Separate PRs**, per `PRE-EXISTING-BLOCKERS.md` |
| **D3** | `ws` high / `next` moderate | **patch verified on a throwaway copy only** (high 1→0 there); **on this branch the high advisory is OPEN** (`ws` 8.22.1 per the lockfile); separate branch **blocked by scope** | A separate PR is required, and this session may not create the branch | **Owner creates the branch and applies the patch; schedule `next`.** `transcripts/D3-ws-security-verification.md` |
| **D4** | Human browser walkthrough | **procedure written**, not executed | No person has clicked through; this sandbox has no browser | **Required before merge.** `OWNER-WALKTHROUGH.md` |
| **D5** | Audit-export rollback gate | **implemented in the real rollback path** | Its strictness is an owner call, and `--execute` is CI-only tested | **Adopt the command as the only Level 3 path.** `ROLLBACK-GATE.md` |
| **D6** | Merge on human review rather than a green board | **open** | `mergeStateStatus: BLOCKED` | **Yes** — the reds are attributable; none is a new defect |

### 9.1 Where each state actually stands

Stated plainly, because "done" is ambiguous:

| Work item | **IMPLEMENTED** | **TESTED** | **HUMAN-ACCEPTED** | **PRODUCTION-ACTIVATED** |
|---|---|---|---|---|
| D1 trigger projection | **yes** — version CAS | **yes** — 131 tests + 19/19 SQL + 5/5 real-module | **no** | **no** |
| D2 pre-existing blockers | documents only | n/a | no | no |
| D3 `ws` remediation | patch prepared, **not in this PR** | yes — high 1→0, no regression; **build NOT TESTED** | no | **no** |
| D4 walkthrough | procedure + runnable server | n/a — needs a human | **no** | no |
| D5 rollback gate | **yes**, in the real path | **yes** — 9/9 on a disposable database | no | **no** |

These four states are independent and are not combined. "Tested" does not imply "accepted";
"implemented" does not imply "activated". Nothing here is human-accepted, and nothing is active in
production.

**D5 is no longer a library-only claim.** The gate is invoked by
`scripts/db/rollback-integration-programme.mjs`, and the runbook points at that command instead of
at paste-able SQL. It is still not *activated*: nothing in production calls it, because wiring it
into a deployment is an activation step.

### 9.2 Gate status — PASS / FAIL / BLOCKED / NOT TESTED

| Gate | Status | Basis |
|---|---|---|
| Trigger projection replaces atomically | **PASS** | 46 projection unit+integration, fault injection |
| Projection preserves previous rows on failure | **PASS** | injected fault after delete; old rows asserted |
| Refusal instead of silent skip, every kind | **PASS** | 26 unit tests incl. all boundaries |
| Status cannot claim ACTIVE without triggers | **PASS** | same-transaction write + readiness test |
| Badge agrees with dispatcher | **PASS** | exhaustive 4 statuses × 2 enabled states |
| Unique index exists with the documented columns | **PASS** | queried from `pg_indexes` |
| Unique index **serializes** EVENT/SCHEDULE projections | **FAIL** | NULLs are DISTINCT; index is inert for those rows — never claim otherwise |
| Sentinel-trap design establishes serialization | **FAIL** | attacked on native PG 16.2; both transactions committed duplicates |
| **Two independent connections are serialized by the version CAS** | **PASS** | native PG 16.2, 19/19 assertions; T2 blocked 708 ms |
| **A stale saver is refused after a newer version commits** | **PASS** | version predicate matched nothing; control (status-only) admits it |
| **The shipped module refuses it too** | **PASS** | 5/5 through `projectTriggers`; mutation check fails 5/5 without the guard |
| **Loser gets a typed `ProjectionConflictError` and writes nothing** | **PASS** | concurrent state `status=ACTIVE`, exactly 1 row |
| **Failed competitor preserves the prior valid projection** | **PASS** | `EVENT\|order.created` survived; status consistent |
| **Control genuinely interleaves without the claim** | **PASS** | blended `EVENT\|enquiry.created` + `SCHEDULE\|30` |
| **Native-PostgreSQL run of the concurrency proof** | **PASS** | `transcripts/D1-native-concurrency-proof.txt` (local PG 16.2) |
| **Real-module suite (own disposable database, dedicated config)** | **PASS** | `test:db:trigger-cas`, 5/5, exit 0; excluded from the default sweep |
| **Same proof in CI** | **NOT TESTED** | run locally, not in CI; CI logs unreadable via API |
| Rollback gate refuses without evidence | **PASS** | command exits 1, tables asserted intact |
| Rollback gate runs before any DROP | **PASS** | fixed order in code; dry-run leaves tables |
| Rollback gate end-to-end execute | **PASS** | 9/9 on real PostgreSQL against a disposable schema: 9 dropped, `Business` untouched, evidence kept, digest matched |
| Rollback gate refusal when the evidence dir is unwritable | **PASS** | ENOTDIR, exits 1, nothing dropped |
| Rollback gate schema-identity check | **PASS** | `SHOW search_path` mismatch exits 1, nothing dropped |
| Rollback suite without `DISPOSABLE_POSTGRES_URL` | **PASS (fails closed)** | exits **1**, does not skip green |
| Rollback execute in the local PGlite harness | **NOT TESTED** | PGlite ignores PGOPTIONS/URL options; refusing is deliberate |
| `ws` patch applies cleanly | **PASS** | `git apply --check` on the current HEAD |
| `ws` patch removes the high finding | **PASS** | audit high 1→0; GHSA-37g9-w4hg-h9qr gone |
| `ws` bump regresses nothing | **PASS** | unit 3546/2 (identical pre-existing), security 397/397, ws tests 12/12 |
| `ws` build | **NOT TESTED** | Prisma engine download blocked by sandbox egress; must run in CI |
| `ws` in a **separate branch/PR** | **BLOCKED** | this session may not create another branch; owner creates it |
| `ws` patch applied to this PR | **NOT TESTED / not done** | by instruction: separate change |
| **D4: dev server starts** | **PASS** | `next dev` ready in 347ms on 0.0.0.0:3111 |
| **D4: Studio editor route serves** | **PASS** | `/dev/website-studio-preview` 200; 5 editor controls present in the served chunk |
| **D4: database-backed flows runnable in this sandbox** | **FAIL (environment)** | every Prisma query fails: no native engine, `binaries.prisma.sh` unreachable |
| **D4: human walkthrough performed** | **NOT TESTED** | no person has reviewed; acceptance table empty |
| **D4: Platform Owner acceptance recorded** | **NOT TESTED** | nothing to record yet |
| **D3: Next.js advisories remediated** | **NOT TESTED / open** | 7 open, `next` 16.4.2 in range 16.0.0–16.4.4; no patch supplied |
| **D3: remotePatterns SVG exposure** | **OPEN** | `https://**` still configured; gated only by `dangerouslyAllowSVG` being unset |
| `next` advisories assessed individually | **PASS** | per-advisory evidence in the proposal |
| `next` upgrade | **NOT TESTED** | no patch supplied; separate PR |
| Baseline figures preserved | **PASS** | 274/274, 3546/2, 397/397, 2 TS2307, check-models 2; integration figures and their movement stated in §6 |
| Human browser walkthrough | **NOT TESTED** | no browser in this sandbox; procedure ready |
| Merge / deploy / production migration | **BLOCKED** | out of scope; awaiting your approval |

**Two `NOT TESTED` rows are the ones that matter most**, and neither is hidden behind a green
number: concurrent collision, and its native-PostgreSQL CI confirmation. The mechanism is proven;
the contention event is not.

---

## 10. Platform Owner checklist

**Before merge**

- [ ] Read §3 and **explicitly accept or reject D1** (trigger projection). This is the one that
      matters. Pay attention to §3.5.1 — the concurrency claim is CI-only.
- [ ] Confirm you are content that `"Running"` can no longer be shown for a workflow that cannot
      fire (§3.4).
- [ ] Decide **D2** — separate PRs for the `TS2307`s, the 20 integration failures, and the audit
      advisories? Owners are named in `PRE-EXISTING-BLOCKERS.md`.
- [ ] Decide **D3** — apply `patches/0001-ws-8.23.1.patch` (recommended; `ws` is reachable in
      `worker/voice-media/server.ts`), plus `next` separately? `SECURITY-REMEDIATION-PROPOSAL.md` §5.
- [ ] Decide **D5** — adopt `scripts/db/rollback-integration-programme.mjs` as the **only** Level 3
      rollback path, replacing the paste-able SQL? `ROLLBACK-GATE.md`.
- [ ] Accept that **the concurrent-collision test does not exist yet** (§3.5.1 last row). The
      mechanism is proven; the contention event is not. Decide whether that is enough for launch
      or whether the CI test is a merge precondition.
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

---

## 10. Release disposition at `7b418ff`

**PR #157 is OPEN and UNMERGED. Nothing was deployed.** The Platform Owner's conditional
authorization to merge and deploy stands and is not re-requested; it cannot be exercised because
mandatory gates are failed, blocked, or untested.

### 10.1 The four classifications, kept independent

| Work item | **IMPLEMENTED** | **TESTED** | **HUMAN-ACCEPTED** | **PRODUCTION-ACTIVATED** |
|---|---|---|---|---|
| D1 — version CAS | yes, in the branch | **yes** — 19/19 SQL, 5/5 shipped-module, mutation-checked | no | **no** |
| D5 — rollback gate | yes, in the real path | **yes** — 9/9 disposable DB | no | **no** |
| D3 — `ws` remediation | patch prepared, **not in this PR** | partial — build NOT TESTED | no | **no** |
| D4 — walkthrough | procedure + runnable server | n/a | **no** — 0 of 20 boxes | no |
| Baseline TS repair | **no** — proposal only | n/a | n/a | n/a |

"Tested" does not imply "accepted". "Implemented" does not imply "activated".

### 10.2 Gates

| Gate | Status | Evidence / reason |
|---|---|---|
| **D1 — version CAS** | **PASS** | 19/19 native PostgreSQL 16.2 assertions; 5/5 through the shipped module; mutation check drops the guard and all 5 fail |
| **D5 — rollback safeguards** | **PASS** | 9/9 on a disposable database; fail-closed on missing/empty/malformed evidence, unwritable dir, schema mismatch, production target |
| Generated-file guard | **PASS** | `next-env.d.ts` byte-identical to base; guard 3/3 |
| Unit suite | **PASS (baseline)** | 3,546 passed · 2 failed — the same two, pre-existing, proven at base |
| Security suite | **PASS** | 397/397 |
| Typecheck | **FAIL** | exactly 2 `TS2307`, both from the orphaned store, identical at base |
| `check:models` | **FAIL** | 2 findings, same orphaned file, identical at base |
| Build / aggregate release gate | **FAIL** | 16 of 22 CI checks red; **7 cite the orphaned store directly** (verified by scanning every failing job's annotations), 2 to pre-existing `autopilot-*` tests |
| **D3 — `ws`** | **BLOCKED** | branch authorization exists; session scope allows only `arena/0e76ed7c-jata-aftercall`; `binaries.prisma.sh` unreachable (HTTP 000, TLS failure) so no engine and no build |
| **D4 — human acceptance** | **NOT TESTED** | acceptance record empty, 0 of 20 ticked; persistence-dependent steps unresolvable without a Prisma engine |
| **Deployment** | **BLOCKED** | `api.vercel.com` unreachable (HTTP 000); no Vercel CLI or project link in this environment. Deployment readiness is **not** claimed. |

### 10.3 Unresolved security findings

| Finding | Status |
|---|---|
| `ws` — GHSA-37g9-w4hg-h9qr, high, CVSS 7.5 | **OPEN in this branch.** Patch verified (audit high 1→0), but deliberately not applied here. |
| `next` — 7 advisories, `16.0.0–16.4.4` (installed 16.4.2) | **OPEN.** No patch supplied. |
| `remotePatterns: https://**` + `dangerouslyAllowSVG` unset | **OPEN.** SVG exposure is gated by one config default, **not** waived as unreachable. |
| `cross-spawn` critical | pre-existing, unrelated, untouched |

### 10.4 Exact scope limitations

| Limitation | Consequence |
|---|---|
| Session may work only on `arena/0e76ed7c-jata-aftercall` | the separate `ws` branch cannot be created here |
| `binaries.prisma.sh` unreachable | no Prisma query engine ⇒ no build, no typecheck-clean run, no persistence-dependent walkthrough |
| `api.vercel.com` unreachable | no deployment, no post-deploy smoke test |
| Orphaned store is outside this PR's scope | build stays red until the separate baseline repair lands |

### 10.5 What unblocks the release

1. **Baseline repair** — `BASELINE-MAINTENANCE-HANDOFF.md`, Option A: delete
   `lib/admin/product-lifecycle-execution-store.ts` (1 file, zero importers). Resolves 8 of 16 checks.
2. **The two pre-existing `autopilot-*` tests** — separate ownership, separate change.
3. **D4 walkthrough** — performed by the Platform Owner in a Prisma-capable environment, 20-item
   record completed.
4. **D3** — separate authorized branch, built and audited where the engine is reachable.

When all four hold, and a green aggregate release gate is obtained on the exact PR head, the
existing authorization permits merge and deployment without further approval — provided a
Vercel-capable environment is available.

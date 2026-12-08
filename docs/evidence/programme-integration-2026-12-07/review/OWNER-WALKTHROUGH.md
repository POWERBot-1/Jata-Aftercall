# Owner walkthrough — browser procedure

**This document is a procedure for a human to follow. It is not evidence that the walkthrough
happened.**

No screenshots are included, and none will be fabricated. The sandbox that produced this PR has no
browser binary (`puppeteer-core` is installed but there is no Chrome or headless shell), so no
screenshot could be captured even if one were wanted. The served-markup captures in this directory
(`studio-harness-*.html`) prove the routes render the expected controls; they do **not** prove a
human used them, and this document does not claim otherwise.

The distinction that matters for the review:

| State | Status |
|---|---|
| Implemented | yes |
| Automated-tested | yes (figures in the main packet) |
| **Human-accepted** | **no — this procedure is how it becomes yes** |
| Production-activated | no |

---

## 0. Preconditions

```bash
# From the repository root, on branch arena/0e76ed7c-jata-aftercall
git log -1 --format='%H %s'          # expect b71f00b or later on this branch
npx next dev --webpack --port 3111 --hostname 0.0.0.0
```

Then open `http://localhost:3111`. Two flags must be **off** for the workflow half of this
walkthrough (they are off by default, and the walkthrough asserts that):

```bash
echo "${AUTOMATION_WORKER_ENABLED:-<unset>}"   # must be <unset> or anything but "true"
echo "${AI_FRONTDESK_GRAPH:-<unset>}"          # must be <unset> or anything but "true"
```

If either prints `true`, stop: the walkthrough is supposed to observe the disabled path.

**Record for each step:** pass / fail, the URL, and a one-line note. Where a step says "expect", a
mismatch is a finding and should be captured as one — including the exact text shown.

---

## Part A — Website Studio (the four editor panels)

This is the surface added by the programme. The panels are client-side state, so some controls only
exist after the page hydrates; if a control is missing, note whether the page had finished loading.

### A1. Open the editor

1. Sign in as a business owner.
2. Navigate to **Dashboard → Website Studio** for a business you own.
3. Expect: a canvas with a left rail (**Website sections**), a right rail (**Section properties**),
   and a toolbar carrying **Version history**, **Site JSON**, **Live preview**, **Keyboard
   shortcuts**, **Undo**, **Redo**.

**Expect to find, by name:** `Website sections`, `Section properties`, `Quick actions`,
`Version history`, `Site JSON`, `Live preview`, `Keyboard shortcuts`.

### A2. Panel 1 — Section properties

1. Select a section on the canvas.
2. Edit a field in **Section properties** (for example the heading text).
3. Expect: the canvas updates as you type; no save has happened yet.
4. Select a different section, then return to the first.
5. Expect: your unsaved edit is still there (it is client state, not yet persisted).

### A3. Panel 2 — Site JSON

1. Open **Site JSON**.
2. Expect: the current draft serialised as JSON, matching what the canvas shows.
3. Make a small valid edit and apply it.
4. Expect: the canvas reflects the change.
5. Now paste deliberately invalid JSON and apply.
6. Expect: a visible error, and **the previous draft is unchanged**. A silent revert, or an accept
   that corrupts the draft, is a finding.

### A4. Panel 3 — Keyboard shortcuts

1. Open **Keyboard shortcuts**.
2. Expect: a list of bindings.
3. Close it and exercise two of them — typically `Undo` and `Redo` after an edit.
4. Expect: undo reverts the last change; redo restores it; the shortcuts listed are the ones that
   actually work. A documented shortcut that does nothing is a finding.

### A5. Panel 4 — Live preview

1. Open **Live preview**.
2. Expect: a rendering of the current **unsaved** draft, not the published site.
3. Change a heading without saving; confirm the preview follows.
4. Close the preview; confirm the canvas is unchanged.

### A6. Per-section operations

1. With a section selected, use each of **Duplicate**, **Hide**, **Move up**, **Move down**,
   **Remove**.
2. Expect each to take effect on the canvas and to be reversible with **Undo**.
3. After removing the last section of a type, confirm the page still renders (no blank-screen state).

### A7. Save

1. Save the draft.
2. Expect: an explicit success indication, and a new version appearing in **Version history**.
3. Force a conflict if you can (two tabs, edit both, save in both).
4. Expect: the second save is refused with a conflict message, **not** a silent overwrite. The API
   returns `409 draft_version_conflict`; the UI should surface that as something a human can read.

### A8. Version history

1. Open **Version history**.
2. Expect: a chronological list, newest first, with timestamps.
3. Record the number of entries, then save again and reopen.
4. Expect: the count has increased by exactly one.

### A9. Publication

1. Publish the current draft.
2. Expect: the public site URL serves the published content.
3. Unpublish.
4. Expect: the public site is no longer served, and the draft is preserved.

### A10. Rollback (ties to D5)

1. Roll back to an earlier version.
2. Expect: a **new** version is created representing the rollback — the history is append-only, not
   rewritten.
3. Expect: the audit export gate runs before the rollback. If audit evidence cannot be generated,
   validated or preserved, **the rollback must refuse** and say why. See
   `ROLLBACK-GATE.md` for how to observe this.
4. Confirm the history now shows the rollback as its own entry.

---

## Part B — Workflow authoring (separate surface, separate walkthrough)

Do this after Part A; it exercises different code.

### B1. Create

1. **Dashboard → ERP → Workflows → New**.
2. Expect: the editor with **Add step**, a trigger node, and **Create workflow**.
3. Add a trigger plus at least one action step.

### B2. Validation

1. Try to create with **no trigger**.
2. Expect: refused, with a message naming the missing trigger (`TRIGGER_MISSING`).
3. Try two triggers.
4. Expect: refused (`TRIGGER_DUPLICATE`).
5. Save a valid workflow.
6. Expect: it appears in the list as **Draft**, not **Running**.

### B3. Editing and the trigger projection (defect 11)

This is the part the review most needs a human eye on.

1. Open the saved workflow and edit the trigger — for example, change an event trigger to a schedule
   trigger with a 30-minute interval.
2. Save.
3. Expect: the trigger type is replaced, not duplicated. (The projection deletes and re-creates in
   one transaction; a leftover old row is a finding.)
4. Enable the workflow.
5. Expect: the badge reads **Running**.
6. Now open the **Site JSON**-equivalent path for workflows — edit the definition to hold an invalid
   trigger (for example a schedule with `intervalMinutes: 1`) and save.
7. Expect: the save is **refused**, the previous trigger is intact, and the badge does **not** say
   Running. If the workflow reads Running but cannot fire, that is the exact defect this work fixes
   and it should be reported immediately.

### B4. Scheduling

1. With a schedule trigger at 30 minutes, enable the workflow.
2. Confirm the workflow's own detail page shows the schedule.
3. Without `AUTOMATION_WORKER_ENABLED=true`, hit the worker endpoint if exposed.
4. Expect: `503` with `disabled` — the worker refuses to run when the flag is off.

### B5. Execution history

1. Use **Run this workflow** / **Test run**.
2. Expect: a run appears in the history with a status, a timestamp and a correlation id.
3. Open the run.
4. Expect: step-level detail — which step ran, which failed if any.

### B6. Retries and recovery

1. Author a workflow whose action fails (for example an action with a required field left blank in a
   way the engine reports at runtime).
2. Run it.
3. Expect: the run records `FAILURE` with an `errorCode`, and the attempt number is visible.
4. Confirm the failure does **not** take down the workflow row: it stays editable and re-runnable.
5. Re-run after fixing.
6. Expect: a new run, `SUCCESS`, and the previous failed run still visible.

### B7. Archive

1. Archive a workflow.
2. Expect: the badge reads **Archived**, and it no longer fires.
3. Confirm its run history is still readable.

---

## What to send back

For each step: pass/fail, the URL, and a note for anything that differed from the expectation.
Screenshots are welcome from the human reviewer (the sandbox cannot produce them) — attach them
rather than describing them, so the packet records evidence rather than claims.

Three specific questions for the reviewer:

1. Did the badge ever read **Running** while the workflow could not fire? (§B3.7 — the whole point)
2. Did any trigger edit leave a stale trigger behind? (§B3.3)
3. Did invalid JSON in **Site JSON** leave the previous draft intact? (§A3.6)

A "yes" to the first two, or a "no" to the third, is a defect and should block acceptance.

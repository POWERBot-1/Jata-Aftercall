# Baseline TypeScript blocker — repair proposal

**Status: proposal only. NOT applied.** Authored from `6a16524`. Nothing in this document has been
committed to PR #157, and no unrelated application file has been modified.

---

## 1. The exact blocker

```
lib/admin/product-lifecycle-execution-store.ts(15,8): error TS2307:
  Cannot find module '@/lib/admin/product-lifecycle-execution-ledger'
lib/admin/product-lifecycle-execution-store.ts(16,39): error TS2307:
  Cannot find module '@/lib/admin/product-expiry-grace-observation'
```

| | |
|---|---|
| Missing module A | `lib/admin/product-lifecycle-execution-ledger.ts` |
| Missing module B | `lib/admin/product-expiry-grace-observation.ts` |
| Sole importer | `lib/admin/product-lifecycle-execution-store.ts` (lines 15 and 16) |
| Errors at base `ee59d95` | **exactly the same 2** (verified in a clean worktree) |
| Errors at HEAD `6a16524` | **exactly the same 2** |
| Touched by PR #157 | **no** |

## 2. Expected exports, derived from the call sites

These are not guesses — every signature below is read off how the importer uses it.

### From `product-lifecycle-execution-ledger`

| Symbol | Shape required by the importer |
|---|---|
| `lifecycleIdempotencyKey` | `(input: { product: string; businessId: string; subscriptionId: string; transitionKey: string }) => string` |
| `completeLifecycleTask` | `(task: LifecycleTask, token: string, now: Date) => { ok: boolean; task: LifecycleTask; event?: unknown }` |
| `failLifecycleTask` | `(task: LifecycleTask, token: string, input: { now?: Date; errorCode: string; retryable: boolean }) => { ok, task, event? }` |
| `moveLifecycleTaskToReview` | `(task: LifecycleTask, token: string, errorCode: string) => { ok, task, event? }` |
| `LifecycleTask` (type) | a task record carrying at least `id`, `state`, `leaseToken`, `attempts` |

### From `product-expiry-grace-observation`

| Symbol | Shape required |
|---|---|
| `LifecycleProduct` (type) | a product identifier union/string used in `TaskInput.product` |

## 3. Architecture assessment — accidental omission, and the feature is unfinished

Evidence that this was **not** a deliberate design and **not** another workstream's module:

1. **The base commit `ee59d95` ("Serialize lifecycle enqueue claim and run finalization") added
   only this one file** — 331 lines, nothing else. The commit that introduced the consumer never
   introduced the dependencies.
2. **The modules have never existed in this repository**, on any branch:
   `git log --all --diff-filter=A -- <paths>` returns nothing.
3. **Nothing imports the store.** A repository-wide scan for
   `@/lib/admin/product-lifecycle` finds no importer other than the file itself. It is an orphan:
   no route, lib, worker or component reaches it, directly or transitively.
4. **It also references three Prisma models that do not exist** —
   `productLifecycleExecutionRun`, `productLifecycleExecutionTask`,
   `productLifecycleExecutionEvent` — which `npm run check:models` already reports as 2 findings.
   So even with the two modules written, the file still would not compile or run.

**Conclusion:** `lib/admin/product-lifecycle-execution-store.ts` is an incomplete, unreachable,
partially-committed feature. It breaks `tsc` and therefore the build and every downstream CI job,
while contributing nothing to the running application.

## 4. Smallest correct repair — three options, ranked

### Option A (recommended): remove the orphan

Delete `lib/admin/product-lifecycle-execution-store.ts`.

| | |
|---|---|
| Files changed | **1** (deletion of 331 lines) |
| Behavioural impact | **none** — zero importers, so nothing can observe the change |
| Dependencies | none added or removed |
| Fixes | both `TS2307`, **and** both `check:models` findings |
| Test impact | no test references the file or its symbols (verified by grep) |
| Risk | **very low**. The only real cost is discarding code someone may intend to finish. |

The strongest argument for it: an unreachable file that cannot compile is not a feature, and keeping
it in the tree keeps CI red for everyone.

### Option B: stub the two modules to the derived signatures

Creates `ledger` and `expiry-grace-observation` with real types and minimal but honest
implementations (real idempotency-key derivation, real state transitions).

| | |
|---|---|
| Files changed | **2 new**, possibly 1 gate relaxed |
| Behavioural impact | none (still unreachable) |
| Fixes | the `TS2307`s only — **the Prisma models still do not exist**, so `check:models` stays red and the store remains non-functional |
| Risk | **medium**: writes plausible-looking logic that is untested and unreachable — the same trap as the sentinel design, in a different place |

This is the option to avoid unless the feature is about to be finished: it manufactures the
*appearance* of resolution while leaving the build red via `check:models`.

### Option C: finish the feature

Add the two modules **and** the three Prisma models, with migrations and tests. That is a feature
deliverable, not a repair — it would dwarf PR #157 and is plainly out of scope.

**Recommendation: Option A**, owned by whoever owns commit `ee59d95`. If the feature is wanted, it
should land on its own branch as Option C with the models and tests together.

## 5. Is this inside PR #157's authorized scope?

**No.** Three independent reasons:

1. The directive's own scope boundary: *"Do not silently expand PR #157 to absorb unrelated
   main-branch repairs… Stop before modifying unrelated application files unless the authorized
   scope explicitly permits the repair."* No such permission was given.
2. The defect is in a file **PR #157 does not touch**, introduced by a commit that is **not part of
   PR #157**.
3. §2 also forbids placeholder modules and any weakening of typechecking. Both remaining in-scope
   options would be exactly that.

**Therefore: not applied. Proposal only, awaiting ownership decision.**

## 6. What this means for the release gate

This single orphan file explains **7 of the 16** failing checks cite it directly (verified by scanning every
failing job's annotations); further jobs fail downstream of those. With it resolved — and with the 2 pre-existing
`autopilot-*` test failures addressed separately — the build and typecheck jobs become reachable.

It does **not** unblock D4: human acceptance is still absent, and persistence-dependent steps still
cannot run in this sandbox because the Prisma query engine cannot be downloaded.

## 7. Two pre-existing test failures, also not ours

`tests/unit/autopilot-phase1-hardening.test.ts` and
`tests/unit/autopilot-execution-rollback-isolation.test.ts` fail identically at base `ee59d95`
(`2 failed | 8 passed`), and neither file is touched by PR #157. They are the only 2 failing tests
remaining in `full-suite` after the `next-env.d.ts` fix. Separate ownership, separate change.

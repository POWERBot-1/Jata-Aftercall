# Baseline maintenance handoff — orphaned admin lifecycle store

**For:** the owner of commit `ee59d95` ("Serialize lifecycle enqueue claim and run finalization")
on `main`
**From:** PR #157 review work
**Status:** handoff only. **Nothing has been implemented.** PR #157 must not absorb this repair.

---

## Summary

One orphaned file on `main` breaks `tsc` and therefore the production build and every downstream CI
job. It is not reachable from the running application, nothing imports it, and it depends on two
modules that were never committed plus three Prisma models that do not exist.

**Proposed repair: delete one file.** 331 lines, zero importers, no dependency change.

---

## The defect

```
lib/admin/product-lifecycle-execution-store.ts(15,8): error TS2307:
  Cannot find module '@/lib/admin/product-lifecycle-execution-ledger'
lib/admin/product-lifecycle-execution-store.ts(16,39): error TS2307:
  Cannot find module '@/lib/admin/product-expiry-grace-observation'
```

Reproduces identically at base `ee59d95` and at PR #157 HEAD (verified in a clean worktree both
times; `tsc` reports exactly 2 errors in each).

## Evidence that this is an accidental omission, not a design

| Question | Answer | How it was established |
|---|---|---|
| When was the consumer added? | **In `ee59d95` itself — and that commit added nothing else** | `git show --stat ee59d95` → `1 file changed, 331 insertions(+)` |
| Did the dependencies ever exist? | **Never, on any branch** | `git log --all --diff-filter=A -- <both paths>` → empty |
| Is anything using the store? | **No.** Zero importers | repo-wide grep for `product-lifecycle-execution-store` and for `@/lib/admin/product-lifecycle` → only the file's own imports |
| Do its Prisma models exist? | **No** — all three are missing | `productLifecycleExecutionRun`, `…Task`, `…Event`; `npm run check:models` reports 2 findings naming this file |
| Are there tests for it? | **No** | grep for `lifecycleIdempotencyKey`, `completeLifecycleTask`, `LifecycleProduct` under `tests/` → none |

**Interpretation:** a feature was committed half-landed. The consumer exists; its collaborators, its
data model, and its tests do not. Because the file is unreachable, none of this is a runtime bug —
it is a build bug that holds everyone else's CI red.

## Required exports, derived from the call sites

Recorded so that whoever finishes the feature does not have to re-derive them. Every signature
below is read from how `product-lifecycle-execution-store.ts` actually calls them.

### `lib/admin/product-lifecycle-execution-ledger.ts`

| Symbol | Shape required |
|---|---|
| `lifecycleIdempotencyKey` | `(input: { product: string; businessId: string; subscriptionId: string; transitionKey: string }) => string` |
| `completeLifecycleTask` | `(task: LifecycleTask, token: string, now: Date) => { ok: boolean; task: LifecycleTask; event?: unknown }` |
| `failLifecycleTask` | `(task: LifecycleTask, token: string, input: { now?: Date; errorCode: string; retryable: boolean }) => { ok; task; event? }` |
| `moveLifecycleTaskToReview` | `(task: LifecycleTask, token: string, errorCode: string) => { ok; task; event? }` |
| `LifecycleTask` (type) | record with at least `id`, `state`, `leaseToken`, `attempts` |

### `lib/admin/product-expiry-grace-observation.ts`

| Symbol | Shape required |
|---|---|
| `LifecycleProduct` (type) | the product identifier used as `TaskInput.product` |

### Prisma models the store calls (all absent from `prisma/schema.prisma`)

`productLifecycleExecutionRun`, `productLifecycleExecutionTask`,
`productLifecycleExecutionEvent` — with fields implied by the store's queries (`state`,
`leaseToken`, `leaseUntil`, `maxAttempts`, `availableAt`, `idempotencyKey`, `runId`,
`transitionKey`).

## Repair options, ranked

### Option A — delete the orphan *(recommended)*

```
git rm lib/admin/product-lifecycle-execution-store.ts
```

| | |
|---|---|
| Files changed | **1** (deletion, 331 lines) |
| Behavioural impact | **none** — zero importers, so no code path can observe it |
| Dependencies | none added or removed |
| Fixes | both `TS2307` **and** both `check:models` findings |
| Test impact | none — no test references it |
| Risk | **very low** |
| Cost | discards code someone may have intended to finish (recoverable from git history) |

### Option B — stub the two modules

**Not recommended.** It resolves the two `TS2307`s while leaving the file non-functional (the Prisma
models are still absent, so `check:models` stays red), and it writes unreachable untested logic that
*looks* correct. That is the failure mode this review has already had to correct once elsewhere.

### Option C — finish the feature

Add the two modules **and** the three models **and** migrations **and** tests. This is a feature
deliverable, not a repair, and should not be bundled with a CI unblock.

## Verification the repair author should run

```bash
npx tsc --noEmit -p tsconfig.json      # expect 0 errors (currently 2)
npm run check:models                   # expect 0 findings (currently 2)
npm run build                          # expect success (currently fails on the above)
grep -rn "product-lifecycle-execution-store" --include=*.ts --include=*.tsx .  \
  | grep -v node_modules               # expect no references after deletion
```

## What this does and does not unblock

**Unblocks:** the `tsc`/build jobs. Of the 16 failing checks, **7 cite the missing modules
directly** — verified by scanning every failing job's annotations on `ca15c5e`:

| # | Check (cites TS2307 directly) |
|---|---|
| 1 | `Static (install, generate, lint, typecheck, audit)` |
| 2 | `Production build path on PostgreSQL 18` |
| 3 | `Schema reconciliation proposal closes the drift` |
| 4 | `Voice readiness, webhook, pipeline and media worker tests` |
| 5 | `Exact candidate applies on disposable PostgreSQL 18` |
| 6 | `Real-Chrome six-viewport capture on a disposable database` |
| 7 | `capture` |

The other **8 failures are downstream or independently caused**, and this repair fixes only the
part of them that flows from the build:

| Check | Relationship to this repair |
|---|---|
| `Release gate (aggregate)` | aggregates the above — becomes passable once they do |
| `Schema, types, unit suite, build` | build-gated; also carries the two `autopilot-*` test failures |
| `Prisma, tenant tests, typecheck and production build` | build-gated; **also** carries an unrelated `ENTITLEMENT_REQUIRED` assertion |
| `Migrations + schema on PostgreSQL 18` | same `ENTITLEMENT_REQUIRED` assertion |
| `full-suite` | **independent**: 4 failing suites, 2 failing tests, both pre-existing |
| `Journey against a real database`, `D2 — build, audit and controls`, `programme-completeness` | gated on the build / repo-wide acceptance |

**Be precise about the payoff:** deleting the orphan does not turn 16 red checks green by itself.
It removes the build blocker that **7 checks name directly** and that the aggregate gate depends on;
the remaining failures need their own fixes — the two pre-existing `autopilot-*` tests, the
`ENTITLEMENT_REQUIRED` assertion, and the repo-wide programme-acceptance requirement.

**Also does not unblock:** D4 human acceptance, which needs a person in a Prisma-capable
environment, and deployment, which needs a Vercel-capable environment.

## Why this is not in PR #157

1. The file is untouched by PR #157 and was introduced by a commit that is not part of it.
2. The directive governing that PR forbids absorbing unrelated main-branch repairs without explicit
   permission.
3. It also forbids placeholder modules and weakening typechecking — which is what the in-scope
   options reduce to.

PR #157 therefore carries this document and no code change for it.


---

## Appendix — a local-state discrepancy found while preparing this handoff

Recorded because it affected earlier local measurements, and because a claim is only as good as the
state it was measured in.

`node_modules` is gitignored, so it can drift from the committed lockfile. During earlier D3
verification the workspace installed `ws@8.23.1` (the patched version) to check the advisory
disappearance, and **the patched package remained installed afterwards**. The committed
`package-lock.json` on PR #157 pins **`ws@8.22.1`**, which is the affected version.

| Source | `ws` version | Advisory |
|---|---|---|
| committed `package-lock.json` (the PR's real content) | **8.22.1** | **high present** |
| `node_modules` before this check | 8.23.1 (leftover from D3 verification) | absent |
| `node_modules` after restoring to the lockfile | **8.22.1** | **high present** |

**Consequence, stated plainly:** any *local* `npm audit` run since the D3 patch work would have
reported the high advisory as already resolved, when on this branch it is not. The PR itself was
never wrong — `package.json` and `package-lock.json` show only two added test scripts and no
dependency change, and an audit against the lockfile has always reported `high: 1`. But the
discrepancy is exactly the kind of thing that turns an honest report into a false one, so it is
recorded here rather than quietly corrected.

Local `node_modules` has been restored to `ws@8.22.1` so that further local measurements match the
committed truth. The correct statement for PR #157 is:

> **`ws` 8.22.1 is installed per the lockfile and the high advisory GHSA-37g9-w4hg-h9qr is OPEN on
> this branch.** The remediation is verified but deliberately lives outside this PR.

---

## Checklist for the baseline owner

To close this handoff, the baseline-maintenance workstream should provide:

| # | Deliverable | Evidence |
|---|---|---|
| 1 | Decision recorded: Option A (delete the orphan) or Option C (finish the feature) | a commit message or PR description stating which, and why |
| 2 | If Option A: the deletion, on a branch **other than** `arena/0e76ed7c-jata-aftercall` | `git diff --stat` showing 1 file, 331 deletions |
| 3 | `npx tsc --noEmit -p tsconfig.json` → **0 errors** (currently 2) | pasted output |
| 4 | `npm run check:models` → **0 findings** (currently 2) | pasted output |
| 5 | `npm run build` → **success** (currently fails on the above) | pasted output, and which Node/engine versions |
| 6 | Confirmation that no other code references the deleted file | remainder of the repo-wide grep |
| 7 | If Option C: the three Prisma models, a migration, and tests | migration filename and test names |

Once items 3–5 are green on `main`, PR #157's build-related failures can be re-measured. Note that
`full-suite` will still show **2 failing tests** from
`tests/unit/autopilot-phase1-hardening.test.ts` and
`tests/unit/autopilot-execution-rollback-isolation.test.ts` — a separate, pre-existing defect that
this handoff does not cover.

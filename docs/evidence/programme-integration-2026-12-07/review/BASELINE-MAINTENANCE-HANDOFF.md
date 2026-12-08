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

**Unblocks:** the `tsc`/build jobs — this one file is cited directly in **7 of the 16** failing
checks in PR #157's CI, verified by scanning every failing job's annotations:
`Schema reconciliation proposal closes the drift`, `Production build path on PostgreSQL 18`,
`Real-Chrome six-viewport capture`, `Static (install, generate, lint, typecheck, audit)`, `capture`,
`Exact candidate applies on disposable PostgreSQL 18`, `Voice readiness, webhook, pipeline and media
worker tests`. Further jobs fail downstream of those.

**Does not unblock:** two separate pre-existing test failures,
`tests/unit/autopilot-phase1-hardening.test.ts` and
`tests/unit/autopilot-execution-rollback-isolation.test.ts`, which fail identically at base
`ee59d95` (`2 failed | 8 passed`) and are the only 2 failing tests left in `full-suite`. Separate
ownership.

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

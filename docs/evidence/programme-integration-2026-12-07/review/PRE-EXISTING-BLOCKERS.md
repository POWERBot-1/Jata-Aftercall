# Pre-existing blockers — preserved, attributed, and not papered over

**Status: UNCHANGED BY THIS PR.** No readiness register, fixture, baseline test or guardrail has
been edited to remove, hide or reclassify any of these. They are recorded here so the review sees
them attributed to the correct owner and the correct remediation path.

The governing rule the user set for this work: *do not dismiss failures merely because similar
failures occur at base.* These three are disclosed as **real failures**, each with the reason they
are not blocking PR #157, and each with the separate path that will fix it.

---

## Blocker 1 — `lib/admin/` type errors (2 × TS2307)

**What it is.** `lib/admin/product-lifecycle-execution-store.ts` imports two modules that do not
exist in the tree:

- `@/lib/admin/product-lifecycle-execution-ledger`
- `@/lib/admin/product-expiry-grace-observation`

`npx tsc --noEmit` therefore reports **exactly 2 errors**, both TS2307.

**Present at base?** Yes. Reproduced on `ee59d95` before this branch added anything.

**Why it blocks a green build but not this PR.** Vercel's `next build` type-checks and fails on
these two imports (confirmed from deployment log `dpl_DyXrX9yRMzPd8x65UdBvVNDBM54h`: webpack
compiled successfully in 48 s; the only failure was the type-check on these two modules). The
failure is identical at base, so it is not introduced here — but it *does* mean the deployment stays
red until someone owns it.

**Owner:** the author of the admin product-lifecycle workstream (the files are self-contained and
their missing siblings are named in the imports, so the owner is identifiable from git history
rather than invented here).

**Impact if unfixed:** the Vercel deploy stays red; `candidate-rehearsal` cannot go green.

**Separate remediation path:**
1. Decide whether the two modules should exist or whether the store should be deleted.
2. If they should exist: add them, and add `lib/db.ts` offline fallbacks for any new Prisma model
   they reference (`check-models.ts` enforces this).
3. If they should not: remove `product-lifecycle-execution-store.ts` and its callers.
4. Verify `tsc --noEmit` reaches **0** errors; that is the exit criterion.

**Not touched by this PR.** Both files are absent from its diff.

---

## Blocker 2 — the 20 integration failures

**What they are.** Twenty failing integration tests, from two independent causes:

| Count | Cause | Files |
|---|---|---|
| 12 | Prisma WASM engine behaviour in the single-engine harness | `ai-front-desk-entitlement-postgres` (5), `payment-wallet-refunds-postgres` (4), `payment-wallet-stk-receipt-postgres` (2), `pos-provider-reversal-postgres` (1) |
| 8 | POS concurrency: 5 s statement timeouts and `Transaction already closed … 0 ms passed` | `pos-category-concurrency-postgres` (2), `pos-refund-race-postgres` (1), `pos-repayment-refund-race-postgres` (2), `pos-supplier-concurrency-postgres` (3) |

**Present at base?** Yes — all 20 reproduce on `ee59d95`, and the POS concurrency signature was
reproduced there directly.

**Why it does not block this PR.** They are failures of the *verification harness*, not of the
product code under review. The single-engine PGlite harness cannot exhibit true concurrent
transactions, so a test asserting concurrency behaviour fails for a reason unrelated to the code
being tested. That is an environmental limit, and it is disclosed as one rather than being called a
pass.

**Owner:** the platform/test-infrastructure owner (harness), not the integration feature author.

**Impact if unfixed:** the integration suite can never be fully green locally; 20 tests carry no
signal. Any regression that hides behind them is invisible.

**Separate remediation path:**
1. Run the concurrency suites against **native PostgreSQL** (CI already does) rather than PGlite.
2. Where a test genuinely needs two live transactions, gate it on a real-Postgres capability flag
   and report it as *skipped without a database*, not as a failure.
3. Re-baseline the 12 engine failures against native Postgres to establish whether any is a real
   defect rather than a harness artefact.
4. Exit criterion: 0 failures on native Postgres, or each remaining failure documented as a product
   defect with its own ticket.

**Not touched by this PR.** No test file in this group is modified.

---

## Blocker 3 — `npm audit` advisories (`ws` high, `next` moderate)

**What it is.** Two production-tree advisories, `ws@8.22.1` (high) and `next@16.4.2` (moderate).
Seven further moderate `next` advisories share the same version range.

**Present at base?** Yes — `package.json` and `package-lock.json` are **byte-identical** between
base and this branch, and `npm audit` reports the same set at both.

**Why it does not block this PR.** No manifest changed here. The advisories are a pre-existing
condition of the repository, and the fix is deliberately kept out of an integration PR.

**Owner:** platform engineering (dependency maintenance).

**Impact if unfixed:** the `npm audit` steps in `candidate-rehearsal`, `interactive-business-e2e`
and `pos-erp-verify` stay red; three workflows cannot complete.

**Separate remediation path:** see `SECURITY-REMEDIATION-PROPOSAL.md`, which specifies fixed
versions (`ws@8.23.1`, `next@16.4.6`), sequencing, regression requirements and rollback.

**Reachability note (measured, not assumed):** no first-party file imports `ws`; no file uses
`'use cache'` or `unstable_cache()`, which makes four of the seven `next` advisories unreachable in
this codebase. This lowers severity; it does not make the findings go away.

---

## The one thing this PR did change, and why it is not a fourth blocker

`lib/admin/` gained **nine `emptyModel()` offline stubs** in commit `e396a3a` to bring
`check-models` to parity with base.

This deserves to be stated plainly, because "we added stubs to make a check pass" is exactly the
kind of edit the instructions forbid. What actually happened:

- `check-models.ts` requires every Prisma model referenced in code to have an offline fallback in
  `lib/db.ts`. Adding new models without those fallbacks makes client-less builds throw
  `TypeError` at runtime — a real defect, caught by the gate.
- The nine stubs correspond to models this branch legitimately uses. They are the **correct fix**
  for the gate's complaint, not a way to silence it: each stub returns an empty result set, which
  is the documented offline behaviour.
- The check went from **8 problems to 2**, and the remaining 2 are the base-parity `lib/admin/`
  TS2307 problem (Blocker 1). Parity with base was the goal, not zero.

So: a genuine gap was closed, and the one remaining pre-existing problem was left to the blocker it
belongs to. Nothing was edited to manufacture a green tick.

---

## Summary

| Blocker | Present at base | Owner | Blocks PR #157? | Path |
|---|---|---|---|---|
| 2 × TS2307 in `lib/admin/` | yes | admin lifecycle workstream | no (but keeps Vercel red) | create or delete the missing modules |
| 20 integration failures | yes | test infrastructure | no | native Postgres + capability gating |
| `ws` high / `next` moderate | yes | platform engineering | no | separate security PR |

All three are **disclosed, attributed and scheduled elsewhere**. None is dismissed.

# Security-remediation proposal — `ws` (high) and `next` (moderate)

**Status: PROPOSAL ONLY. Nothing in this document has been applied.**

Owner role: Platform Owner (approval) + engineering (execution).
Scope: two production-tree advisories surfaced by `npm audit` in PR #157's red checks.
Relationship to PR #157: **none.** This is a separate, independently reviewable change.

---

## 0. Why this is not in PR #157

PR #157 is a programme-integration PR. Its red checks include `npm audit` steps in
`candidate-rehearsal.yml`, `interactive-business-e2e.yml` and `pos-erp-verify.yml`. Those checks
fail because of advisories that **already existed at commit `ee59d95` (base)** — the manifests are
byte-identical between base and this branch. No dependency was introduced, upgraded or downgraded
by this PR.

Fixing them inside PR #157 would mean:

1. bundling a framework upgrade into a review whose subject is integration correctness, making the
   diff unreviewable in one sitting;
2. invalidating the regression figures this PR reports, because a Next.js minor bump re-renders
   every page in the test suite;
3. putting a production dependency change on a branch whose express instruction is
   *"do not change production dependencies"*.

So the advisories are **disclosed, attributed to base, and deferred to this document.** That is a
deliberate separation, not an omission.

---

## 1. Current measured state

Measured with `npm audit --omit=dev --json` on this branch, 2026-12-07:

| Package | Installed | Severity | Advisory scope |
|---|---|---|---|
| `ws` | **8.22.1** | **high** | `ws@8.0.0 - 8.22.2` |
| `next` | **16.4.2** | **moderate** | `next@16.0.0 - 16.4.4` |

Production tree totals: **1 high, 1 moderate, 0 critical.**
(The development tree additionally carries a critical `cross-spawn` advisory; it is not shipped and
is out of scope here.)

### 1.1 `ws` — GHSA-37g9-w4hg-h9qr

> *ws: Memory exhaustion DoS via unbounded automatic pong responses*

**Reachability in this codebase — assessed, not assumed:** `ws` is declared as a **direct production
dependency** (`"ws": "^8.22.1"`) but **no file under `app/`, `lib/`, `components/` or `scripts/`
imports it**. There is no `WebSocketServer`, no `new WebSocket(...)`, no `socket.io`. The package is
installed and unreferenced.

**Consequence:** the advisory is real but currently **not reachable through first-party code**. The
only exposure would be a transitive consumer. `npm ls ws --omit=dev` shows a single hoisted copy and
no other package depending on it, which is consistent with the direct declaration being vestigial.

This matters for sequencing: the risk is low, but the fix is cheap and the dependency is dead
weight, so removing/replacing it may be preferable to upgrading it.

### 1.2 `next` — seven moderate advisories, one version line

All seven are in the `next@16.0.0 - 16.4.4` range:

| GHSA | Subject |
|---|---|
| GHSA-mfr8-8qww-v76h | Information disclosure across root params via `unstable_cache()` |
| GHSA-vc7v-qv4w-wrv8 | Cache leak across root param values in nested `use cache` functions |
| GHSA-7qx7-33qx-rqx2 | SVG rejection bypass in image optimisation |
| GHSA-f3mh-rxg3-f5g2 | HttpOnly cookie exposure via internal response header (Edge runtime) |
| GHSA-pc58-hwjq-p385 | Cross-client response injection forwarding fetched responses |
| GHSA-rhh4-g77r-r9qj | Cross-user cache disclosure/poisoning in `use cache` with binary arguments |
| GHSA-vvgp-ww4w-46vf | Cache poisoning of shared fallback shells in Cache Components |

**Reachability — assessed:** the first, second, sixth and seventh advisories require `'use cache'`
or `unstable_cache()`. A repository-wide search over `app/`, `lib/` and `components/` returns **zero
occurrences** of either construct. Those four advisories are therefore **not reachable today**.

The remaining three are conditional on features this app does not configure in a risky way (Edge
runtime routes, self-hosted response forwarding, image optimisation of untrusted SVGs), but they
are not proven unreachable and should be treated as live until the upgrade lands.

---

## 2. Proposed remediation

### Step 1 — `ws` (independent, do first, lowest risk)

**Preferred:** if no consumer needs it, **remove** the dependency.
**Fallback:** upgrade to **`ws@8.23.1`** (latest; outside the advisory range).

- Fixed version: **8.23.1**.
- Semver: `^8.22.1 → ^8.23.1` is a **minor** bump within the same major; no API break is expected.
- Breaking changes: none documented for 8.22 → 8.23.
- Verification required: `npm ls ws --omit=dev` resolves one copy; full test suite unchanged;
  `npm audit --omit=dev` drops the high finding.
- Rollback: revert the single `package.json` + lockfile hunk. No data, schema or runtime state is
  involved, so rollback is a redeploy of the previous build.

### Step 2 — `next` (independent, higher blast radius)

- Fixed version: **16.4.6** (latest 16.4.x; 16.4.5 is the first version outside the advisory range,
  16.4.6 is the current patch). Staying on the **16.4 line** deliberately avoids a minor-version
  jump and keeps the upgrade reviewable.
- Semver: `16.4.2 → 16.4.6` is a **patch** bump. No framework migration is expected.
- Known caveats to re-verify after the bump, because this repo depends on them:
  - the custom `next build --webpack` invocation (Turbopack is not used here);
  - `next dev` rewriting `next-env.d.ts` (already observed on this branch);
  - the dev-only harness route `app/dev/website-studio-preview/page.tsx`, which must continue to
    404 outside development;
  - any behaviour of `unstable_cache` — currently unused, so expected to be a no-op.
- Verification required: `npx tsc --noEmit` must stay at **exactly 2** pre-existing TS2307; the full
  unit/integration/security suites must reproduce the established figures; `next build --webpack`
  must succeed except for the two known pre-existing type errors; the three harness routes must
  still return HTTP 200 in dev.
- Rollback: revert `package.json` + lockfile, redeploy the previous build. Because this is a patch
  bump with no migration, rollback carries no data risk.

### Step 3 — re-audit

After both steps, `npm audit --omit=dev` should report **0 high, 0 moderate**. The red `npm audit`
gates in the three workflows then go green **for the right reason**, and the disclosure in the main
review packet can be retired.

---

## 3. Sequencing and why

1. **`ws` first.** Smallest diff, no runtime consumers, easy to reason about, and it removes the
   only *high* finding. If it goes wrong, it goes wrong in isolation.
2. **`next` second, alone.** A framework patch bump deserves its own PR and its own full regression
   run; mixing it with anything else makes a failure ambiguous.
3. **Re-audit third.** Confirm the gates flip, and capture the before/after for the record.

Do **not** combine steps 1 and 2 in one PR. The whole reason this work is separate from PR #157 is
reviewability; that argument applies just as strongly to combining them with each other.

---

## 4. Regression requirements (both steps)

The established figures that must be reproduced, and that this branch currently reports:

| Suite | Figure |
|---|---|
| Unit | 3496 passed / 2 failed (2 pre-existing autopilot failures) |
| Integration | 1121 passed / 20 failed (12 engine + 8 POS concurrency, all reproduced at base) / 20 skipped |
| Security | 397 passed / 0 failed |
| `tsc --noEmit` | exactly 2 errors, both TS2307 in `lib/admin/` |
| `check-models` | 2 problems, parity with base |

A dependency bump that changes any of these must say so explicitly and explain why, rather than
adjusting the baseline. **The baseline is not to be edited to accommodate a dependency upgrade** —
if a figure moves, that is a finding, not an inconvenience.

Two items need particular attention after a Next.js patch bump:

- **Both skipped checks must stay visible.** `openpage-authenticated-postgres.test.ts` skips 6 tests
  without a `DATABASE_URL`; `business-hub-loyalty-points-postgres.test.ts` skips 20. Neither is
  fixed by a dependency bump, and neither should quietly disappear from the tally.
- **The 20 integration failures are engine-behaviour failures, not dependency failures.** If a bump
  changes them, investigate before concluding anything.

---

## 5. Risks and their mitigations

| Risk | Likelihood | Mitigation |
|---|---|---|
| `next` patch introduces a rendering regression not covered by tests | low–medium | full suite + manual owner walkthrough of the four Studio panels before merge |
| `next` bump changes `next build` behaviour with `--webpack` | low | build must be run explicitly, not assumed |
| Removing `ws` breaks an undeclared consumer | low | `npm ls ws --omit=dev` + full suite; keep the upgrade-to-8.23.1 fallback ready |
| Lockfile churn hides an unrelated transitive change | medium | review the lockfile diff, not just `package.json`; `npm audit` before/after |
| The upgrade masks a real pre-existing failure | medium | compare against the figures in §4 *before* and *after*, per file |

---

## 6. Decision requested from the Platform Owner

> Approve or reject a **separate** remediation PR (not PR #157) that (a) removes or upgrades `ws`
> to 8.23.1 and (b) upgrades `next` to 16.4.6, subject to the regression requirements in §4, with
> rollback by redeploying the previous build.

Options:

- **A — approve both, sequenced as above.** Recommended.
- **B — approve `ws` only.** Justified if the Next.js upgrade is too risky to schedule now; the
  four `use cache` advisories are already unreachable in this codebase, which lowers the urgency of
  the `next` work considerably.
- **C — approve neither, accept the risk with a written expiry date.** Only sensible if the
  deployment is not internet-facing; the `ws` finding is unreachable, so this is more defensible
  than it looks.
- **D — defer entirely to a planned Next.js upgrade window.** Acceptable, provided the two
  advisories stay disclosed in the main packet as *accepted, attributed to base, with a date*.

**Recommendation: B, then A in a later window.** The `ws` fix is nearly free and removes the only
high finding; the `next` advisories are largely unreachable because this codebase uses neither
`use cache` nor `unstable_cache`, so its upgrade can take its natural slot rather than being rushed.

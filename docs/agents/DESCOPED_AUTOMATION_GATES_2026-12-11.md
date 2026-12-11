# Descoped automation gates D1 and D5 — owner scope decision, 2026-12-11

**Decision authority:** GITANYA KARIUKI (Platform Owner).
**Decision:** APPROVE OPTION 2 — formal descope of D1 and D5 from the *current* release.
**Recorded by:** agent, under the owner's written instruction. This document records the owner's
decision; it is not itself evidence that D1 or D5 are implemented or verified.

---

## Status vocabulary used in this record

These four labels are not interchangeable. In particular, **an owner-accepted scope exclusion is not
a pass**, and this document must never be read as one.

| Label | Meaning | Applies here to |
| --- | --- | --- |
| **VERIFIED AND SATISFIED** | The requirement was demonstrated, and the evidence exists in this repository. | D3. Also the 25 evidence-backed PASS records in `PROGRAMME_READINESS.json`. |
| **OWNER-ACCEPTED SCOPE EXCLUSION** | The owner has removed the item from this release's scope by explicit decision. Nothing is implemented or demonstrated. | **D1 and D5.** |
| **BLOCKED** | The requirement is in scope, and an unmet precondition prevents it. | 17 readiness records (under owner waiver). |
| **NOT TESTED** | The requirement is in scope, and no test was performed. | 4 readiness records (under owner waiver). |

---

## 1. D3 — WebSocket remediation: VERIFIED AND SATISFIED

The advisory is **GHSA-37g9-w4hg-h9qr**, *"ws: Memory exhaustion DoS via unbounded automatic pong
responses"*, severity high, affected range `>=8.0.0 <8.23.0`.

**This was already remediated on `main` by PR #159 itself.** `git log -S'"ws": "8.23.1"'` attributes
the pin to `1721dff`, the approved merge commit. `package-lock.json` on `main` resolves
`node_modules/ws` to **8.23.1**, which is outside the affected range.

No further remediation is authorised. The `docs/evidence/.../patches/0001-ws-8.23.1.patch` artefact on
the Arena branch is superseded by this: the fix shipped through a different, already-merged path.

Three neighbouring advisories were checked at the same time and are also already remediated on `main`:

| Package | Advisory range | `main` resolves | Verdict |
| --- | --- | --- | --- |
| `ws` | `8.0.0 – 8.22.2` | 8.23.1 | satisfied |
| `cross-spawn` | `7.0.0 – 7.1.0` | 7.1.2 | satisfied |
| `minimatch` | `7.0.0 – 11.0.7` | 3.1.5 | satisfied (3.x is not in range) |
| `next` | `16.0.0 – 16.4.4` | 16.5.1 | satisfied |

## 2. D1 — version-CAS trigger projection: OWNER-ACCEPTED SCOPE EXCLUSION

**Artefact:** `lib/automation/triggerProjection.ts` (540 lines), present only on
`arena/0e76ed7c-jata-aftercall` at `751ecd8b438139b8b857b0bbd9aa423be155ef09`.

**Status on `main` (`140c8aa`): not implemented. Not tested. Not extractable.**

The implementation reads well and is technically sound on inspection — it is excluded for a
dependency reason, not a quality reason. But it cannot be brought to `main` as an isolated change.

### Exact missing dependencies

| Dependency | Present on `main`? |
| --- | --- |
| `lib/automation/triggerProjection.ts` | **Absent** |
| `lib/automation/workflow.ts` (imported for `WorkflowDefinition`) | **Absent** |
| `AutomationWorkflow` model in `prisma/schema.prisma` | **Absent** |
| `AutomationWorkflowTrigger` model in `prisma/schema.prisma` | **Absent** |
| Automation-engine migrations | **None** (0 found under `prisma/migrations`) |
| `lib/db.ts` | Present, but on `main` it carries no automation fallbacks |

D1 is a guard *around* the Automation Engine. `main` has no Automation Engine, so D1 has nothing to
guard. Bringing it across means carrying the workflow model, its triggers, the service layer, the
migrations and the engine's tests — that is the wholesale arena import the owner prohibited.

### What D1 does, for the future release

- Claims a workflow for projection with `UPDATE ... WHERE id = $2 AND "businessId" = $3 AND status IN (...)`,
  optionally `AND "version" = $n`.
- **The version predicate is the real exclusion.** `version` only ever increases, so a claimant
  holding a stale version matches nothing. A `status`-only CAS admits a stale save after a newer one
  has committed; a monotonic `version` equality CAS cannot.
- `status` is retained as a second guard so an `ARCHIVED` workflow stays unclaimable.
- Serialisation comes from the row lock the claim `UPDATE` takes and holds to `COMMIT`. The module's
  own header says so explicitly, and records that an earlier revision wrongly claimed otherwise.

### Security review observations (carried forward, not defects today)

1. **`$executeRawUnsafe` is used for the claim.** It is currently safe: every *value* is a `$n`
   placeholder, and the only interpolated fragment (`inList`, `versionClause`) is generated from
   array indices, never from caller data. But an `Unsafe` call is a standing maintenance hazard —
   the safety property depends on a future editor not interpolating a value. A future release
   should either move to `$executeRaw` or add a test that asserts the built SQL contains no
   caller-derived text.
2. **Tenant scoping is structural, not incidental.** `businessId` appears in the claim, the
   diagnostic read, the `deleteMany` and the create. That is the right shape for the future
   isolation gate, and should be preserved rather than refactored toward a helper that might drop it.
3. **The diagnostic read resolves `search_path` deliberately.** It uses a raw query rather than the
   typed model so it cannot address a different schema than the claim that just failed. That is
   correct and should survive review.

### Outstanding operational tests (carried forward)

None of these can run on `main`. All require the Automation Engine schema and a live PostgreSQL.

- Concurrent claim under contention — exactly one winner, losers refused with a distinguishable reason.
- Stale-version save refused after a newer save commits (the invariant D1 exists to provide).
- `ARCHIVED` workflow cannot be re-claimed.
- Cross-tenant claim refused — `businessId` of tenant A cannot claim tenant B's workflow.
- Diagnostic read reports the same schema the claim used under a non-default `search_path`.

## 3. D5 — integration-programme rollback safeguards: OWNER-ACCEPTED SCOPE EXCLUSION

**Artefact:** `scripts/db/rollback-integration-programme.mjs` (293 lines), present only on
`arena/0e76ed7c-jata-aftercall` at `751ecd8b`.

**Status on `main`: not implemented. Not tested. Not extractable.**

### Exact missing dependencies

| Dependency | Present on `main`? |
| --- | --- |
| `scripts/db/rollback-integration-programme.mjs` | **Absent** |
| Migration `20261207000000_integration_programme` | **Absent** |
| `IntegrationAuditEvent` | **Absent** |
| `AutomationWorkflowRun` | **Absent** |
| `AutomationWorkflowStep` | **Absent** |
| `IntegrationEventRecord` | **Absent** |

D5 drops the integration-programme tables. `main` has none of them, so there is no rollback for it to
perform and no migration for it to be compatible with. Migration compatibility cannot be assessed
against `main`, and executing a migration was prohibited in any case.

### What D5 does, for the future release

The safety design is genuinely better than the runbook it replaces, and should be carried across
rather than rewritten:

- **`--execute` is required to drop anything.** Without it the gate runs, reports and exits 0 having
  changed nothing, which makes it rehearsable without risk.
- **Fail-closed on an empty trail.** Zero evidence rows is a *refusal*, not a quiet period.
- **Export → validate → digest → durable write → read back byte-for-byte**, and only then proceed.
- **Refuses an unset or ambiguous schema**, prints the resolved `search_path`, and refuses non-local
  databases unless `ALLOW_PRODUCTION_ROLLBACK=true`.
- The gate's digest and evidence location are written into the rollback record.

### Security review observations (carried forward, not defects today)

1. **The drops are unqualified (`DROP TABLE "X"`), so `search_path` selects the target.** This is
   acknowledged in the script and mitigated by `SHOW search_path` plus the `--schema` assertion.
   For the future release, prefer schema-qualifying the drops outright; a guard that depends on the
   operator reading a printed line is weaker than a statement that cannot hit the wrong schema.
2. **The operator-facing safety depends on `ALLOW_PRODUCTION_ROLLBACK`.** Confirm the future release
   defines who may set it and requires written authorisation, not merely a documented intent.
3. **`EVIDENCE_TABLES` is hard-coded.** If a future migration adds an evidence-bearing table, the
   gate silently stops covering it and an "empty trail" refusal could be bypassed. The future release
   should assert the table set against the migration, or fail when an unknown table is present.

### Outstanding operational tests (carried forward)

- Dry-run performs no mutation and exits 0.
- Empty trail refuses rather than proceeding.
- Digest read-back mismatch aborts before any drop.
- `--schema` mismatch aborts.
- Non-local target aborts without `ALLOW_PRODUCTION_ROLLBACK=true`.
- Drop list executed in one transaction; a failure rolls back completely.

## 4. Standing constraint for any future Automation Engine release

**Descope is not implementation, verification or acceptance.** D1 and D5 remain **mandatory
acceptance requirements** for any release that ships the Automation Engine or the
integration-programme schema. They must not be reported as satisfied until the tests listed above
run and pass against a real PostgreSQL with the matching schema.

This decision **changes release scope only**. It does not authorise production changes and does not
waive future Automation Engine security gates.

## 5. What was not done

- No merge of `arena/0e76ed7c-jata-aftercall`; it remains at `751ecd8b`, unchanged.
- No migration executed. No production change. No deploy, rollback, promotion or alias change.
- No payment or provider activation.
- No code copied from the Arena branch into `main`. Nothing in this change executes.
- No review, reviewer identity or test result was fabricated.

# Audit-export rollback gate — fail-closed

Implementation: `lib/integration/rollbackGate.ts`
Tests: `tests/unit/rollback-audit-gate.test.ts` (24)
Attaches to: `docs/integration/ROLLBACK-20261207-integration-programme.md`

---

## The rule

**No audit evidence, no rollback.**

Before an operator executes the rollback procedure, the audit trail of what the integration
programme did must be exported, validated and stored somewhere that survives the rollback. The
gate enforces this by refusing to return `proceed: true` unless every one of the following holds.

| # | Check | Refuses when |
|---|---|---|
| 1 | `export-succeeded` | the exporter throws, or returns a non-array |
| 2 | `export-non-empty` | the export contains zero records |
| 3 | `records-valid` | any record lacks an id, a valid ISO timestamp, a tenant, an action, or carries an unknown outcome |
| 4 | `digest-verifies` | the digest does not survive serialisation |
| 5 | `evidence-durable` | the preservation target declares itself non-durable |
| 6 | `evidence-readable` | read-back throws, or finds nothing |
| 7 | `evidence-matches` | read-back differs from what was written, byte for byte |

Every refusal also writes an `integration.rollback.refused` audit record with outcome `DENIED`, so
a refused rollback is itself auditable. A success writes
`integration.rollback.evidence_preserved`.

## Why an empty export is refused

This is the counter-intuitive check, and it is deliberate. An empty audit trail *before* a rollback
of a programme that provably ran does not mean "nothing happened" — it means the trail is missing.
Treating zero records as success would let a misconfigured exporter wave through exactly the
rollback that most needs evidence. So zero records is a refusal, not a quiet period.

## Why read-back is byte-for-byte

A stored copy that parses to something similar is not evidence: re-serialisation can drop ordering
or numeric precision, and the digest is only meaningful over the exact bytes that were signed.
`evidence-matches` compares the retrieved string to the written string directly.

## Why there is no override

`evaluateRollbackGate` has no `force`, `override`, `skip` or `ignoreEvidence` parameter, and a test
asserts that one cannot be added without the compiler catching it. An operator who genuinely must
roll back without evidence has to edit this file — which makes the decision visible in review
instead of invisible in a flag.

## Operating procedure

```ts
import { evaluateRollbackGate } from "@/lib/integration/rollbackGate";

const gate = await evaluateRollbackGate({
  tenantId,
  exporter: async ({ tenantId, since, limit }) => platformAudit.forTenant(tenantId, { limit }),
  preserver: async (envelope, serialised) => {
    // Write to durable storage. Return durable: false for anything that will not survive.
    const location = await storage.put(`audit/${tenantId}/${envelope.generatedAt}.json`, serialised);
    return { location, durable: true };
  },
  retriever: async (location) => storage.get(location),
});

if (!gate.proceed) {
  // Do NOT roll back. Surface gate.refusal and the failed checks.
  throw new Error(`Rollback gate refused: ${gate.refusal}`);
}
// Safe to proceed. Record gate.envelope.digest in the rollback log.
```

## How the gate was tested

The gate is now exercised **through the real command against a real PostgreSQL server**, not only
through the library. The suite is `tests/integration/rollback-command-gate.test.ts`, run by
`npm run test:db:rollback-gate`, and it is **9/9** on PostgreSQL 16.2
(`transcripts/D5-disposable-rollback-gate.txt`).

Library-level coverage remains (24 unit tests) around the failure modes rather than the happy path:
throwing exporter, empty export, non-array export, unknown outcome, malformed records, throwing
preserver, non-durable target, missing read-back, truncated-but-valid JSON, reordered payload. The
invariant across every induced failure is that `proceed === true && evidencePreserved === false` is
impossible, and a type-level test asserts no `force`/`override`/`skip` key exists.

### Safety: the suite can only touch a disposable database

The destructive path is the one thing that must never be aimed at something valuable, so the suite
enforces its own preconditions rather than trusting the operator:

| Guard | Behaviour |
|---|---|
| `DISPOSABLE_POSTGRES_URL` unset | **exits 1** with an explanatory error — no fallback to `PRISMA_TEST_DATABASE_URL` or `DATABASE_URL` |
| pre-existing schema | seeds and then drops **its own** schema; refuses to reuse one it did not create |
| schema identity | reads `SHOW search_path` on the child's connection and asserts it is the schema the test created |
| default test sweep | the file is **excluded** from `vitest run`; only `test:db:rollback-gate` runs it |

That last row matters: a routine `npx vitest run tests/integration` cannot reach this suite at all,
so no CI job can accidentally point a destructive rollback at a shared database.

### The nine cases

| Case | Expectation | Result |
|---|---|---|
| missing evidence (empty export) | refuse, exit 1, nothing dropped | **PASS** |
| exporter throws | refuse, exit 1, nothing dropped | **PASS** |
| a row without a tenant (invalid evidence) | refuse, exit 1, nothing dropped | **PASS** |
| evidence directory unwritable | refuse, exit 1, nothing dropped | **PASS** |
| `--schema` ≠ connection's schema | refuse, exit 1, nothing dropped | **PASS** |
| production-looking target | refuse, exit 1, nothing dropped | **PASS** |
| neither `--dry-run` nor `--execute` | usage error, exit **2** | **PASS** |
| `--dry-run` | exports, writes, read-back verifies, digest printed, nothing dropped | **PASS** |
| `--execute` | drops exactly the nine, keeps `Business`, keeps the export | **PASS** |

Every refusal row asserts the programme tables **still exist afterwards** — a refusal that dropped
something would be the worst possible outcome, so it is checked rather than assumed.

## Operational wiring — the gate is in the real path

The library is not the deliverable on its own; a gate that nothing calls is documentation. The
deliverable is `scripts/db/rollback-integration-programme.mjs`, which the runbook names as the
mandatory Level 3 path (`ROLLBACK-20261207-integration-programme.md` §2.1). §2.2 says explicitly
that the DROP SQL is there to review, not to paste.

```
node scripts/db/rollback-integration-programme.mjs --tenant <id> --schema <schema> --dry-run --evidence-dir ./ev
node scripts/db/rollback-integration-programme.mjs --tenant <id> --schema <schema> --execute --evidence-dir ./ev
```

Exit codes: `0` success · `1` refused, nothing dropped · `2` usage error.
`--execute` is required to drop anything; there is no default that destroys.

### Verified end-to-end against a disposable schema

```
[rollback] target schema: <disposable>
[rollback]   exported N row(s) across 4 table(s)
[rollback]   stored … bytes at …/integration-rollback-<tenant>-<ts>.json
[rollback]   read-back verified byte-for-byte
[rollback]   digest 38bc773d…
[rollback]   dropped AutomationWorkflowStep → IntegrationAuditEvent  (all nine)
[rollback] complete.
```

After: **0** programme tables remaining, `Business` rows untouched, evidence present with a
matching digest. A failure injected at the `_prisma_migrations` step also proved the drop
transaction rolls back cleanly — all nine tables survived, and the evidence was already on disk,
which is the point of exporting first.

### A real bug this suite found

The executor's export checked table existence with a hardcoded
`table_schema = 'public'`. For any connection in another schema it therefore saw **no tables**, and
— because an empty export is (correctly) a refusal — reported "the audit trail is missing" for a
schema that had a full trail. The refusal kept it safe, but the message was a lie, and the failure
would have blocked a legitimate rollback. It now resolves against `activeSchema`, the schema the
connection actually uses. This is exactly the class of defect that only appears when the gate is
driven through its real path instead of unit-tested in isolation.

### The pipeline order, verified against the script

The gate is `export → reject empty evidence → validate → digest → durable write → read-back
verification → destructive operations`, and the destructive step is unreachable if any earlier one
fails. Each stage was tested by making it fail on purpose:

| Stage | How it was made to fail | Outcome |
|---|---|---|
| export | exporter throws | refuse, exit 1, **nothing dropped** |
| reject empty evidence | zero rows for the tenant | refuse, exit 1, nothing dropped |
| validate | a record with no tenant | refuse, exit 1, nothing dropped |
| durable write | evidence directory unwritable (`ENOTDIR`) | refuse, exit 1, nothing dropped |
| read-back verification | file truncated/reordered after write | refuse (unit layer), nothing dropped |
| schema identity | `--schema` ≠ connection's `search_path` | refuse, exit 1, nothing dropped |
| destructive | all stages pass | **9 dropped, `Business` untouched**, evidence retained |

**Schema-aware export outside `public`.** The export used to check table existence with a
hardcoded `table_schema = 'public'`, so in any other schema it found nothing and refused with
"the audit trail is missing". It now resolves against the connection's `activeSchema`. Verified by
running the whole suite in a schema that is not `public` — the successful `--execute` case passes
there, which it could not have done under the old code.

### The two incidents, precisely

Both are recorded because "we had an incident" is not accountability unless the blast radius is
stated:

1. **`search_path` poisoning of the PGlite harness.** A child process was meant to be confined to a
   scratch schema; PGlite ignores `PGOPTIONS` and URL `options=-c search_path=…` (measured: `SHOW
   search_path` returns `public` for both). The harness was rebuilt from scratch. **No data was
   lost** — the harness is disposable, `.cache/pgdata` is gitignored, and it has never been
   committed.
2. **`--execute` dropped nine tables in the local PGlite harness.** The same root cause. The
   affected database was `.cache/pgdata` — a local, gitignored development harness — not any shared
   or production database. `Business` held 284 rows and was untouched; the nine programme tables
   were rebuilt.

Neither incident touched a shared, production, or otherwise valuable database. The lesson was taken
anyway: the schema guard, the disposable-only env var, and the default-sweep exclusion all exist so
that the destructive path cannot be pointed anywhere else in the first place.

## What this does not do

- It does not guarantee the storage backend is genuinely durable — it trusts the preserver's
  `durable` flag. That flag is the contract: a preserver that lies about durability defeats the
  gate, which is why the implementation is short enough to review in one sitting.
- It is **not wired into a deployment**. The script exists and the runbook names it, but nothing in
  production invokes it automatically. Activation is out of scope for this PR.
- The destructive path **is** exercised, but only on a disposable PostgreSQL database that the test
  suite creates and owns. It is not exercised against the PGlite harness, where it cannot be
  confined (see above).

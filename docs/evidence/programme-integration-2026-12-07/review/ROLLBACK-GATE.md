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

Twenty-four unit tests, organised around the failure modes rather than the happy path:

- **Export:** throwing exporter, empty export, non-array export, unknown outcome, and four kinds of
  malformed record (no timestamp, tenant, action, id). The message is capped at five problems so it
  stays readable.
- **Preservation:** throwing preserver, non-durable target, missing read-back, throwing read-back,
  truncated payload that is still valid JSON, and a reordered payload.
- **Invariant:** across every induced failure, `proceed === true && evidencePreserved === false` is
  asserted impossible.
- **Absence of override:** a type-level test asserts no `force`/`override`/`skip` key exists.
- **Digest:** stable for identical input, sensitive to order, sensitive to record content.

The order-sensitivity test matters: two records swapped produce a different digest, because the
ordering *is* the timeline and a reordered export cannot reconstruct one.

## Operational wiring — the gate is now in the real path

The library above is not the deliverable on its own; a gate that nothing calls is documentation. The
deliverable is `scripts/db/rollback-integration-programme.mjs`, which the runbook now names as the
mandatory Level 3 path (`ROLLBACK-20261207-integration-programme.md` §2.1). §2.2 says explicitly
that the DROP SQL is there to review, not to paste.

```
node scripts/db/rollback-integration-programme.mjs --tenant <id> --dry-run  --evidence-dir ./ev
node scripts/db/rollback-integration-programme.mjs --tenant <id> --execute  --evidence-dir ./ev
```

Exit codes: `0` success · `1` refused, nothing dropped · `2` usage error.
`--execute` is required to drop anything; there is no default that destroys.

### Verified end-to-end against a disposable schema

```
[rollback]   exported 2 row(s) across 4 table(s)
[rollback]   stored 1453 bytes at …/integration-rollback-<tenant>-<ts>.json
[rollback]   read-back verified byte-for-byte
[rollback]   digest 38bc773d16acae5f04600b3b61e4da2ada0cdb5dd9849cfbb37bb15c05accb39
[rollback]   dropped AutomationWorkflowStep → IntegrationAuditEvent  (all nine)
[rollback] complete.  evidence: …  digest: 38bc773d…  rows: 2
```

After: **0** programme tables remaining, `Business` rows untouched, evidence present with a
matching digest. A failure injected at the `_prisma_migrations` step also proved the drop
transaction rolls back cleanly — all nine tables survived, and the evidence was already on disk,
which is the point of exporting first.

### The schema guard, added after an incident

During development the `--execute` test ran against the shared harness and dropped `public`,
because **PGlite ignores both `PGOPTIONS` and URL `options`** (measured: `SHOW search_path` returns
`public` for both), so a child process cannot be confined to a throwaway schema. The schema was
rebuilt. Two changes came out of it:

1. the script prints the resolved schema, and **refuses when `--schema` does not match it** — turning
   "drops went to the wrong schema" into a refusal rather than a silent disaster;
2. the destructive test is `it.skip` with that reason recorded, because a test that destroys the
   thing it observes is worse than no test. `--execute` is a CI-only case.

## What this does not do

- It does not guarantee the storage backend is genuinely durable — it trusts the preserver's
  `durable` flag. That flag is the contract: a preserver that lies about durability defeats the
  gate, which is why the implementation is short enough to review in one sitting.
- It is **not wired into a deployment**. The script exists and the runbook names it, but nothing in
  production invokes it automatically. Activation is out of scope for this PR.
- The destructive path is **not exercised in this harness** (see the schema guard above).

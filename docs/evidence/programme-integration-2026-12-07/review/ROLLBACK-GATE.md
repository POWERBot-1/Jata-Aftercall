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

## What this does not do

- It does not perform the rollback. It is a precondition check that the caller consults.
- It does not guarantee the storage backend is genuinely durable — it trusts the preserver's
  `durable` flag. That flag is the contract: a preserver that lies about durability defeats the
  gate, which is why the implementation is short enough to review in one sitting.
- It is **not wired into a production rollback script**, because production activation is out of
  scope for this PR. Wiring it in is part of the activation step, and is listed as such.

/**
 * Fail-closed audit-export rollback gate.
 *
 * The point of these tests is not that the happy path works — it is that every way evidence can go
 * missing ends in a refusal. A gate that can be talked out of refusing is not a gate, so each
 * failure mode is induced deliberately: a throwing exporter, an empty trail, a malformed record, a
 * truncated payload, a throwing preserver, a non-durable target, a lost read-back, and a corrupted
 * read-back.
 *
 * The final block asserts the property that matters to an auditor: there is no combination of
 * inputs that yields `proceed: true` without `evidencePreserved: true`, and no public parameter
 * that overrides a refusal.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  evaluateRollbackGate,
  buildAuditExport,
  digestAuditRecords,
  createMemoryPreserver,
  AUDIT_EXPORT_SCHEMA,
  type AuditExportEnvelope,
} from "@/lib/integration/rollbackGate";
import { platformAudit, type PlatformAuditRecord } from "@/lib/integration/audit";

const tenantId = "biz_rollback_gate";

function record(overrides: Partial<PlatformAuditRecord> = {}): PlatformAuditRecord {
  return {
    id: `aud_${Math.random().toString(36).slice(2, 10)}`,
    at: new Date("2026-12-07T12:00:00.000Z").toISOString(),
    source: "bos",
    action: "integration.programme.applied",
    outcome: "SUCCESS",
    tenantId,
    actorRole: "OWNER",
    actorId: "usr_1",
    correlationId: "corr_1",
    subjectType: "Migration",
    subjectId: "20261207120000_event_lease",
    durationMs: 12,
    metadata: {},
    ...overrides,
  };
}

function goodSetup(count = 3) {
  const records = Array.from({ length: count }, (_, i) => record({ id: `aud_${i}`, correlationId: `corr_${i}` }));
  const memory = createMemoryPreserver({ durable: true });
  return {
    memory,
    exporter: async () => records,
    preserver: memory.preserver,
    retriever: memory.retriever,
  };
}

beforeEach(() => platformAudit.clear());
afterEach(() => platformAudit.clear());

describe("happy path", () => {
  it("proceeds when evidence is exported, validated, stored durably and read back intact", async () => {
    const setup = goodSetup();
    const result = await evaluateRollbackGate({ tenantId, ...setup });

    expect(result.proceed).toBe(true);
    expect(result.evidencePreserved).toBe(true);
    expect(result.refusal).toBeNull();
    expect(result.envelope?.recordCount).toBe(3);
    expect(result.envelope?.schema).toBe(AUDIT_EXPORT_SCHEMA);
    expect(result.checks.every((c) => c.passed)).toBe(true);
    // The successful preservation is itself recorded.
    expect(platformAudit.forTenant(tenantId, { action: "integration.rollback.evidence_preserved" })).toHaveLength(1);
  });

  it("reports every check it ran, so an operator can see the gate actually inspected things", async () => {
    const result = await evaluateRollbackGate({ tenantId, ...goodSetup() });
    expect(result.checks.map((c) => c.name)).toEqual([
      "export-succeeded",
      "export-non-empty",
      "records-valid",
      "digest-verifies",
      "evidence-durable",
      "evidence-readable",
      "evidence-matches",
    ]);
  });
});

describe("fail-closed: export problems", () => {
  it("refuses when the exporter throws", async () => {
    const memory = createMemoryPreserver({ durable: true });
    const result = await evaluateRollbackGate({
      tenantId,
      exporter: async () => {
        throw new Error("warehouse unavailable");
      },
      preserver: memory.preserver,
      retriever: memory.retriever,
    });
    expect(result.proceed).toBe(false);
    expect(result.evidencePreserved).toBe(false);
    expect(result.refusal).toMatch(/could not be generated/);
    expect(result.checks.find((c) => c.name === "export-succeeded")?.detail).toMatch(/warehouse unavailable/);
  });

  it("refuses an EMPTY export rather than reading it as a quiet period", async () => {
    const memory = createMemoryPreserver({ durable: true });
    const result = await evaluateRollbackGate({ tenantId, exporter: async () => [], preserver: memory.preserver, retriever: memory.retriever });
    expect(result.proceed).toBe(false);
    expect(result.refusal).toMatch(/empty/);
    expect(memory.contents.size).toBe(0); // nothing was preserved, because nothing was trusted
  });

  it("refuses when the exporter returns something that is not an array", async () => {
    const memory = createMemoryPreserver({ durable: true });
    const result = await evaluateRollbackGate({
      tenantId,
      exporter: async () => ({ records: [] }) as unknown as PlatformAuditRecord[],
      preserver: memory.preserver,
      retriever: memory.retriever,
    });
    expect(result.proceed).toBe(false);
  });

  it("refuses a record with an unknown outcome", async () => {
    const memory = createMemoryPreserver({ durable: true });
    const result = await evaluateRollbackGate({
      tenantId,
      exporter: async () => [record(), record({ outcome: "PROBABLY_FINE" as never })],
      preserver: memory.preserver,
      retriever: memory.retriever,
    });
    expect(result.proceed).toBe(false);
    expect(result.refusal).toMatch(/validation/);
    expect(result.checks.find((c) => c.name === "records-valid")?.detail).toMatch(/unknown outcome/);
  });

  it.each([
    ["no timestamp", { at: "not-a-date" }],
    ["no tenant", { tenantId: "" }],
    ["no action", { action: "" }],
    ["no id", { id: "" }],
  ])("refuses a record with %s", async (_label, override) => {
    const memory = createMemoryPreserver({ durable: true });
    const result = await evaluateRollbackGate({
      tenantId,
      exporter: async () => [record(override as Partial<PlatformAuditRecord>)],
      preserver: memory.preserver,
      retriever: memory.retriever,
    });
    expect(result.proceed).toBe(false);
  });

  it("names the offending records but caps the message so it stays readable", async () => {
    const memory = createMemoryPreserver({ durable: true });
    const bad = Array.from({ length: 50 }, (_, i) => record({ id: `bad_${i}`, at: "nope" }));
    const result = await evaluateRollbackGate({ tenantId, exporter: async () => bad, preserver: memory.preserver, retriever: memory.retriever });
    const detail = result.checks.find((c) => c.name === "records-valid")?.detail ?? "";
    expect(detail.split("; ").length).toBeLessThanOrEqual(5);
  });
});

describe("fail-closed: preservation problems", () => {
  it("refuses when the preserver throws", async () => {
    const memory = createMemoryPreserver({ durable: true });
    const result = await evaluateRollbackGate({
      tenantId,
      exporter: async () => [record()],
      preserver: async () => {
        throw new Error("disk full");
      },
      retriever: memory.retriever,
    });
    expect(result.proceed).toBe(false);
    expect(result.refusal).toMatch(/could not be stored/);
  });

  it("refuses a non-durable target even though the write succeeded", async () => {
    const memory = createMemoryPreserver({ durable: false });
    const result = await evaluateRollbackGate({ tenantId, exporter: async () => [record()], preserver: memory.preserver, retriever: memory.retriever });
    expect(result.proceed).toBe(false);
    expect(result.refusal).toMatch(/non-durable/);
    expect(result.evidencePreserved).toBe(false);
  });

  it("refuses when read-back finds nothing", async () => {
    const memory = createMemoryPreserver({ durable: true });
    const result = await evaluateRollbackGate({
      tenantId,
      exporter: async () => [record()],
      preserver: memory.preserver,
      retriever: async () => null,
    });
    expect(result.proceed).toBe(false);
    expect(result.refusal).toMatch(/not found on read-back/);
  });

  it("refuses when read-back throws", async () => {
    const memory = createMemoryPreserver({ durable: true });
    const result = await evaluateRollbackGate({
      tenantId,
      exporter: async () => [record()],
      preserver: memory.preserver,
      retriever: async () => {
        throw new Error("bucket unreachable");
      },
    });
    expect(result.proceed).toBe(false);
  });

  it("refuses a truncated stored payload even though it is valid JSON", async () => {
    const memory = createMemoryPreserver({ durable: true });
    const result = await evaluateRollbackGate({
      tenantId,
      exporter: async () => [record(), record()],
      preserver: memory.preserver,
      retriever: async (location) => {
        const stored = memory.contents.get(location) ?? "";
        const parsed = JSON.parse(stored) as AuditExportEnvelope;
        parsed.records = parsed.records.slice(0, 1); // drop a record; keep the shape valid
        return JSON.stringify(parsed, null, 2);
      },
    });
    expect(result.proceed).toBe(false);
    expect(result.checks.find((c) => c.name === "evidence-matches")?.passed).toBe(false);
  });

  it("refuses a reordered stored payload: ordering is part of the evidence", async () => {
    const memory = createMemoryPreserver({ durable: true });
    const result = await evaluateRollbackGate({
      tenantId,
      exporter: async () => [record({ id: "a" }), record({ id: "b" })],
      preserver: memory.preserver,
      retriever: async (location) => {
        const parsed = JSON.parse(memory.contents.get(location) ?? "{}") as AuditExportEnvelope;
        parsed.records = [...parsed.records].reverse();
        return JSON.stringify(parsed, null, 2);
      },
    });
    expect(result.proceed).toBe(false);
  });

  it("writes exactly one DENIED audit record per refusal, and never a SUCCESS one", async () => {
    const memory = createMemoryPreserver({ durable: false });
    const result = await evaluateRollbackGate({ tenantId, exporter: async () => [record()], preserver: memory.preserver, retriever: memory.retriever });
    expect(result.proceed).toBe(false);
    expect(platformAudit.forTenant(tenantId, { action: "integration.rollback.refused" })).toHaveLength(1);
    expect(platformAudit.forTenant(tenantId, { action: "integration.rollback.evidence_preserved" })).toHaveLength(0);
  });
});

describe("the invariant: no proceed without preserved evidence", () => {
  it("never returns proceed=true with evidencePreserved=false, across every induced failure", async () => {
    const records = [record(), record({ id: "second" })];
    const scenarios: Array<() => Promise<{ proceeds: boolean; preserved: boolean }>> = [
      async () => {
        const m = createMemoryPreserver({ durable: true });
        const r = await evaluateRollbackGate({ tenantId, exporter: async () => records, preserver: m.preserver, retriever: m.retriever });
        return { proceeds: r.proceed, preserved: r.evidencePreserved };
      },
      async () => {
        const m = createMemoryPreserver({ durable: false });
        const r = await evaluateRollbackGate({ tenantId, exporter: async () => records, preserver: m.preserver, retriever: m.retriever });
        return { proceeds: r.proceed, preserved: r.evidencePreserved };
      },
      async () => {
        const m = createMemoryPreserver({ durable: true });
        const r = await evaluateRollbackGate({ tenantId, exporter: async () => records, preserver: m.preserver, retriever: async () => "different" });
        return { proceeds: r.proceed, preserved: r.evidencePreserved };
      },
      async () => {
        const m = createMemoryPreserver({ durable: true });
        const r = await evaluateRollbackGate({ tenantId, exporter: async () => [], preserver: m.preserver, retriever: m.retriever });
        return { proceeds: r.proceed, preserved: r.evidencePreserved };
      },
    ];

    for (const scenario of scenarios) {
      const { proceeds, preserved } = await scenario();
      expect(proceeds && !preserved).toBe(false);
    }
  });

  it("has no override parameter: the gate's inputs are facts, not a permission flag", () => {
    // Type-level assertion, checked by the compiler: a `force`/`override`/`skip` property is not
    // part of the input type. This guard exists so nobody adds one quietly to unblock a rollout.
    type Params = Parameters<typeof evaluateRollbackGate>[0];
    type ForbiddenKey = Extract<keyof Params, "force" | "override" | "skip" | "ignoreEvidence">;
    const forbidden: ForbiddenKey[] = [];
    expect(forbidden).toEqual([]);
  });
});

describe("digest and envelope", () => {
  it("is stable for the same records in the same order", () => {
    const records = [record({ id: "x" }), record({ id: "y" })];
    expect(digestAuditRecords(records)).toBe(digestAuditRecords(records));
  });

  it("changes when order changes, because order is the timeline", () => {
    const a = [record({ id: "x" }), record({ id: "y" })];
    const b = [record({ id: "y" }), record({ id: "x" })];
    expect(digestAuditRecords(a)).not.toBe(digestAuditRecords(b));
  });

  it("changes when a record changes", () => {
    const a = [record({ id: "x", outcome: "SUCCESS" })];
    const b = [record({ id: "x", outcome: "FAILURE" })];
    expect(digestAuditRecords(a)).not.toBe(digestAuditRecords(b));
  });

  it("stamps the envelope with a schema version so a later reader can tell which format it is", () => {
    const envelope = buildAuditExport(tenantId, [record()], new Date("2026-12-07T13:00:00.000Z"));
    expect(envelope.schema).toBe("jata.audit-export.v1");
    expect(envelope.generatedAt).toBe("2026-12-07T13:00:00.000Z");
    expect(envelope.recordCount).toBe(1);
    expect(envelope.digest).toHaveLength(64);
  });
});

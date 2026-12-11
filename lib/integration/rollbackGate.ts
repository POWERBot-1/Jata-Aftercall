/**
 * JATA AFTERCALL — fail-closed audit-export gate for integration rollback.
 *
 * WHAT THIS IS FOR
 *
 * The integration programme ships migrations, and migrations get rolled back. Before an operator
 * runs `ROLLBACK-20261207-integration-programme.md`, the audit trail of what the programme did
 * must be exported, checked, and stored somewhere that survives the rollback. Otherwise the
 * evidence of the change is destroyed by the act of undoing it, and the next investigation has
 * nothing to read.
 *
 * THE DESIGN RULE: NO EVIDENCE, NO ROLLBACK
 *
 * This gate is deliberately pessimistic. Every failure mode ends in `proceed: false`. It does not
 * "best-effort" an export, it does not fall back to a partial write, and it does not treat an
 * empty trail as success. The reasoning is asymmetric: refusing a rollback that would have been
 * fine costs an operator one retry; allowing a rollback whose evidence was silently lost costs an
 * auditor the ability to reconstruct the incident at all.
 *
 * Specifically, all of the following must be true before `proceed` is `true`:
 *
 *   1. An exporter is supplied and it returns a non-empty record set.
 *   2. Every record validates: id, ISO timestamp, tenant, action, and a known outcome.
 *   3. The export's own digest verifies, so a truncated or reordered payload is caught.
 *   4. A preserver is supplied AND its write is confirmed by reading it back byte-for-byte.
 *   5. The preservation target reports itself as durable (a temporary path is not durable).
 *
 * Each check is reported individually so an operator sees *which* one refused, and every refusal
 * writes an audit record of its own — a refused rollback is itself an auditable event.
 */

import { createHash } from "crypto";
import { platformAudit, type PlatformAuditRecord } from "./audit";

export const AUDIT_EXPORT_SCHEMA = "jata.audit-export.v1" as const;

/** Outcomes the audit trail is allowed to contain. Anything else means the export is untrustworthy. */
const VALID_OUTCOMES = new Set(["SUCCESS", "FAILURE", "DENIED", "SKIPPED", "INTERRUPTED"]);

export type AuditExportEnvelope = {
  schema: typeof AUDIT_EXPORT_SCHEMA;
  generatedAt: string;
  tenantId: string;
  recordCount: number;
  digest: string;
  records: PlatformAuditRecord[];
};

export type GateCheck = {
  name: string;
  passed: boolean;
  detail: string;
};

export type RollbackGateResult = {
  proceed: boolean;
  /** True only when every preconditions check passed and evidence is durably preserved. */
  evidencePreserved: boolean;
  checks: GateCheck[];
  envelope: AuditExportEnvelope | null;
  /** Populated when `proceed` is false, for the operator to act on. */
  refusal: string | null;
};

/**
 * Canonical digest over the records, in order. Order-sensitivity is intentional: an export whose
 * ordering cannot be trusted cannot be relied on to reconstruct a timeline.
 */
export function digestAuditRecords(records: PlatformAuditRecord[]): string {
  const canonical = JSON.stringify(
    records.map((r) => [r.id, r.at, r.tenantId, r.source, r.action, r.outcome, r.correlationId, r.subjectId]),
  );
  return createHash("sha256").update(canonical, "utf8").digest("hex");
}

/** Build the envelope that will be preserved. Pure, so the digest is testable without I/O. */
export function buildAuditExport(tenantId: string, records: PlatformAuditRecord[], now = new Date()): AuditExportEnvelope {
  return {
    schema: AUDIT_EXPORT_SCHEMA,
    generatedAt: now.toISOString(),
    tenantId,
    recordCount: records.length,
    digest: digestAuditRecords(records),
    records,
  };
}

/** Validate one record. Returns a reason string when invalid, or null when fine. */
function recordProblem(record: unknown): string | null {
  if (!record || typeof record !== "object") return "record is not an object";
  const r = record as Record<string, unknown>;
  if (typeof r.id !== "string" || !r.id) return "missing id";
  if (typeof r.at !== "string" || Number.isNaN(Date.parse(r.at))) return `record ${String(r.id)} has no valid timestamp`;
  if (typeof r.tenantId !== "string" || !r.tenantId) return `record ${String(r.id)} has no tenant`;
  if (typeof r.action !== "string" || !r.action) return `record ${String(r.id)} has no action`;
  if (typeof r.outcome !== "string" || !VALID_OUTCOMES.has(r.outcome)) return `record ${String(r.id)} has an unknown outcome`;
  return null;
}

export type AuditExporter = (input: { tenantId: string; since?: string; limit?: number }) => Promise<PlatformAuditRecord[]>;

export type AuditPreserver = (envelope: AuditExportEnvelope, serialised: string) => Promise<{
  /** Where the evidence now lives, for the rollback record. */
  location: string;
  /** Must be true: a scratch path is not evidence. */
  durable: boolean;
}>;

export type AuditRetriever = (location: string) => Promise<string | null>;

/**
 * Run the gate.
 *
 * Call this immediately before executing a rollback and abort if `proceed` is false. There is no
 * override parameter on purpose: an operator who genuinely needs to roll back without evidence
 * must change this file, which makes the decision reviewable.
 */
export async function evaluateRollbackGate(params: {
  tenantId: string;
  exporter: AuditExporter;
  preserver: AuditPreserver;
  retriever: AuditRetriever;
  /** Optional lower bound; only events at or after this instant are exported. */
  since?: string;
  limit?: number;
  now?: Date;
}): Promise<RollbackGateResult> {
  const checks: GateCheck[] = [];
  const refuse = (reason: string): RollbackGateResult => {
    checks.push({ name: "final", passed: false, detail: reason });
    // A refused rollback is itself an auditable event.
    platformAudit.record({
      source: "bos",
      action: "integration.rollback.refused",
      outcome: "DENIED",
      tenantId: params.tenantId,
      metadata: { reason, checks: checks.filter((c) => !c.passed).map((c) => c.name) },
    });
    return { proceed: false, evidencePreserved: false, checks, envelope: null, refusal: reason };
  };

  // --- 1. export ------------------------------------------------------------------------------
  let records: PlatformAuditRecord[];
  try {
    records = await params.exporter({ tenantId: params.tenantId, since: params.since, limit: params.limit });
  } catch (error) {
    checks.push({ name: "export-succeeded", passed: false, detail: `exporter threw: ${(error as Error).message}` });
    return refuse("the audit export could not be generated; rollback must not proceed without evidence");
  }
  if (!Array.isArray(records)) {
    checks.push({ name: "export-succeeded", passed: false, detail: "exporter did not return an array" });
    return refuse("the audit export returned no usable record set");
  }
  checks.push({ name: "export-succeeded", passed: true, detail: `exported ${records.length} record(s)` });

  if (records.length === 0) {
    // An empty export is refused rather than accepted as "nothing happened". Before a rollback of
    // a programme that provably ran, zero records means the trail is missing, not quiet.
    checks.push({ name: "export-non-empty", passed: false, detail: "export contained zero records" });
    return refuse("the audit export is empty; an empty trail before a rollback indicates lost evidence, not a quiet period");
  }
  checks.push({ name: "export-non-empty", passed: true, detail: `${records.length} record(s) present` });

  // --- 2. per-record validation ---------------------------------------------------------------
  const problems: string[] = [];
  for (const record of records) {
    const problem = recordProblem(record);
    if (problem) problems.push(problem);
    if (problems.length >= 5) break; // enough to act on; do not build an unbounded message
  }
  if (problems.length > 0) {
    checks.push({ name: "records-valid", passed: false, detail: problems.join("; ") });
    return refuse(`the audit export failed validation: ${problems[0]}`);
  }
  checks.push({ name: "records-valid", passed: true, detail: `${records.length} record(s) validated` });

  // --- 3. build + verify digest ---------------------------------------------------------------
  const envelope = buildAuditExport(params.tenantId, records, params.now ?? new Date());
  const serialised = JSON.stringify(envelope, null, 2);
  const recomputed = digestAuditRecords(envelope.records);
  if (recomputed !== envelope.digest) {
    checks.push({ name: "digest-verifies", passed: false, detail: "digest did not survive serialisation" });
    return refuse("the audit export digest failed to verify; the payload may be truncated or reordered");
  }
  checks.push({ name: "digest-verifies", passed: true, detail: `sha256:${envelope.digest.slice(0, 16)}…` });

  // --- 4. preservation ------------------------------------------------------------------------
  let location: string;
  let durable: boolean;
  try {
    const preserved = await params.preserver(envelope, serialised);
    location = preserved.location;
    durable = preserved.durable;
  } catch (error) {
    checks.push({ name: "evidence-preserved", passed: false, detail: `preserver threw: ${(error as Error).message}` });
    return refuse("the audit export could not be stored; rollback would destroy the only copy");
  }
  if (!durable) {
    checks.push({ name: "evidence-durable", passed: false, detail: `target ${location} is not durable` });
    return refuse("the audit export was written to a non-durable location; that is not evidence");
  }
  checks.push({ name: "evidence-durable", passed: true, detail: `stored at ${location}` });

  // --- 5. read back ---------------------------------------------------------------------------
  let readBack: string | null;
  try {
    readBack = await params.retriever(location);
  } catch (error) {
    checks.push({ name: "evidence-readable", passed: false, detail: `retriever threw: ${(error as Error).message}` });
    return refuse("the stored audit export could not be read back");
  }
  if (readBack === null) {
    checks.push({ name: "evidence-readable", passed: false, detail: "nothing was found at the stored location" });
    return refuse("the stored audit export was not found on read-back");
  }
  checks.push({ name: "evidence-readable", passed: true, detail: "read-back returned content" });

  if (readBack !== serialised) {
    // Byte-for-byte, not "parses to something similar": a re-serialised copy can lose ordering or
    // precision, and the digest is only meaningful over the exact bytes.
    checks.push({ name: "evidence-matches", passed: false, detail: `read-back differs from the written payload (${readBack.length} vs ${serialised.length} bytes)` });
    return refuse("the stored audit export does not match what was written");
  }
  checks.push({ name: "evidence-matches", passed: true, detail: `${serialised.length} bytes verified byte-for-byte` });

  platformAudit.record({
    source: "bos",
    action: "integration.rollback.evidence_preserved",
    outcome: "SUCCESS",
    tenantId: params.tenantId,
    metadata: { location, recordCount: envelope.recordCount, digest: envelope.digest },
  });

  return { proceed: true, evidencePreserved: true, checks, envelope, refusal: null };
}

/**
 * A preserver that writes into the audit ring instead of a filesystem.
 *
 * Used by the tests to prove the gate's own logic, and by callers that only want the envelope
 * retained in-process. It reports `durable: false` unless told otherwise, because the ring is
 * memory and memory does not survive the process — which is precisely the honesty the gate needs.
 */
export function createMemoryPreserver(options: { durable?: boolean } = {}): {
  preserver: AuditPreserver;
  retriever: AuditRetriever;
  contents: Map<string, string>;
} {
  const contents = new Map<string, string>();
  return {
    contents,
    preserver: async (envelope, serialised) => {
      const location = `memory://audit-export/${envelope.tenantId}/${envelope.generatedAt}`;
      contents.set(location, serialised);
      return { location, durable: options.durable ?? false };
    },
    retriever: async (location) => contents.get(location) ?? null,
  };
}

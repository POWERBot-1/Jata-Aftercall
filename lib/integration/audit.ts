/**
 * JATA AFTERCALL — shared audit + observability contract.
 *
 * Every integration workstream records what it did in the same shape, so an owner can
 * reconstruct a single customer journey across three products from one query. The recorder
 * is an in-process ring buffer plus optional sink; durable audit records continue to go
 * through `lib/audit.ts` for security-sensitive owner actions. This module is the
 * *operational* trail (executions, agent turns, publications), not a replacement for the
 * security audit log.
 *
 * Redaction is applied on the way in, not on the way out: a token that reaches this module
 * is already lost, so forbidden keys and credential-looking strings are stripped before the
 * record is stored or emitted.
 */

import { newCorrelationId, type JataActorRole, type JataProductSource } from "./contracts";

export type AuditOutcome = "SUCCESS" | "FAILURE" | "DENIED" | "SKIPPED" | "INTERRUPTED";

export type PlatformAuditRecord = {
  id: string;
  at: string;
  source: JataProductSource;
  action: string;
  outcome: AuditOutcome;
  tenantId: string;
  actorRole: JataActorRole;
  actorId: string | null;
  correlationId: string;
  subjectType: string | null;
  subjectId: string | null;
  durationMs: number | null;
  metadata: Record<string, unknown>;
};

const FORBIDDEN_KEY_PATTERN =
  /pass(word)?|secret|api[_]?key|token|authorization|credential|private[_]?key|card|pan|cvv|database_url|dsn|bearer|cookie|session/i;
const CREDENTIAL_VALUE_PATTERN = /(?:sk_live_|sk_test_|pk_live_|postgres(?:ql)?:\/\/|mongodb\+srv:\/\/|-----BEGIN [A-Z ]*PRIVATE KEY|eyJ[A-Za-z0-9_-]{10,}\.)/;

const MAX_METADATA_DEPTH = 4;
const MAX_STRING_LENGTH = 512;
const MAX_RING_SIZE = 500;

export function redactIntegrationMetadata(value: unknown, depth = 0): unknown {
  if (depth > MAX_METADATA_DEPTH) return "[TRUNCATED]";
  if (value === null || value === undefined) return value ?? null;
  if (typeof value === "string") {
    if (CREDENTIAL_VALUE_PATTERN.test(value)) return "[REDACTED]";
    return value.length > MAX_STRING_LENGTH ? `${value.slice(0, MAX_STRING_LENGTH)}…` : value;
  }
  if (typeof value === "number" || typeof value === "boolean") return value;
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return value.slice(0, 50).map((item) => redactIntegrationMetadata(item, depth + 1));
  if (typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, nested] of Object.entries(value as Record<string, unknown>)) {
      out[key] = FORBIDDEN_KEY_PATTERN.test(key) ? "[REDACTED]" : redactIntegrationMetadata(nested, depth + 1);
    }
    return out;
  }
  return String(value);
}

type Sink = (record: PlatformAuditRecord) => void;

class AuditTrail {
  private readonly ring: PlatformAuditRecord[] = [];
  private readonly sinks: Sink[] = [];
  private sequence = 0;

  record(input: {
    source: JataProductSource;
    action: string;
    outcome: AuditOutcome;
    tenantId: string;
    actorRole?: JataActorRole;
    actorId?: string | null;
    correlationId?: string;
    subjectType?: string | null;
    subjectId?: string | null;
    durationMs?: number | null;
    metadata?: Record<string, unknown>;
  }): PlatformAuditRecord {
    this.sequence += 1;
    const record: PlatformAuditRecord = {
      id: `aud_${Date.now().toString(36)}_${this.sequence.toString(36)}`,
      at: new Date().toISOString(),
      source: input.source,
      action: input.action,
      outcome: input.outcome,
      tenantId: input.tenantId,
      actorRole: input.actorRole ?? "SYSTEM",
      actorId: input.actorId ?? null,
      correlationId: input.correlationId ?? newCorrelationId("aud"),
      subjectType: input.subjectType ?? null,
      subjectId: input.subjectId ?? null,
      durationMs: typeof input.durationMs === "number" ? input.durationMs : null,
      metadata: (redactIntegrationMetadata(input.metadata ?? {}) as Record<string, unknown>) ?? {},
    };
    this.ring.push(record);
    if (this.ring.length > MAX_RING_SIZE) this.ring.splice(0, this.ring.length - MAX_RING_SIZE);
    for (const sink of this.sinks) {
      try {
        sink(record);
      } catch {
        // A failing sink must never break the business operation it observes.
      }
    }
    return record;
  }

  /** Records for one tenant only. Cross-tenant reads are impossible by construction. */
  forTenant(tenantId: string, options: { limit?: number; source?: JataProductSource; action?: string } = {}): PlatformAuditRecord[] {
    const limit = Math.max(1, Math.min(options.limit ?? 100, MAX_RING_SIZE));
    return this.ring
      .filter((record) => record.tenantId === tenantId)
      .filter((record) => (options.source ? record.source === options.source : true))
      .filter((record) => (options.action ? record.action === options.action : true))
      .slice(-limit)
      .reverse();
  }

  /** Follow one correlation id across every product. Tenant-scoped, so it cannot leak. */
  trace(tenantId: string, correlationId: string): PlatformAuditRecord[] {
    return this.ring.filter((record) => record.tenantId === tenantId && record.correlationId === correlationId);
  }

  addSink(sink: Sink): () => void {
    this.sinks.push(sink);
    return () => {
      const index = this.sinks.indexOf(sink);
      if (index >= 0) this.sinks.splice(index, 1);
    };
  }

  size(): number {
    return this.ring.length;
  }

  clear(): void {
    this.ring.length = 0;
  }
}

export const platformAudit = new AuditTrail();

/** Simple monotonic timer for duration evidence in audit records. */
export function startTimer(): () => number {
  const started = Date.now();
  return () => Date.now() - started;
}

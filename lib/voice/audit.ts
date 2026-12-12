/**
 * Durable security & operational audit logging for Front Desk Voice.
 *
 * Every control-plane decision (webhook signature/tenant rejections, inbound answer/refusal,
 * outbound dial initiation/denial, caller-ID authorization rejections, human handoffs, and
 * call termination) is recorded through the platform's redacted AuditEvent pipeline.
 * Secrets (API keys, Bearer tokens, stream HMAC tokens) are always stripped before persistence.
 */
import { AUDIT_ACTIONS, redactAuditMetadata, writeAuditEvent } from "@/lib/audit";

export type VoiceAuditAction =
  | typeof AUDIT_ACTIONS.VOICE_WEBHOOK_REJECTED
  | typeof AUDIT_ACTIONS.VOICE_INBOUND_CALL_ANSWERED
  | typeof AUDIT_ACTIONS.VOICE_INBOUND_CALL_REJECTED
  | typeof AUDIT_ACTIONS.VOICE_OUTBOUND_CALL_INITIATED
  | typeof AUDIT_ACTIONS.VOICE_OUTBOUND_CALL_DENIED
  | typeof AUDIT_ACTIONS.VOICE_CALLER_ID_REJECTED
  | typeof AUDIT_ACTIONS.VOICE_HANDOFF_INITIATED
  | typeof AUDIT_ACTIONS.VOICE_HANDOFF_FAILED
  | typeof AUDIT_ACTIONS.VOICE_CALL_ENDED;

export type VoiceAuditEntry = {
  action: VoiceAuditAction;
  actorId?: string | null;
  businessId?: string | null;
  callControlId?: string | null;
  direction?: "INBOUND" | "OUTBOUND" | null;
  reason?: string | null;
  metadata?: Record<string, unknown>;
};

export type VoiceAuditSink = (entry: {
  actorId: string | null;
  action: VoiceAuditAction;
  targetType: string;
  targetId: string | undefined;
  metadata: Record<string, unknown>;
}) => Promise<boolean>;

const defaultVoiceAuditSink: VoiceAuditSink = async (record) => {
  return writeAuditEvent({
    actorId: record.actorId,
    action: record.action,
    targetType: record.targetType,
    targetId: record.targetId,
    metadata: record.metadata,
  });
};

/**
 * Redact and mask sensitive fields while retaining operational correlation identifiers
 * (businessId, callControlId, direction, reason, action outcome).
 */
export function buildSafeVoiceAuditMetadata(entry: VoiceAuditEntry): Record<string, unknown> {
  const raw: Record<string, unknown> = {
    ...(entry.metadata ?? {}),
    businessId: entry.businessId ?? null,
    callControlId: entry.callControlId ?? null,
    direction: entry.direction ?? null,
    reason: entry.reason ?? null,
    recordedAt: new Date().toISOString(),
  };
  return redactAuditMetadata(raw);
}

/**
 * Record a voice audit event durably. Returns true when persisted, false on sink failure.
 * Never throws so an audit sink outage does not crash webhook/call teardown paths; callers
 * that must fail closed on missing audit evidence check the returned boolean.
 */
export async function recordVoiceAuditEvent(
  entry: VoiceAuditEntry,
  sink: VoiceAuditSink = defaultVoiceAuditSink,
): Promise<boolean> {
  const safeMetadata = buildSafeVoiceAuditMetadata(entry);
  const targetType = entry.callControlId ? "VOICE_CALL" : entry.businessId ? "VOICE_BUSINESS" : "VOICE_WEBHOOK";
  const targetId = entry.callControlId ?? entry.businessId ?? undefined;
  try {
    return await sink({
      actorId: entry.actorId ?? null,
      action: entry.action,
      targetType,
      targetId,
      metadata: safeMetadata,
    });
  } catch {
    return false;
  }
}

export { AUDIT_ACTIONS };

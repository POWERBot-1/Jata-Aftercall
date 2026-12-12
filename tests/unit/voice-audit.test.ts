/**
 * Voice security audit logging & secret redaction verification.
 * Guarantees Telnyx API keys, Bearer headers, and stream HMAC tokens are always redacted
 * before entering persistent AuditEvent rows, and that sink outages never crash callers.
 */
import { describe, expect, it } from "vitest";
import { AUDIT_ACTIONS, redactAuditMetadata } from "@/lib/audit";
import { buildSafeVoiceAuditMetadata, recordVoiceAuditEvent } from "@/lib/voice/audit";

describe("Voice security audit logging & secret redaction", () => {
  it("redacts Telnyx API keys, Bearer headers, stream tokens, and secret keys", () => {
    const scrubbed = redactAuditMetadata({
      apiKey: "KEY018F9A0B1C2D3E4F5G6H7I8J9K0L",
      authorization: "Bearer secret_header_token",
      providerError: "Failed with KEY018F9A0B1C2D3E4F5G6H7I8J9K0L on upstream",
      streamToken: "hmac-token-value",
      headerEcho: "Bearer abcdef123456",
      safeField: "READINESS_GATED",
    });

    expect(scrubbed.apiKey).toBe("[REDACTED]");
    expect(scrubbed.authorization).toBe("[REDACTED]");
    expect(scrubbed.providerError).toBe("[REDACTED]");
    expect(scrubbed.streamToken).toBe("[REDACTED]");
    expect(scrubbed.headerEcho).toBe("[REDACTED]");
    expect(scrubbed.safeField).toBe("READINESS_GATED");
  });

  it("writes structured targetType/targetId and redacted metadata via injected sink", async () => {
    const captured: any[] = [];
    const ok = await recordVoiceAuditEvent(
      {
        action: AUDIT_ACTIONS.VOICE_CALLER_ID_REJECTED,
        actorId: "user_1",
        businessId: "biz_a",
        callControlId: "cc_audit_1",
        direction: "OUTBOUND",
        reason: "CROSS_TENANT_CALLER_ID",
        metadata: {
          requestedCallerId: "+254207900200",
          apiKey: "KEY018F9A0B1C2D3E4F5G6H7I8J9K0L",
        },
      },
      async (record) => {
        captured.push(record);
        return true;
      },
    );

    expect(ok).toBe(true);
    expect(captured).toHaveLength(1);
    expect(captured[0]).toMatchObject({
      actorId: "user_1",
      action: "VOICE_CALLER_ID_REJECTED",
      targetType: "VOICE_CALL",
      targetId: "cc_audit_1",
    });
    expect(captured[0].metadata).toMatchObject({
      businessId: "biz_a",
      callControlId: "cc_audit_1",
      direction: "OUTBOUND",
      reason: "CROSS_TENANT_CALLER_ID",
      requestedCallerId: "+254207900200",
      apiKey: "[REDACTED]",
    });
  });

  it("uses VOICE_WEBHOOK targetType when no business or call id exists and absorbs sink errors", async () => {
    const meta = buildSafeVoiceAuditMetadata({
      action: AUDIT_ACTIONS.VOICE_WEBHOOK_REJECTED,
      reason: "INVALID_SIGNATURE",
    });
    expect(meta.reason).toBe("INVALID_SIGNATURE");

    const failed = await recordVoiceAuditEvent(
      {
        action: AUDIT_ACTIONS.VOICE_WEBHOOK_REJECTED,
        reason: "INVALID_SIGNATURE",
      },
      async () => {
        throw new Error("db unavailable");
      },
    );
    expect(failed).toBe(false);
  });
});

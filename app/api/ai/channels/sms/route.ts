import { NextResponse } from "next/server";
import {
  resolveSmsTenantBinding,
  verifyChannelWebhookHmacWithRotation,
} from "@/lib/frontdesk-channels/adapters";
import {
  buildChannelInboundEnvelope,
  validateWebhookTimestampWindow,
} from "@/lib/orchestration/channelEnvelope";
import { orchestrateTask } from "@/lib/orchestration/masterOrchestrator";
import { newCorrelationId } from "@/lib/integration/contracts";
import { rateLimit } from "@/lib/rate-limit";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

function smsWebhookSecrets(): { primary: string; previous: string | null } | null {
  const primary = process.env.FRONTDESK_SMS_WEBHOOK_SECRET || process.env.MESSAGING_WEBHOOK_SECRET || "";
  if (primary.length < 16) return null;
  const previous =
    process.env.FRONTDESK_SMS_WEBHOOK_SECRET_PREVIOUS ||
    process.env.MESSAGING_WEBHOOK_SECRET_PREVIOUS ||
    null;
  return { primary, previous };
}

/**
 * Inbound Two-Way SMS Front Desk Adapter (Phase 2 Hardened — P2-01 Remediated).
 *
 * Fail-closed security invariants:
 *  - Rejects with 503 when `FRONTDESK_SMS_WEBHOOK_SECRET` / `MESSAGING_WEBHOOK_SECRET` is unconfigured.
 *  - Verifies HMAC-SHA256 over exact raw bytes with zero-downtime secret rotation (`*_PREVIOUS`).
 *  - Enforces optional `x-webhook-timestamp` replay window protection.
 *  - Enforces strict per-tenant SMS sender/short-code/number binding via `MsgChannelConnection`
 *    and active `MsgSenderId` (`resolveSmsTenantBinding`): rejects malformed (400), mismatched
 *    (403), unbound (404), and ambiguous (409) senders fail-closed — never accepts bare
 *    caller-supplied `businessId` without a verified binding.
 *  - Routes inbound SMS messages AND SMS delivery receipts through unified Master Orchestration.
 */
export async function POST(req: Request) {
  try {
    const rl = rateLimit(req, { key: "ai-channel-sms", max: 60, windowMs: 60_000 });
    if (!rl.allowed) return rl.response!;

    const secrets = smsWebhookSecrets();
    if (!secrets) {
      return NextResponse.json(
        { error: "SMS Front Desk webhook is not configured on this deployment.", code: "PROVIDER_UNCONFIGURED" },
        { status: 503 },
      );
    }

    const rawText = await req.text();
    if (rawText.length > 32_768) {
      return NextResponse.json({ error: "Payload too large." }, { status: 413 });
    }

    const tsCheck = validateWebhookTimestampWindow(req.headers.get("x-webhook-timestamp"), {
      required: false,
      maxAgeSec: 300,
    });
    if (tsCheck.ok === false) {
      return NextResponse.json({ error: tsCheck.message, code: tsCheck.code }, { status: 401 });
    }

    const sig =
      req.headers.get("x-signature") ||
      req.headers.get("x-hub-signature-256") ||
      req.headers.get("x-webhook-signature");
    const sigCheck = verifyChannelWebhookHmacWithRotation(rawText, sig, secrets);
    if (!sigCheck.valid) {
      return NextResponse.json({ error: "Invalid SMS webhook signature." }, { status: 401 });
    }

    let body: any;
    try {
      body = JSON.parse(rawText);
      if (!body || typeof body !== "object" || Array.isArray(body)) {
        return NextResponse.json({ error: "Invalid JSON payload." }, { status: 400 });
      }
    } catch {
      return NextResponse.json({ error: "Invalid JSON payload." }, { status: 400 });
    }

    const correlationId = req.headers.get("x-correlation-id")?.trim() || newCorrelationId("sms");
    const url = new URL(req.url);
    const explicitBusinessId =
      url.searchParams.get("businessId")?.trim() ||
      (typeof body?.businessId === "string" ? body.businessId.trim() : "");

    const toNumber =
      typeof body?.to === "string"
        ? body.to.trim()
        : typeof body?.toNumber === "string"
          ? body.toNumber.trim()
          : typeof body?.recipientNumber === "string"
            ? body.recipientNumber.trim()
            : "";
    const shortCode = typeof body?.shortCode === "string" ? body.shortCode.trim() : "";
    const senderId = typeof body?.senderId === "string" ? body.senderId.trim() : "";

    // Strict per-tenant SMS binding through MsgChannelConnection / active MsgSenderId
    const binding = await resolveSmsTenantBinding({
      explicitBusinessId: explicitBusinessId || null,
      toNumber: toNumber || null,
      shortCode: shortCode || null,
      senderId: senderId || null,
    });
    if ("statusCode" in binding) {
      return NextResponse.json(
        { error: binding.error, code: binding.code },
        { status: binding.statusCode, headers: { "x-correlation-id": correlationId } },
      );
    }

    const businessId = binding.businessId;

    // Optional SMS delivery receipt callback path
    if (body?.eventType === "delivery_receipt" || (typeof body?.status === "string" && !body?.text && !body?.message)) {
      const providerMessageId =
        typeof body?.messageId === "string"
          ? body.messageId.trim()
          : typeof body?.id === "string"
            ? body.id.trim()
            : "";
      const orch = await orchestrateTask({
        capability: "channel.reconcile_receipt",
        tenantId: businessId,
        actorRole: "SYSTEM",
        correlationId,
        payload: {
          channel: "sms",
          provider: typeof body?.provider === "string" ? body.provider : "sms_gateway",
          providerMessageId,
          status: typeof body?.status === "string" ? body.status : "",
          providerTimestamp: typeof body?.timestamp === "string" ? body.timestamp : tsCheck.timestampIso,
          errorCode: typeof body?.errorCode === "string" ? body.errorCode : null,
          signatureVerified: true,
        },
      });
      return NextResponse.json(
        {
          ...(orch.data ?? { ok: orch.ok, error: orch.error?.message }),
          channel: "sms",
          correlationId,
          keyVersion: sigCheck.keyVersion,
        },
        { status: orch.statusCode, headers: { "x-correlation-id": correlationId } },
      );
    }

    const from = typeof body?.from === "string" ? body.from.trim() : "";
    const text =
      typeof body?.text === "string"
        ? body.text.trim()
        : typeof body?.message === "string"
          ? body.message.trim()
          : "";
    const messageId =
      typeof body?.messageId === "string"
        ? body.messageId.trim()
        : typeof body?.id === "string"
          ? body.id.trim()
          : null;

    if (!from || !text) {
      return NextResponse.json(
        { error: "from and text are required." },
        { status: 400, headers: { "x-correlation-id": correlationId } },
      );
    }

    const envelope = buildChannelInboundEnvelope({
      eventId: messageId,
      tenantId: businessId,
      channel: "sms",
      provider: typeof body?.provider === "string" ? body.provider : "sms_gateway",
      eventType: "inbound_message",
      timestamp: tsCheck.timestampIso,
      correlationId,
      authenticatedSource: {
        method: "hmac_sha256",
        verified: true,
        actorRole: "CUSTOMER",
        actorId: null,
        keyVersion: sigCheck.keyVersion,
        resolvedVia: binding.resolvedVia,
      },
      sender: {
        phone: from,
        displayName: typeof body?.customerName === "string" ? body.customerName : null,
      },
      recipient: {
        channelAddress: toNumber || null,
        shortCode: shortCode || null,
        senderId: senderId || null,
      },
      payload: {
        text,
        matchedIdentifier: binding.matchedIdentifier,
      },
    });

    const orch = await orchestrateTask({
      capability: "channel.ingest_inbound",
      tenantId: businessId,
      actorRole: "CUSTOMER",
      correlationId,
      idempotencyKey: envelope.idempotencyKey,
      payload: { envelope },
    });

    const responseBody = orch.data ?? {
      ok: orch.ok,
      statusCode: orch.statusCode,
      duplicate: orch.duplicate,
      code: orch.error?.code,
      error: orch.error?.message,
    };

    return NextResponse.json(
      {
        ...responseBody,
        channel: "sms",
        correlationId,
        resolvedVia: binding.resolvedVia,
        keyVersion: sigCheck.keyVersion,
      },
      { status: orch.statusCode, headers: { "x-correlation-id": correlationId } },
    );
  } catch (err) {
    console.error("[api/ai/channels/sms POST] Unhandled error:", err);
    return NextResponse.json(
      { error: "Unable to process SMS webhook. Please try again." },
      { status: 500 },
    );
  }
}

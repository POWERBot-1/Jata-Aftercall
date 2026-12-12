import { NextResponse } from "next/server";
import { verifyWebhookToken } from "@/lib/messaging/meta-whatsapp-webhook";
import {
  resolveWhatsAppTenantBinding,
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

function whatsappFrontDeskSecret(): {
  secret: string;
  previousSecret: string | null;
  verifyToken: string;
} | null {
  const secret = process.env.FRONTDESK_WHATSAPP_WEBHOOK_SECRET || process.env.META_WHATSAPP_APP_SECRET || "";
  const previousSecret =
    process.env.FRONTDESK_WHATSAPP_WEBHOOK_SECRET_PREVIOUS ||
    process.env.META_WHATSAPP_APP_SECRET_PREVIOUS ||
    null;
  const verifyToken = process.env.FRONTDESK_WHATSAPP_VERIFY_TOKEN || process.env.META_WHATSAPP_VERIFY_TOKEN || "";
  if (secret.length < 16) return null;
  return { secret, previousSecret, verifyToken };
}

export async function GET(req: Request) {
  const cfg = whatsappFrontDeskSecret();
  if (!cfg || cfg.verifyToken.length < 16) {
    return new Response("WhatsApp Front Desk webhook is not configured.", { status: 503 });
  }
  const url = new URL(req.url);
  const challenge = url.searchParams.get("hub.challenge");
  if (
    url.searchParams.get("hub.mode") !== "subscribe" ||
    !challenge ||
    challenge.length > 256 ||
    !verifyWebhookToken(url.searchParams.get("hub.verify_token"), cfg.verifyToken)
  ) {
    return new Response("Forbidden", { status: 403 });
  }
  return new Response(challenge, { status: 200, headers: { "Content-Type": "text/plain" } });
}

/**
 * Inbound WhatsApp Business Cloud Front Desk Adapter (Phase 2 Unified Pipeline).
 *
 * Fail-closed security invariants:
 *  - Rejects with 503 when webhook signing secret is unconfigured.
 *  - Verifies `x-hub-signature-256` with constant-time HMAC-SHA256 + zero-downtime key rotation.
 *  - Enforces optional `x-webhook-timestamp` replay window protection.
 *  - Resolves tenant ONLY via exact, uniquely bound channel mapping (`phone_number_id` in
 *    `MsgChannelConnection` or exact normalized E.164 `Business.whatsapp`), never trailing-digit
 *    substring matching; rejects ambiguous (409), mismatched (403), or unbound (404) mappings.
 *  - Processes BOTH inbound text messages (through Master Orchestration `channel.ingest_inbound`)
 *    AND Meta delivery status receipts (`sent` / `delivered` / `read` / `failed` through
 *    `channel.reconcile_receipt`) idempotently with full correlation tracking.
 */
export async function POST(req: Request) {
  try {
    const rl = rateLimit(req, { key: "ai-channel-whatsapp", max: 60, windowMs: 60_000 });
    if (!rl.allowed) return rl.response!;

    const cfg = whatsappFrontDeskSecret();
    if (!cfg) {
      return NextResponse.json(
        { error: "WhatsApp Front Desk webhook is not configured on this deployment.", code: "PROVIDER_UNCONFIGURED" },
        { status: 503 },
      );
    }

    const rawText = await req.text();
    if (rawText.length > 65_536) {
      return NextResponse.json({ error: "Payload too large." }, { status: 413 });
    }

    const tsCheck = validateWebhookTimestampWindow(req.headers.get("x-webhook-timestamp"), {
      required: false,
      maxAgeSec: 300,
    });
    if (tsCheck.ok === false) {
      return NextResponse.json({ error: tsCheck.message, code: tsCheck.code }, { status: 401 });
    }

    const sig = req.headers.get("x-hub-signature-256") || req.headers.get("x-signature");
    const sigCheck = verifyChannelWebhookHmacWithRotation(rawText, sig, {
      primary: cfg.secret,
      previous: cfg.previousSecret,
    });
    if (!sigCheck.valid) {
      return NextResponse.json({ error: "Invalid webhook signature." }, { status: 401 });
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

    const correlationId = req.headers.get("x-correlation-id")?.trim() || newCorrelationId("wa");
    const url = new URL(req.url);
    const explicitBusinessId =
      url.searchParams.get("businessId")?.trim() ||
      (typeof body?.businessId === "string" ? body.businessId.trim() : "");

    const inboundMessages: Array<{
      from: string;
      name?: string | null;
      text: string;
      messageId?: string | null;
      recipientPhone?: string | null;
      phoneNumberId?: string | null;
      timestamp?: string | null;
    }> = [];

    const statusReceipts: Array<{
      messageId: string;
      status: string;
      timestamp?: string | null;
      errorCode?: string | null;
      recipientPhone?: string | null;
      phoneNumberId?: string | null;
    }> = [];

    if (body?.object === "whatsapp_business_account" && Array.isArray(body.entry)) {
      for (const entry of body.entry) {
        for (const change of entry?.changes || []) {
          const value = change?.value;
          const contacts = Array.isArray(value?.contacts) ? value.contacts : [];
          const recipientPhone =
            typeof value?.metadata?.display_phone_number === "string"
              ? value.metadata.display_phone_number
              : null;
          const phoneNumberId =
            typeof value?.metadata?.phone_number_id === "string"
              ? value.metadata.phone_number_id
              : null;
          for (const msg of value?.messages || []) {
            if (msg?.type === "text" && typeof msg?.text?.body === "string" && typeof msg?.from === "string") {
              const contact = contacts.find((c: any) => c?.wa_id === msg.from);
              inboundMessages.push({
                from: msg.from,
                name: contact?.profile?.name ?? null,
                text: msg.text.body,
                messageId: typeof msg.id === "string" ? msg.id : null,
                recipientPhone,
                phoneNumberId,
                timestamp: typeof msg.timestamp === "string" ? msg.timestamp : null,
              });
            }
          }
          for (const st of value?.statuses || []) {
            if (typeof st?.id === "string" && typeof st?.status === "string") {
              const firstErr = Array.isArray(st?.errors) && st.errors[0] ? String(st.errors[0].code ?? "") : null;
              statusReceipts.push({
                messageId: st.id,
                status: st.status,
                timestamp: typeof st.timestamp === "string" ? st.timestamp : null,
                errorCode: firstErr,
                recipientPhone,
                phoneNumberId,
              });
            }
          }
        }
      }
    } else if (typeof body?.from === "string" && typeof body?.text === "string") {
      inboundMessages.push({
        from: body.from,
        name: typeof body.customerName === "string" ? body.customerName : null,
        text: body.text,
        messageId: typeof body.messageId === "string" ? body.messageId : null,
        recipientPhone: typeof body.to === "string" ? body.to : null,
        phoneNumberId: typeof body.phoneNumberId === "string" ? body.phoneNumberId : null,
      });
    } else if (body?.eventType === "delivery_receipt" && typeof body?.messageId === "string" && typeof body?.status === "string") {
      statusReceipts.push({
        messageId: body.messageId,
        status: body.status,
        timestamp: typeof body.timestamp === "string" ? body.timestamp : null,
        errorCode: typeof body.errorCode === "string" ? body.errorCode : null,
        recipientPhone: typeof body.to === "string" ? body.to : null,
        phoneNumberId: typeof body.phoneNumberId === "string" ? body.phoneNumberId : null,
      });
    }

    if (inboundMessages.length === 0 && statusReceipts.length === 0) {
      return NextResponse.json({ ok: true, correlationId, processed: 0, receiptsProcessed: 0, results: [], receipts: [] });
    }

    // Reject mixed-channel Meta batches where entries carry conflicting channel bindings
    const allItems = [...inboundMessages, ...statusReceipts];
    const distinctPhoneIds = new Set(allItems.map((m) => m.phoneNumberId).filter(Boolean));
    const distinctRecipients = new Set(allItems.map((m) => m.recipientPhone).filter(Boolean));
    if (distinctPhoneIds.size > 1 || distinctRecipients.size > 1) {
      return NextResponse.json(
        {
          error: "Inbound WhatsApp batch references multiple channel bindings; rejected fail-closed.",
          code: "AMBIGUOUS_CHANNEL_TENANT_MAPPING",
        },
        { status: 409 },
      );
    }

    const binding = await resolveWhatsAppTenantBinding({
      explicitBusinessId: explicitBusinessId || null,
      phoneNumberId: allItems[0].phoneNumberId ?? null,
      recipientPhone: allItems[0].recipientPhone ?? null,
    });
    if ("statusCode" in binding) {
      return NextResponse.json(
        { error: binding.error, code: binding.code },
        { status: binding.statusCode },
      );
    }

    const businessId = binding.businessId;
    const results = [];
    for (const item of inboundMessages.slice(0, 10)) {
      const envelope = buildChannelInboundEnvelope({
        eventId: item.messageId,
        tenantId: businessId,
        channel: "whatsapp",
        provider: "meta_whatsapp_cloud",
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
          phone: item.from,
          displayName: item.name ?? null,
        },
        recipient: {
          phoneNumberId: item.phoneNumberId ?? null,
          channelAddress: item.recipientPhone ?? null,
        },
        payload: {
          text: item.text,
          providerTimestamp: item.timestamp ?? null,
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

      results.push(
        orch.data ?? {
          ok: orch.ok,
          statusCode: orch.statusCode,
          duplicate: orch.duplicate,
          code: orch.error?.code,
          error: orch.error?.message,
        },
      );
    }

    const receipts = [];
    for (const rcpt of statusReceipts.slice(0, 20)) {
      const orch = await orchestrateTask({
        capability: "channel.reconcile_receipt",
        tenantId: businessId,
        actorRole: "SYSTEM",
        correlationId,
        payload: {
          channel: "whatsapp",
          provider: "meta_whatsapp_cloud",
          providerMessageId: rcpt.messageId,
          status: rcpt.status,
          providerTimestamp: rcpt.timestamp ?? null,
          errorCode: rcpt.errorCode ?? null,
          signatureVerified: true,
        },
      });
      receipts.push(orch.data ?? { ok: orch.ok, statusCode: orch.statusCode, duplicate: orch.duplicate });
    }

    const firstFailure = results.find((r: any) => !r.ok);
    if (firstFailure && results.length === 1 && receipts.length === 0) {
      return NextResponse.json(firstFailure, {
        status: (firstFailure as any).statusCode ?? 400,
        headers: { "x-correlation-id": correlationId },
      });
    }

    return NextResponse.json(
      {
        ok: true,
        channel: "whatsapp",
        correlationId,
        keyVersion: sigCheck.keyVersion,
        processed: results.length,
        receiptsProcessed: receipts.length,
        results,
        receipts,
      },
      { headers: { "x-correlation-id": correlationId } },
    );
  } catch (err) {
    console.error("[api/ai/channels/whatsapp POST] Unhandled error:", err);
    return NextResponse.json(
      { error: "Unable to process WhatsApp webhook. Please try again." },
      { status: 500 },
    );
  }
}

import { NextResponse } from "next/server";
import { verifyWebhookToken } from "@/lib/messaging/meta-whatsapp-webhook";
import {
  processInboundMessagingTurn,
  resolveWhatsAppTenantBinding,
  verifyChannelWebhookHmac,
} from "@/lib/frontdesk-channels/adapters";
import { rateLimit } from "@/lib/rate-limit";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

function whatsappFrontDeskSecret(): { secret: string; verifyToken: string } | null {
  const secret = process.env.FRONTDESK_WHATSAPP_WEBHOOK_SECRET || process.env.META_WHATSAPP_APP_SECRET || "";
  const verifyToken = process.env.FRONTDESK_WHATSAPP_VERIFY_TOKEN || process.env.META_WHATSAPP_VERIFY_TOKEN || "";
  if (secret.length < 16) return null;
  return { secret, verifyToken };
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
 * Inbound WhatsApp Business Cloud Front Desk Adapter.
 *
 * Fail-closed security invariants:
 *  - Rejects with 503 when webhook signing secret is unconfigured.
 *  - Rejects with 401 when `x-hub-signature-256` fails HMAC-SHA256 verification over raw bytes.
 *  - Resolves tenant ONLY via exact, uniquely bound channel mapping (`phone_number_id` in
 *    `MsgChannelConnection` or exact normalized E.164 `Business.whatsapp`), never trailing-digit
 *    substring matching; rejects ambiguous (409), mismatched (403), or unbound (404) mappings.
 *  - Enforces server-side entitlement, publication, operational pause, and message idempotency.
 */
export async function POST(req: Request) {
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

  const sig = req.headers.get("x-hub-signature-256") || req.headers.get("x-signature");
  if (!verifyChannelWebhookHmac(rawText, sig, cfg.secret)) {
    return NextResponse.json({ error: "Invalid webhook signature." }, { status: 401 });
  }

  let body: any;
  try {
    body = JSON.parse(rawText);
  } catch {
    return NextResponse.json({ error: "Invalid JSON payload." }, { status: 400 });
  }

  const url = new URL(req.url);
  const explicitBusinessId =
    url.searchParams.get("businessId")?.trim() ||
    (typeof body?.businessId === "string" ? body.businessId.trim() : "");

  // Support both direct normalized payload and Meta Cloud API webhook envelope
  const inboundMessages: Array<{
    from: string;
    name?: string | null;
    text: string;
    messageId?: string | null;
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
  }

  if (inboundMessages.length === 0) {
    return NextResponse.json({ ok: true, processed: 0, results: [] });
  }

  // Reject mixed-channel Meta batches where entries carry conflicting channel bindings
  const distinctPhoneIds = new Set(inboundMessages.map((m) => m.phoneNumberId).filter(Boolean));
  const distinctRecipients = new Set(inboundMessages.map((m) => m.recipientPhone).filter(Boolean));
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
    phoneNumberId: inboundMessages[0].phoneNumberId ?? null,
    recipientPhone: inboundMessages[0].recipientPhone ?? null,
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
    const res = await processInboundMessagingTurn({
      businessId,
      channel: "whatsapp",
      fromPhone: item.from,
      customerName: item.name,
      text: item.text,
      externalMessageId: item.messageId,
    });
    results.push(res);
  }

  const firstFailure = results.find((r) => !r.ok);
  if (firstFailure && results.length === 1) {
    return NextResponse.json(firstFailure, { status: firstFailure.statusCode });
  }

  return NextResponse.json({
    ok: true,
    channel: "whatsapp",
    processed: results.length,
    results,
  });
}

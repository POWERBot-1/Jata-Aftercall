import { NextResponse } from "next/server";
import {
  processInboundMessagingTurn,
  verifyChannelWebhookHmac,
} from "@/lib/frontdesk-channels/adapters";
import { rateLimit } from "@/lib/rate-limit";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

function smsWebhookSecret(): string | null {
  const secret = process.env.FRONTDESK_SMS_WEBHOOK_SECRET || process.env.MESSAGING_WEBHOOK_SECRET || "";
  return secret.length >= 16 ? secret : null;
}

/**
 * Inbound Two-Way SMS Front Desk Adapter.
 *
 * Fail-closed security invariants:
 *  - Rejects with 503 when `FRONTDESK_SMS_WEBHOOK_SECRET` / `MESSAGING_WEBHOOK_SECRET` is unconfigured.
 *  - Rejects with 401 when HMAC-SHA256 signature verification fails over the raw request body.
 *  - Shares persistent customer memory with WhatsApp & Website Chat by normalized E.164 phone.
 */
export async function POST(req: Request) {
  const rl = rateLimit(req, { key: "ai-channel-sms", max: 60, windowMs: 60_000 });
  if (!rl.allowed) return rl.response!;

  const secret = smsWebhookSecret();
  if (!secret) {
    return NextResponse.json(
      { error: "SMS Front Desk webhook is not configured on this deployment.", code: "PROVIDER_UNCONFIGURED" },
      { status: 503 },
    );
  }

  const rawText = await req.text();
  if (rawText.length > 32_768) {
    return NextResponse.json({ error: "Payload too large." }, { status: 413 });
  }

  const sig = req.headers.get("x-signature") || req.headers.get("x-hub-signature-256") || req.headers.get("x-webhook-signature");
  if (!verifyChannelWebhookHmac(rawText, sig, secret)) {
    return NextResponse.json({ error: "Invalid SMS webhook signature." }, { status: 401 });
  }

  let body: any;
  try {
    body = JSON.parse(rawText);
  } catch {
    return NextResponse.json({ error: "Invalid JSON payload." }, { status: 400 });
  }

  const url = new URL(req.url);
  const businessId = url.searchParams.get("businessId")?.trim() || (typeof body?.businessId === "string" ? body.businessId.trim() : "");
  const from = typeof body?.from === "string" ? body.from.trim() : "";
  const text = typeof body?.text === "string" ? body.text.trim() : typeof body?.message === "string" ? body.message.trim() : "";
  const messageId = typeof body?.messageId === "string" ? body.messageId.trim() : typeof body?.id === "string" ? body.id.trim() : null;

  if (!businessId || !from || !text) {
    return NextResponse.json({ error: "businessId, from, and text are required." }, { status: 400 });
  }

  const result = await processInboundMessagingTurn({
    businessId,
    channel: "sms",
    fromPhone: from,
    customerName: typeof body?.customerName === "string" ? body.customerName : null,
    text,
    externalMessageId: messageId,
  });

  return NextResponse.json(result, { status: result.statusCode });
}

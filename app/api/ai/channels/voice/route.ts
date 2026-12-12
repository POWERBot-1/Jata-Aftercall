import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { assertBusinessRole } from "@/lib/tenant";
import { processVoiceFrontDeskTurn } from "@/lib/frontdesk-channels/adapters";
import { rateLimit } from "@/lib/rate-limit";
import { logAudit } from "@/lib/audit";
import { tenantChannelQuotas } from "@/lib/orchestration/reliability";
import { newCorrelationId } from "@/lib/integration/contracts";
import type { VoiceLanguage } from "@/lib/voice/types";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * Voice Front Desk Receptionist Bridge Endpoint.
 *
 * - Authenticated business managers/owners/admins (`manage_settings`) can run private voice
 *   simulation turns (`preview: true`) to verify Kiswahili/English switching, Business Brain
 *   grounding, and human transfer behavior.
 * - Live telephone turns enforce the `AI_FRONT_DESK_VOICE` (KES 3,999/month) entitlement
 *   and report Telnyx DID/KYC readiness truthfully without ever granting Voice to KES 499 Starter.
 * - Emits durable audit records on both executed turns and entitlement denials without logging PII.
 */
export async function POST(req: Request) {
  try {
    const rl = rateLimit(req, { key: "ai-channel-voice", max: 40, windowMs: 60_000 });
    if (!rl.allowed) return rl.response!;

    const user = await getCurrentUser().catch(() => null);
    if (!user) {
      return NextResponse.json({ error: "Authentication required." }, { status: 401 });
    }

    let body: Record<string, unknown>;
    try {
      const parsed = await req.json();
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        return NextResponse.json({ error: "Invalid JSON payload." }, { status: 400 });
      }
      body = parsed as Record<string, unknown>;
    } catch {
      return NextResponse.json({ error: "Invalid JSON payload." }, { status: 400 });
    }

    const { businessId, callId, callerPhone, transcript, language, turnIndex, interrupted, preview } = body;

    if (!businessId || typeof businessId !== "string" || !transcript || typeof transcript !== "string") {
      return NextResponse.json({ error: "businessId and transcript are required." }, { status: 400 });
    }

    const roleCheck = await assertBusinessRole({
      userId: user.id,
      businessId: businessId.trim(),
      userRole: user.role,
      action: "manage_settings",
    });
    if (!roleCheck.allowed) {
      await logAudit({
        actorId: user.id,
        action: "AI_VOICE_TURN_DENIED",
        targetType: "FRONTDESK_VOICE_CHANNEL",
        targetId: businessId.trim(),
        metadata: {
          businessId: businessId.trim(),
          actorRole: roleCheck.role,
          preview: Boolean(preview),
          statusCode: 403,
          code: "FORBIDDEN",
        },
      }).catch(() => undefined);
      return NextResponse.json({ error: "Forbidden — insufficient permissions." }, { status: 403 });
    }

    const resolvedCallId =
      typeof callId === "string" && callId.trim() ? callId.trim() : `call_${Date.now()}`;
    const isPreview = Boolean(preview);
    const correlationId = req.headers.get("x-correlation-id")?.trim() || newCorrelationId("voice");

    const quota = tenantChannelQuotas.acquire(businessId.trim(), "voice", "telnyx_voice");
    if (quota.allowed === false) {
      return NextResponse.json(
        { ok: false, error: quota.message, code: quota.code },
        { status: 429, headers: { "x-correlation-id": correlationId } },
      );
    }

    try {
      const result = await processVoiceFrontDeskTurn({
        businessId: businessId.trim(),
        callId: resolvedCallId,
        callerPhone: typeof callerPhone === "string" ? callerPhone : null,
        transcript: transcript.trim(),
        language: (language === "sw" ? "sw" : "en") as VoiceLanguage,
        turnIndex: typeof turnIndex === "number" ? turnIndex : 0,
        interrupted: Boolean(interrupted),
        allowSimulationPreview: isPreview,
      });

      await logAudit({
        actorId: user.id,
        action: result.ok ? "AI_VOICE_TURN_EXECUTED" : "AI_VOICE_TURN_DENIED",
        targetType: "FRONTDESK_VOICE_CHANNEL",
        targetId: result.conversationId || resolvedCallId,
        metadata: {
          businessId: businessId.trim(),
          actorRole: roleCheck.role,
          preview: isPreview,
          statusCode: result.statusCode,
          code: result.code ?? null,
          intent: result.intent ?? null,
          bargeInHandled: Boolean(result.bargeInHandled),
          lifecycleState: result.lifecycleState ?? null,
          correlationId,
        },
      }).catch(() => undefined);

      return NextResponse.json(
        { ...result, correlationId },
        { status: result.statusCode, headers: { "x-correlation-id": correlationId } },
      );
    } finally {
      quota.release();
    }
  } catch (err: unknown) {
    console.error("[api/ai/channels/voice POST] Voice front desk turn failed:", err);
    return NextResponse.json(
      { ok: false, error: "Unable to process voice front desk turn. Please try again." },
      { status: 500 },
    );
  }
}

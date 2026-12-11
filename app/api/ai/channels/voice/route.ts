import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { canAccessBusiness } from "@/lib/tenant";
import { processVoiceFrontDeskTurn } from "@/lib/frontdesk-channels/adapters";
import { rateLimit } from "@/lib/rate-limit";
import type { VoiceLanguage } from "@/lib/voice/types";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * Voice Front Desk Receptionist Bridge Endpoint.
 *
 * - Authenticated business owners can run private voice simulation turns (`preview: true`)
 *   to verify Kiswahili/English switching, Business Brain grounding, and human transfer behavior.
 * - Live telephone turns enforce the `AI_FRONT_DESK_VOICE` (KES 3,999/month) entitlement
 *   and report Telnyx DID/KYC readiness truthfully without ever granting Voice to KES 499 Starter.
 */
export async function POST(req: Request) {
  const rl = rateLimit(req, { key: "ai-channel-voice", max: 40, windowMs: 60_000 });
  if (!rl.allowed) return rl.response!;

  const user = await getCurrentUser().catch(() => null);
  const body = await req.json().catch(() => ({}));
  const { businessId, callId, callerPhone, transcript, language, turnIndex, interrupted, preview } = body || {};

  if (!businessId || typeof businessId !== "string" || !transcript || typeof transcript !== "string") {
    return NextResponse.json({ error: "businessId and transcript are required." }, { status: 400 });
  }

  // Require authentication (owner/admin session) so anonymous callers cannot probe voice orchestration directly
  if (!user) {
    return NextResponse.json({ error: "Authentication required." }, { status: 401 });
  }
  const allowed = await canAccessBusiness(user.id, businessId, user.role);
  if (!allowed) {
    return NextResponse.json({ error: "Forbidden — tenant isolation enforced." }, { status: 403 });
  }

  const result = await processVoiceFrontDeskTurn({
    businessId,
    callId: typeof callId === "string" && callId.trim() ? callId.trim() : `call_${Date.now()}`,
    callerPhone: typeof callerPhone === "string" ? callerPhone : null,
    transcript: transcript.trim(),
    language: (language === "sw" ? "sw" : "en") as VoiceLanguage,
    turnIndex: typeof turnIndex === "number" ? turnIndex : 0,
    interrupted: Boolean(interrupted),
    allowSimulationPreview: Boolean(preview),
  });

  return NextResponse.json(result, { status: result.statusCode });
}

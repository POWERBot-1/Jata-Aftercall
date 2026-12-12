import "server-only";
import { NextResponse } from "next/server";
import { getSession } from "@/lib/auth";
import { guardTenantMutation } from "@/lib/tenant";
import { SAFE_ERRORS } from "@/lib/safeError";
import { createPrismaVoiceEventStore } from "@/lib/voice/call-events";
import { placeOutboundVoiceCall } from "@/lib/voice/outbound";
import { AUDIT_ACTIONS, recordVoiceAuditEvent } from "@/lib/voice/audit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Authenticated, tenant-isolated outbound Telnyx voice call endpoint.
 *
 * Enforces: session auth -> tenant ownership (`guardTenantMutation`) -> fail-closed
 * readiness & outbound gate -> commercial entitlement -> business safety policy ->
 * tenant-bound caller-ID authorization -> destination validation -> idempotent Telnyx dial
 * -> durable audit record.
 */
export async function POST(request: Request) {
  const session = await getSession();
  if (!session) {
    await recordVoiceAuditEvent({
      action: AUDIT_ACTIONS.VOICE_OUTBOUND_CALL_DENIED,
      direction: "OUTBOUND",
      reason: "UNAUTHENTICATED",
    });
    return NextResponse.json({ ok: false, error: SAFE_ERRORS.signIn }, { status: 401 });
  }

  let body: Record<string, unknown>;
  try {
    const parsed = await request.json();
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return NextResponse.json({ ok: false, error: "INVALID_REQUEST_BODY" }, { status: 400 });
    }
    body = parsed as Record<string, unknown>;
  } catch {
    return NextResponse.json({ ok: false, error: "INVALID_JSON" }, { status: 400 });
  }

  const businessId = typeof body.businessId === "string" ? body.businessId.trim() : "";
  const guard = await guardTenantMutation(session, businessId || null);
  if (!guard.ok) {
    await recordVoiceAuditEvent({
      action: AUDIT_ACTIONS.VOICE_OUTBOUND_CALL_DENIED,
      actorId: session.userId,
      businessId: businessId || null,
      direction: "OUTBOUND",
      reason: guard.status === 403 ? "TENANT_FORBIDDEN" : "TENANT_GUARD_REJECTED",
    });
    return NextResponse.json({ ok: false, error: guard.error }, { status: guard.status });
  }

  const to = typeof body.to === "string" ? body.to.trim() : "";
  if (!to) {
    return NextResponse.json({ ok: false, error: "MISSING_DESTINATION", reason: "INVALID_DESTINATION" }, { status: 400 });
  }

  let store;
  try {
    store = createPrismaVoiceEventStore();
  } catch {
    return NextResponse.json({ ok: false, error: "VOICE_STORE_UNAVAILABLE" }, { status: 503 });
  }

  const headerIdempotencyKey = request.headers.get("idempotency-key")?.trim() || null;
  const bodyIdempotencyKey = typeof body.idempotencyKey === "string" ? body.idempotencyKey.trim() || null : null;

  const result = await placeOutboundVoiceCall(
    {
      businessId,
      actorId: session.userId,
      to,
      from: typeof body.from === "string" ? body.from : null,
      fromDisplayName: typeof body.fromDisplayName === "string" ? body.fromDisplayName : null,
      idempotencyKey: bodyIdempotencyKey ?? headerIdempotencyKey,
      attachMediaStream: body.attachMediaStream === true,
      timeoutSeconds: typeof body.timeoutSeconds === "number" ? body.timeoutSeconds : undefined,
      maxCallSeconds: typeof body.maxCallSeconds === "number" ? body.maxCallSeconds : undefined,
    },
    { store },
  );

  if (result.ok === false) {
    return NextResponse.json(
      { ok: false, error: result.error, reason: result.reason },
      { status: result.httpStatus },
    );
  }

  return NextResponse.json(
    {
      ok: true,
      callControlId: result.callControlId,
      callSessionId: result.callSessionId,
      callLegId: result.callLegId,
      from: result.from,
      to: result.to,
      direction: result.direction,
      state: result.state,
      deduped: result.deduped,
    },
    { status: result.httpStatus },
  );
}

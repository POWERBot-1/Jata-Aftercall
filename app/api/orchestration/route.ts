import { NextResponse } from "next/server";
import { getSession } from "@/lib/auth";
import { canAccessBusiness, getBusinessRoleForUser } from "@/lib/tenant";
import {
  getSharedOrchestrationContext,
  orchestrateTask,
} from "@/lib/orchestration/masterOrchestrator";
import type { JataActorRole } from "@/lib/integration/contracts";

export const dynamic = "force-dynamic";

function mapBusinessRoleToActorRole(role: string | null): JataActorRole | null {
  if (role === "OWNER" || role === "ADMIN" || role === "MANAGER" || role === "STAFF") {
    return role;
  }
  return null;
}

/**
 * GET /api/orchestration?businessId=<id>
 *
 * Returns the unified, tenant-isolated Master Orchestration context combining Website Studio,
 * AI Front Desk, commercial entitlements, channel readiness, registered capabilities, and
 * durable cross-product audit traces for the authenticated business member.
 */
export async function GET(request: Request) {
  const session = await getSession();
  if (!session) {
    return NextResponse.json({ error: "Please sign in to continue." }, { status: 401 });
  }

  const { searchParams } = new URL(request.url);
  const businessId = searchParams.get("businessId")?.trim() || "";
  if (!businessId) {
    return NextResponse.json({ error: "businessId is required." }, { status: 400 });
  }

  const allowed = await canAccessBusiness(session.userId, businessId, session.role);
  if (!allowed) {
    return NextResponse.json(
      { error: "Forbidden — tenant isolation prevents cross-business orchestration access." },
      { status: 403 },
    );
  }

  try {
    const context = await getSharedOrchestrationContext(businessId);
    return NextResponse.json({ ok: true, context });
  } catch (err) {
    console.error("[api/orchestration GET] Could not load orchestration context:", err);
    return NextResponse.json(
      { error: "Unable to load orchestration context. Please try again." },
      { status: 500 },
    );
  }
}

/**
 * POST /api/orchestration
 *
 * Central authenticated execution endpoint for Master Orchestration tasks.
 * Never trusts client-supplied roles; always resolves server-side business membership role.
 */
export async function POST(request: Request) {
  const session = await getSession();
  if (!session) {
    return NextResponse.json({ error: "Please sign in to continue." }, { status: 401 });
  }

  let body: Record<string, unknown>;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON payload." }, { status: 400 });
  }

  const businessId = typeof body.businessId === "string" ? body.businessId.trim() : "";
  const capability = typeof body.capability === "string" ? body.capability.trim() : "";
  const idempotencyKey = typeof body.idempotencyKey === "string" ? body.idempotencyKey.trim() : undefined;
  const correlationId = typeof body.correlationId === "string" ? body.correlationId.trim() : undefined;
  const payload =
    body.payload && typeof body.payload === "object" && !Array.isArray(body.payload)
      ? (body.payload as Record<string, unknown>)
      : {};

  if (!businessId || !capability) {
    return NextResponse.json({ error: "businessId and capability are required." }, { status: 400 });
  }

  const allowed = await canAccessBusiness(session.userId, businessId, session.role);
  if (!allowed) {
    return NextResponse.json(
      { error: "Forbidden — tenant isolation prevents cross-business orchestration execution." },
      { status: 403 },
    );
  }

  const memberRole = await getBusinessRoleForUser(businessId, session);
  const actorRole = mapBusinessRoleToActorRole(memberRole);
  if (!actorRole) {
    return NextResponse.json(
      { error: "Your role does not permit executing Master Orchestration tasks." },
      { status: 403 },
    );
  }

  const result = await orchestrateTask({
    capability,
    tenantId: businessId,
    actorId: session.userId,
    actorRole,
    idempotencyKey,
    correlationId,
    highRiskAuthorized: actorRole === "OWNER" || actorRole === "ADMIN",
    payload,
  });

  return NextResponse.json(result, { status: result.statusCode });
}

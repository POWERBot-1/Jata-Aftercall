/**
 * POST /api/automation/workflows/:id/toggle — enable or disable a workflow.
 *
 * Enabling is its own permissioned step (automation.enable is OWNER/ADMIN only) because a
 * workflow that runs on platform events is a standing authorization, not a document edit.
 */
import { NextResponse } from "next/server";
import { getSession } from "@/lib/auth";
import { rateLimitByIdentity } from "@/lib/rate-limit";
import { scopeForSession, toggleWorkflow } from "@/lib/automation/service";

export const dynamic = "force-dynamic";

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const session = await getSession();
  if (!session) return NextResponse.json({ error: "Authentication required." }, { status: 401 });

  let body: Record<string, unknown> = {};
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }
  const businessId = typeof body.businessId === "string" ? body.businessId.trim() : "";
  const enabled = body.enabled === true;

  const rate = rateLimitByIdentity(`${session.userId}:${businessId}`, { key: "automation_workflow_toggle", max: 20, windowMs: 60_000 });
  if (!rate.allowed) return NextResponse.json({ error: "Too many workflow changes. Try again shortly." }, { status: 429 });

  const scoped = await scopeForSession({
    session,
    businessId,
    operation: enabled ? "automation.workflows.enable" : "automation.workflows.disable",
    action: enabled ? "automation.enable" : "automation.author",
    permission: "configure",
  });
  if (scoped.ok === false) return NextResponse.json({ error: scoped.error, code: scoped.code }, { status: scoped.status });

  const { id } = await params;
  const result = await toggleWorkflow({
    scope: scoped.data.scope,
    correlationId: scoped.data.correlationId,
    workflowId: id,
    enabled,
  });
  if (result.ok === false) return NextResponse.json({ error: result.error, code: result.code }, { status: result.status });
  return NextResponse.json(result.data);
}

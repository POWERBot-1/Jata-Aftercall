/**
 * POST /api/automation/workflows/:id/run — run an enabled workflow once, on demand.
 *
 * A manual run still goes through the engine's full authorization gate per node and still
 * writes a run row, so a failed manual test is as auditable as a production trigger.
 */
import { NextResponse } from "next/server";
import { getSession } from "@/lib/auth";
import { rateLimitByIdentity } from "@/lib/rate-limit";
import { runWorkflowManually, scopeForSession } from "@/lib/automation/service";

export const dynamic = "force-dynamic";

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const session = await getSession();
  if (!session) return NextResponse.json({ error: "Authentication required." }, { status: 401 });

  let body: Record<string, unknown> = {};
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    body = {};
  }
  const businessId = typeof body.businessId === "string" ? body.businessId.trim() : "";

  const rate = rateLimitByIdentity(`${session.userId}:${businessId}`, { key: "automation_workflow_run", max: 10, windowMs: 60_000 });
  if (!rate.allowed) return NextResponse.json({ error: "Manual runs are rate limited. Try again shortly." }, { status: 429 });

  const scoped = await scopeForSession({
    session,
    businessId,
    operation: "automation.workflows.run",
    action: "automation.execute",
    permission: "configure",
  });
  if (scoped.ok === false) return NextResponse.json({ error: scoped.error, code: scoped.code }, { status: scoped.status });

  const { id } = await params;
  const payload =
    body.payload && typeof body.payload === "object" && !Array.isArray(body.payload)
      ? (body.payload as Record<string, unknown>)
      : {};
  const result = await runWorkflowManually({
    scope: scoped.data.scope,
    correlationId: scoped.data.correlationId,
    workflowId: id,
    payload,
  });
  if (result.ok === false) return NextResponse.json({ error: result.error, code: result.code }, { status: result.status });
  return NextResponse.json(result.data);
}

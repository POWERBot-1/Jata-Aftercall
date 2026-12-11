/**
 * GET    /api/automation/workflows/:id — one workflow with its recent runs.
 * PATCH  /api/automation/workflows/:id — rename, re-describe or save a new definition.
 * DELETE /api/automation/workflows/:id — archive it (run history is retained).
 */
import { NextResponse } from "next/server";
import { getSession } from "@/lib/auth";
import { rateLimitByIdentity } from "@/lib/rate-limit";
import { deleteWorkflow, getWorkflow, scopeForSession, updateWorkflow } from "@/lib/automation/service";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ id: string }> };

/**
 * Resolve the session, the tenant and the caller's authorization for one workflow route.
 * `businessId` comes from the JSON body for writes and the query string for reads, and in both
 * cases lib/tenant.ts decides whether the caller may act on it.
 */
async function resolve(
  req: Request,
  params: Params,
  operation: string,
  action: "automation.read" | "automation.author",
  permission: "read" | "configure",
  body?: Record<string, unknown>,
) {
  const session = await getSession();
  if (!session) return { error: NextResponse.json({ error: "Authentication required." }, { status: 401 }) };
  const { id } = await params.params;
  const businessId =
    (typeof body?.businessId === "string" ? body.businessId.trim() : "") ||
    new URL(req.url).searchParams.get("businessId") ||
    "";
  const scoped = await scopeForSession({ session, businessId, operation, action, permission });
  if (scoped.ok === false) return { error: NextResponse.json({ error: scoped.error, code: scoped.code }, { status: scoped.status }) };
  return { id, ...scoped.data };
}

export async function GET(req: Request, params: Params) {
  const resolved = await resolve(req, params, "automation.workflows.get", "automation.read", "read");
  if ("error" in resolved) return resolved.error;
  const result = await getWorkflow(resolved.scope, resolved.id);
  if (result.ok === false) return NextResponse.json({ error: result.error, code: result.code }, { status: result.status });
  return NextResponse.json(result.data);
}

export async function PATCH(req: Request, params: Params) {
  const session = await getSession();
  if (!session) return NextResponse.json({ error: "Authentication required." }, { status: 401 });

  let body: Record<string, unknown> = {};
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }
  const businessId = typeof body.businessId === "string" ? body.businessId.trim() : "";
  const rate = rateLimitByIdentity(`${session.userId}:${businessId}`, { key: "automation_workflow_update", max: 40, windowMs: 60_000 });
  if (!rate.allowed) return NextResponse.json({ error: "Too many workflow changes. Try again shortly." }, { status: 429 });

  const scoped = await scopeForSession({ session, businessId, operation: "automation.workflows.update", action: "automation.author", permission: "configure" });
  if (scoped.ok === false) return NextResponse.json({ error: scoped.error, code: scoped.code }, { status: scoped.status });

  const { id } = await params.params;
  const result = await updateWorkflow({
    scope: scoped.data.scope,
    correlationId: scoped.data.correlationId,
    workflowId: id,
    patch: {
      name: typeof body.name === "string" ? body.name : undefined,
      description: typeof body.description === "string" ? body.description : undefined,
      definition: body.definition,
    },
  });
  if (result.ok === false) return NextResponse.json({ error: result.error, code: result.code }, { status: result.status });
  return NextResponse.json(result.data);
}

export async function DELETE(req: Request, params: Params) {
  const resolved = await resolve(req, params, "automation.workflows.archive", "automation.author", "configure");
  if ("error" in resolved) return resolved.error;
  const result = await deleteWorkflow({
    scope: resolved.scope,
    correlationId: resolved.correlationId,
    workflowId: resolved.id,
  });
  if (result.ok === false) return NextResponse.json({ error: result.error, code: result.code }, { status: result.status });
  return NextResponse.json(result.data);
}

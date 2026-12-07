/**
 * GET  /api/automation/workflows — list this tenant's workflows.
 * POST /api/automation/workflows — create one from a definition or a template.
 *
 * Both handlers resolve the tenant from the session, never from a client-supplied business id
 * alone: `scopeForSession` asks lib/tenant.ts whether the caller may act on that business and
 * then the platform authorization broker whether the role may perform the action.
 */
import { NextResponse } from "next/server";
import { getSession } from "@/lib/auth";
import { rateLimitByIdentity } from "@/lib/rate-limit";
import { createFromTemplate, createWorkflow, listWorkflows, scopeForSession } from "@/lib/automation/service";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const session = await getSession();
  if (!session) return NextResponse.json({ error: "Authentication required." }, { status: 401 });

  const businessId = new URL(req.url).searchParams.get("businessId") ?? "";
  const scoped = await scopeForSession({ session, businessId, operation: "automation.workflows.list", action: "automation.read", permission: "read" });
  if (scoped.ok === false) return NextResponse.json({ error: scoped.error, code: scoped.code }, { status: scoped.status });

  const workflows = await listWorkflows(scoped.data.scope);
  return NextResponse.json({ workflows });
}

export async function POST(req: Request) {
  const session = await getSession();
  if (!session) return NextResponse.json({ error: "Authentication required." }, { status: 401 });

  let body: Record<string, unknown>;
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  const businessId = typeof body.businessId === "string" ? body.businessId.trim() : "";
  const rate = rateLimitByIdentity(`${session.userId}:${businessId}`, { key: "automation_workflow_create", max: 20, windowMs: 60_000 });
  if (!rate.allowed) return NextResponse.json({ error: "Too many workflow changes. Try again shortly." }, { status: 429 });

  const scoped = await scopeForSession({ session, businessId, operation: "automation.workflows.create", action: "automation.author", permission: "configure" });
  if (scoped.ok === false) return NextResponse.json({ error: scoped.error, code: scoped.code }, { status: scoped.status });

  if (typeof body.templateKey === "string") {
    const result = await createFromTemplate({
      scope: scoped.data.scope,
      correlationId: scoped.data.correlationId,
      templateKey: body.templateKey,
      name: typeof body.name === "string" ? body.name : undefined,
    });
    if (result.ok === false) return NextResponse.json({ error: result.error, code: result.code }, { status: result.status });
    return NextResponse.json(result.data, { status: 201 });
  }

  const result = await createWorkflow({
    scope: scoped.data.scope,
    correlationId: scoped.data.correlationId,
    name: typeof body.name === "string" ? body.name : "",
    description: typeof body.description === "string" ? body.description : null,
    definition: body.definition,
    enabled: false,
  });
  if (result.ok === false) return NextResponse.json({ error: result.error, code: result.code }, { status: result.status });
  return NextResponse.json(result.data, { status: 201 });
}

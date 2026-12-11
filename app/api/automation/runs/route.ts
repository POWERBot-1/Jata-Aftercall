/** GET /api/automation/runs — the tenant's recent automation runs (optionally per workflow). */
import { NextResponse } from "next/server";
import { getSession } from "@/lib/auth";
import { listRuns, scopeForSession } from "@/lib/automation/service";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const session = await getSession();
  if (!session) return NextResponse.json({ error: "Authentication required." }, { status: 401 });
  const url = new URL(req.url);
  const businessId = url.searchParams.get("businessId") ?? "";
  const workflowId = url.searchParams.get("workflowId");
  const scoped = await scopeForSession({ session, businessId, operation: "automation.runs.list", action: "automation.read", permission: "read" });
  if (scoped.ok === false) return NextResponse.json({ error: scoped.error, code: scoped.code }, { status: scoped.status });
  const runs = await listRuns(scoped.data.scope, workflowId);
  return NextResponse.json({ runs });
}

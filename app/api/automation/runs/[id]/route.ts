/** GET /api/automation/runs/:id — one run with its step trace. */
import { NextResponse } from "next/server";
import { getSession } from "@/lib/auth";
import { getRun, scopeForSession } from "@/lib/automation/service";

export const dynamic = "force-dynamic";

export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const session = await getSession();
  if (!session) return NextResponse.json({ error: "Authentication required." }, { status: 401 });
  const businessId = new URL(req.url).searchParams.get("businessId") ?? "";
  const scoped = await scopeForSession({ session, businessId, operation: "automation.runs.get", action: "automation.read", permission: "read" });
  if (scoped.ok === false) return NextResponse.json({ error: scoped.error, code: scoped.code }, { status: scoped.status });
  const { id } = await params;
  const result = await getRun(scoped.data.scope, id);
  if (result.ok === false) return NextResponse.json({ error: result.error, code: result.code }, { status: result.status });
  return NextResponse.json(result.data);
}

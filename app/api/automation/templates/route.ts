/** GET /api/automation/templates — the ready-made workflows an owner can start from. */
import { NextResponse } from "next/server";
import { getSession } from "@/lib/auth";
import { listTemplates, scopeForSession } from "@/lib/automation/service";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const session = await getSession();
  if (!session) return NextResponse.json({ error: "Authentication required." }, { status: 401 });
  const businessId = new URL(req.url).searchParams.get("businessId") ?? "";
  const scoped = await scopeForSession({ session, businessId, operation: "automation.templates.list", action: "automation.read", permission: "read" });
  if (scoped.ok === false) return NextResponse.json({ error: scoped.error, code: scoped.code }, { status: scoped.status });
  return NextResponse.json({ templates: await listTemplates() });
}

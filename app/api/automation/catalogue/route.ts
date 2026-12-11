/** GET /api/automation/catalogue — the node palette with each node's required action. */
import { NextResponse } from "next/server";
import { getSession } from "@/lib/auth";
import { listCatalogue, scopeForSession } from "@/lib/automation/service";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const session = await getSession();
  if (!session) return NextResponse.json({ error: "Authentication required." }, { status: 401 });
  const businessId = new URL(req.url).searchParams.get("businessId") ?? "";
  const scoped = await scopeForSession({ session, businessId, operation: "automation.catalogue.list", action: "automation.read", permission: "read" });
  if (scoped.ok === false) return NextResponse.json({ error: scoped.error, code: scoped.code }, { status: scoped.status });
  return NextResponse.json({ nodes: listCatalogue() });
}

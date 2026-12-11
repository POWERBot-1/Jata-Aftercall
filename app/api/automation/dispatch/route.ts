/**
 * POST /api/automation/dispatch — owner-triggered dispatch of this tenant's due events.
 *
 * This is the "run it now" counterpart to the scheduled worker. It exists because an owner who
 * has just built a workflow should be able to see it fire without waiting for the next cron
 * tick, and because a stuck queue should be recoverable by a human without shell access.
 *
 * The blast radius is deliberately small:
 *   - **Tenant-scoped.** It drains only events belonging to a business the caller may configure.
 *   - **Bounded.** A single call processes a handful of events, so it behaves like a button,
 *     not like a job runner.
 *   - **Owner-level only.** Dispatching executes workflows that can message customers and spend
 *     provider quota, so it requires the same permission as authoring them.
 *   - **Rate limited.** A caller cannot turn it into a loop.
 *
 * It cannot choose which event to run: it processes what is already due for the tenant. It is
 * a trigger, not a lever.
 */
import { NextResponse } from "next/server";
import { getSession } from "@/lib/auth";
import { rateLimitByIdentity } from "@/lib/rate-limit";
import { scopeForSession } from "@/lib/automation/service";
import { drainTenantEvents } from "@/lib/automation/dispatcher";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const headers = { "Cache-Control": "private, no-store" };

export async function POST(req: Request) {
  const session = await getSession();
  if (!session) {
    return NextResponse.json({ error: "Authentication required." }, { status: 401, headers });
  }

  let body: Record<string, unknown>;
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400, headers });
  }

  const businessId = typeof body.businessId === "string" ? body.businessId.trim() : "";
  if (!businessId) {
    return NextResponse.json({ error: "businessId is required." }, { status: 400, headers });
  }

  const rate = rateLimitByIdentity(`${session.userId}:${businessId}`, {
    key: "automation_dispatch",
    max: 10,
    windowMs: 60_000,
  });
  if (!rate.allowed) {
    return NextResponse.json({ error: "Too many dispatch requests. Try again shortly." }, { status: 429, headers });
  }

  const scoped = await scopeForSession({
    session,
    businessId,
    operation: "automation.dispatch",
    action: "automation.execute",
    permission: "configure",
  });
  if (scoped.ok === false) {
    return NextResponse.json({ error: scoped.error, code: scoped.code }, { status: scoped.status, headers });
  }

  try {
    const result = await drainTenantEvents({ tenantId: businessId, limit: 10 });
    return NextResponse.json(
      {
        processed: result.processed,
        skipped: result.skipped,
        runs: result.dispatches.flatMap((dispatch) =>
          dispatch.runs.map((run) => ({
            workflowId: run.workflowId,
            workflowName: run.workflowName,
            status: run.result.status,
            runId: run.result.runId,
          })),
        ),
      },
      { headers },
    );
  } catch {
    // Do not surface internal query text to the caller.
    return NextResponse.json({ error: "Dispatch failed." }, { status: 500, headers });
  }
}

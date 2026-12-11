/**
 * POST /api/cron/automation-worker — one durable automation worker pass.
 *
 * This is the deployment seam for the scheduler. The route does not register itself with any
 * cron service and does not enable anything by itself: it runs only when BOTH an explicit
 * enable flag is set AND the caller presents the shared secret. That is the same posture as
 * the existing agent-notification worker, and it is what keeps "the code exists" from
 * accidentally becoming "the scheduler is live".
 *
 * Safety properties:
 *   - **Disabled by default.** Without `AUTOMATION_WORKER_ENABLED=true` the route answers 503
 *     and does nothing, so a deployed build cannot start expending provider quota or firing
 *     workflows merely because it shipped.
 *   - **Shared secret, constant-time compare.** The secret must be 32–512 bytes; a shorter one
 *     is rejected rather than accepted as "good enough".
 *   - **Bounded work per call.** The pass claims a limited number of events, so a single HTTP
 *     invocation cannot run unboundedly and time out mid-dispatch holding leases.
 *   - **Safe to run concurrently.** Two overlapping calls compete for claims atomically; the
 *     database decides the winner. Overlapping invocations are slower, never wrong.
 *
 * Deliberately absent: any ability to choose a tenant, an event, or a workflow. The worker
 * picks up whatever is due. A caller can trigger a pass; a caller cannot steer one.
 */

import { timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { runWorkerPass, DEFAULT_LEASE_MS } from "@/lib/automation/worker";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const headers = { "Cache-Control": "private, no-store" };

function unavailable(reason: string) {
  return NextResponse.json({ error: "Automation worker unavailable.", reason }, { status: 503, headers });
}

function authorised(req: Request): "ok" | "disabled" | "denied" {
  if (process.env.AUTOMATION_WORKER_ENABLED !== "true") return "disabled";

  const secret = process.env.AUTOMATION_WORKER_SECRET ?? "";
  if (Buffer.byteLength(secret) < 32 || Buffer.byteLength(secret) > 512) return "disabled";

  const expected = Buffer.from(`Bearer ${secret}`);
  const provided = Buffer.from(req.headers.get("authorization") ?? "");
  if (expected.length !== provided.length) return "denied";
  return timingSafeEqual(expected, provided) ? "ok" : "denied";
}

export async function POST(req: Request) {
  const status = authorised(req);
  if (status === "disabled") return unavailable("not_enabled");
  if (status === "denied") return NextResponse.json({ error: "Access denied." }, { status: 401, headers });

  const owner =
    process.env.AUTOMATION_WORKER_ID?.trim().slice(0, 80) ||
    `worker_${process.pid}_${Date.now().toString(36)}`;

  try {
    const result = await runWorkerPass({
      identity: { owner, leaseMs: DEFAULT_LEASE_MS },
      eventLimit: 20,
      sweepLimit: 50,
      includeSchedules: process.env.AUTOMATION_WORKER_SCHEDULES !== "false",
    });

    return NextResponse.json(
      {
        owner: result.owner,
        durationMs: result.durationMs,
        recovered: result.sweep.recovered,
        deadLetteredOnRecovery: result.sweep.deadLettered,
        claimed: result.events.claimed,
        dispatched: result.events.dispatched,
        failed: result.events.failed,
        skipped: result.events.skipped,
        schedulesStarted: result.schedules.started,
        scheduleTenants: result.schedules.tenants,
      },
      { headers },
    );
  } catch (error) {
    // A worker failure is reported without leaking internals to the caller.
    return NextResponse.json(
      {
        error: "Automation worker pass failed.",
        code: error instanceof Error ? error.name : "UNKNOWN",
      },
      { status: 500, headers },
    );
  }
}

/** Cron services often probe with GET; answer honestly that this route is POST-only. */
export async function GET() {
  return NextResponse.json({ error: "Use POST to run an automation worker pass." }, { status: 405, headers });
}

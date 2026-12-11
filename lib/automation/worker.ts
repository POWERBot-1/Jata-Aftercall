/**
 * JATA AFTERCALL — durable automation worker.
 *
 * This is the piece that turns the dispatcher from a library into a running system. It has one
 * job per invocation: find events whose retry time has come, claim each one *atomically*, run
 * the workflows that subscribe to it, and record the outcome. Everything about it is shaped by
 * the fact that more than one worker may be running at the same time and that any of them may
 * be killed mid-dispatch.
 *
 * The four properties it exists to provide:
 *
 *   1. **At-most-one-claim.** A claim is a compare-and-set on `status`. Two workers racing the
 *      same row both call `updateMany`, exactly one matches `PENDING|FAILED`, and the loser
 *      sees `count: 0` and moves on. This is enforced by the database, not by a local lock that
 *      a second process cannot see.
 *   2. **Bounded lease.** A claim sets `leaseExpiresAt`. If the worker hangs, the row does not
 *      stay stuck: the lease expires and another worker may recover it.
 *   3. **Crash recovery.** A row left `PROCESSING` with an expired lease is swept back to
 *      `FAILED` with its attempt counted, so the normal retry path — and eventually `DEAD` —
 *      applies. An event is never silently lost because a process died holding it.
 *   4. **Observability.** Every pass returns counts, and every dispatch writes a platform audit
 *      record. An owner can answer "did my automation run, and if not, why?" without reading
 *      the database by hand.
 *
 * Deliberately *not* here: any business fact. The worker runs workflows; the workflows call
 * authorized JATA tools; the tools answer. The worker cannot invent a price, an order or a
 * delivery fee, because it never computes one.
 */

import prisma from "../db";
import { platformAudit, startTimer } from "../integration/audit";
import { dispatchEvent, drainTenantSchedules, type DispatchResult } from "./dispatcher";
import { createDefaultNodeExecutor } from "./nodes";
import type { WorkflowRunResult } from "./engine";

/** How long a claim is held before another worker may recover it. */
export const DEFAULT_LEASE_MS = 2 * 60 * 1000;
/** Events that have exhausted their attempts are marked DEAD and no longer retried. */
export const MAX_EVENT_ATTEMPTS = 5;

export type WorkerIdentity = {
  /** Stable name for this worker instance, recorded on every row it claims. */
  owner: string;
  leaseMs: number;
};

export type SweepResult = {
  /** Rows returned from an expired lease to the retry queue. */
  recovered: number;
  /** Rows that had exhausted their attempts and were marked DEAD during recovery. */
  deadLettered: number;
};

export type ClaimedEvent = {
  id: string;
  businessId: string;
  eventId: string;
  eventType: string;
  attempts: number;
};

export type ProcessResult = {
  claimed: number;
  dispatched: number;
  failed: number;
  deadLettered: number;
  skipped: number;
  dispatches: DispatchResult[];
  durationMs: number;
};

export type WorkerPassResult = {
  owner: string;
  sweep: SweepResult;
  events: ProcessResult;
  schedules: {
    tenants: number;
    started: number;
    results: Array<{ tenantId: string; workflowId: string; status: string; runId: string | null }>;
  };
  durationMs: number;
};

/**
 * Return events whose lease expired to the retry queue.
 *
 * A row is only recovered if it is still `PROCESSING` — if the original worker finished and
 * wrote DELIVERED/FAILED in the meantime, the guarded update matches nothing and the row is
 * left alone. That guard is what makes recovery safe to run concurrently with live work.
 */
export async function sweepExpiredLeases(params: {
  owner: string;
  now?: Date;
  limit?: number;
  businessIds?: string[];
}): Promise<SweepResult> {
  const now = params.now ?? new Date();
  const limit = Math.max(1, Math.min(params.limit ?? 50, 200));

  const stale = await prisma.integrationEventRecord.findMany({
    where: {
      status: "PROCESSING",
      leaseExpiresAt: { lt: now },
      ...(params.businessIds ? { businessId: { in: params.businessIds } } : {}),
    },
    orderBy: { leaseExpiresAt: "asc" },
    take: limit,
    select: { id: true, businessId: true, attempts: true },
  });

  let recovered = 0;
  let deadLettered = 0;

  for (const row of stale) {
    const nextAttempts = row.attempts + 1;
    const terminal = nextAttempts >= MAX_EVENT_ATTEMPTS;
    const claimed = await prisma.integrationEventRecord.updateMany({
      // Guard on the exact state we read, so a worker that finished in between wins.
      where: { id: row.id, status: "PROCESSING", leaseExpiresAt: { lt: now } },
      data: {
        status: terminal ? "DEAD" : "FAILED",
        attempts: { increment: 1 },
        lastError: "lease_expired",
        leaseOwner: null,
        leaseExpiresAt: null,
      },
    });
    if (claimed.count === 0) continue;
    recovered += 1;
    if (terminal) deadLettered += 1;

    platformAudit.record({
      source: "automation_engine",
      action: "worker.lease_recovered",
      outcome: terminal ? "FAILURE" : "SKIPPED",
      tenantId: row.businessId,
      actorRole: "SYSTEM",
      subjectType: "IntegrationEventRecord",
      subjectId: row.id,
      metadata: { owner: params.owner, attempts: nextAttempts, terminal },
    });
  }

  return { recovered, deadLettered };
}

/**
 * Claim up to `limit` due events across every tenant, atomically.
 *
 * Returns the rows this worker actually owns. Anything another worker claimed first is simply
 * absent from the result — which is the correct behaviour, not an error.
 */
export async function claimDueEvents(params: {
  identity: WorkerIdentity;
  now?: Date;
  limit?: number;
  businessIds?: string[];
}): Promise<ClaimedEvent[]> {
  const now = params.now ?? new Date();
  const limit = Math.max(1, Math.min(params.limit ?? 20, 100));

  const due = await prisma.integrationEventRecord.findMany({
    where: {
      direction: "OUTBOUND",
      availableAt: { lte: now },
      ...(params.businessIds ? { businessId: { in: params.businessIds } } : {}),
      // Two kinds of row are claimable: one nobody holds yet (PENDING/FAILED with no live
      // lease), and one whose holder's lease has expired. The second case matters because a
      // crashed worker leaves the row PROCESSING forever otherwise — the sweep recovers those,
      // but a caller that only drains (an owner's "process now") must be able to make progress
      // too, without waiting for the next scheduled sweep.
      OR: [
        { status: { in: ["PENDING", "FAILED"] }, leaseExpiresAt: null },
        { status: { in: ["PENDING", "FAILED"] }, leaseExpiresAt: { lte: now } },
        { status: "PROCESSING", leaseExpiresAt: { lte: now } },
      ],
    },
    orderBy: { availableAt: "asc" },
    take: limit,
    select: { id: true, businessId: true, eventId: true, eventType: true, attempts: true, status: true },
  });

  const claimed: ClaimedEvent[] = [];
  const leaseExpiresAt = new Date(now.getTime() + params.identity.leaseMs);

  for (const row of due) {
    const stealing = row.status === "PROCESSING";
    // Compare-and-set. The guard repeats the exact condition the row was selected under, so a
    // concurrent claim — or a live worker renewing or finishing this row — makes the update
    // match nothing and this worker moves on. Stealing an expired lease counts as a failed
    // attempt, exactly as the sweep would have counted it.
    const result = await prisma.integrationEventRecord.updateMany({
      where: {
        id: row.id,
        status: row.status,
        availableAt: { lte: now },
        leaseExpiresAt: stealing ? { lte: now } : undefined,
        OR: stealing ? undefined : [{ leaseExpiresAt: null }, { leaseExpiresAt: { lte: now } }],
      },
      data: {
        status: "PROCESSING",
        leaseOwner: params.identity.owner,
        leaseExpiresAt,
        ...(stealing ? { attempts: { increment: 1 }, lastError: "lease_expired" } : {}),
      },
    });
    if (result.count === 1) {
      claimed.push({
        id: row.id,
        businessId: row.businessId,
        eventId: row.eventId,
        eventType: row.eventType,
        attempts: row.attempts,
      });
    }
  }

  // Audit is tenant-scoped by design (a tenant may read its own trail and must not be able to
  // read another's), so a multi-tenant claim is recorded as one line per tenant rather than as
  // a single platform-wide record attributed to a synthetic tenant.
  const perTenant = new Map<string, number>();
  for (const event of claimed) perTenant.set(event.businessId, (perTenant.get(event.businessId) ?? 0) + 1);
  for (const [tenantId, count] of perTenant) {
    platformAudit.record({
      source: "automation_engine",
      action: "worker.claim",
      outcome: "SUCCESS",
      tenantId,
      actorRole: "SYSTEM",
      metadata: { owner: params.identity.owner, count },
    });
  }

  return claimed;
}

/**
 * Dispatch every claimed event, then release each lease.
 *
 * `dispatchEvent` already owns the DELIVERED/FAILED/DEAD transition, so this function only has
 * to make sure a claim is never left dangling: the `finally` clears the lease whatever happens,
 * including an unexpected throw from the dispatcher.
 */
export async function processClaimedEvents(params: {
  identity: WorkerIdentity;
  claimed: ClaimedEvent[];
  executor?: ReturnType<typeof createDefaultNodeExecutor>;
  now?: () => number;
}): Promise<ProcessResult> {
  const timer = startTimer();
  const dispatches: DispatchResult[] = [];
  let failed = 0;
  let skipped = 0;

  for (const event of params.claimed) {
    try {
      const result = await dispatchEvent({
        tenantId: event.businessId,
        eventRecordId: event.id,
        executor: params.executor,
        now: params.now,
      });
      dispatches.push(result);
      if (result.runs.some((run) => run.result.ok === false)) failed += 1;
      if (result.matchedWorkflows === 0) skipped += 1;
    } catch (error) {
      failed += 1;
      const nextAttempts = event.attempts + 1;
      const terminal = nextAttempts >= MAX_EVENT_ATTEMPTS;
      await prisma.integrationEventRecord
        .updateMany({
          where: { id: event.id, status: "PROCESSING", leaseOwner: params.identity.owner },
          data: {
            status: terminal ? "DEAD" : "FAILED",
            attempts: { increment: 1 },
            lastError: (error instanceof Error ? error.message : "dispatch_failed").slice(0, 500),
          },
        })
        .catch(() => undefined);
      platformAudit.record({
        source: "automation_engine",
        action: "worker.dispatch_failed",
        outcome: "FAILURE",
        tenantId: event.businessId,
        actorRole: "SYSTEM",
        subjectType: "IntegrationEventRecord",
        subjectId: event.id,
        metadata: { owner: params.identity.owner, terminal },
      });
    } finally {
      // Clear the claim on rows still held by this worker; rows the dispatcher moved to
      // DELIVERED/FAILED/DEAD no longer match the guard, which is correct.
      await prisma.integrationEventRecord
        .updateMany({
          where: { id: event.id, leaseOwner: params.identity.owner, status: "PROCESSING" },
          data: { leaseOwner: null, leaseExpiresAt: null },
        })
        .catch(() => undefined);
    }
  }

  const deadLettered = await prisma.integrationEventRecord.count({
    where: { id: { in: params.claimed.map((event) => event.id) }, status: "DEAD" },
  });

  return {
    claimed: params.claimed.length,
    dispatched: dispatches.length,
    failed,
    deadLettered,
    skipped,
    dispatches,
    durationMs: timer(),
  };
}

/** Run every due scheduled workflow for every tenant that has one. */
async function runSchedules(now: () => number): Promise<WorkerPassResult["schedules"]> {
  const tenants = await prisma.automationWorkflowTrigger.findMany({
    where: { kind: "SCHEDULE", isEnabled: true },
    select: { businessId: true },
    distinct: ["businessId"],
  });

  let started = 0;
  const results: WorkerPassResult["schedules"]["results"] = [];

  for (const { businessId } of tenants) {
    try {
      const drained = await drainTenantSchedules({ tenantId: businessId, now });
      started += drained.started;
      for (const entry of drained.results) {
        results.push({
          tenantId: businessId,
          workflowId: entry.workflowId,
          status: entry.result.status,
          runId: entry.result.runId,
        });
      }
    } catch {
      // One tenant's broken definition must not stop the whole pass.
      platformAudit.record({
        source: "automation_engine",
        action: "worker.schedule_failed",
        outcome: "FAILURE",
        tenantId: businessId,
        actorRole: "SYSTEM",
        metadata: {},
      });
    }
  }

  return { tenants: tenants.length, started, results };
}

/**
 * One full worker pass: recover stale leases, dispatch due events, fire due schedules.
 *
 * Designed to be called by a cron route or a long-lived loop. It is safe to invoke
 * concurrently with itself; the database decides who wins each claim.
 */
export async function runWorkerPass(params: {
  identity: WorkerIdentity;
  eventLimit?: number;
  sweepLimit?: number;
  now?: () => number;
  executor?: ReturnType<typeof createDefaultNodeExecutor>;
  includeSchedules?: boolean;
  businessIds?: string[];
}): Promise<WorkerPassResult> {
  const timer = startTimer();
  const now = params.now ?? (() => Date.now());
  const nowDate = new Date(now());

  const sweep = await sweepExpiredLeases({
    owner: params.identity.owner,
    now: nowDate,
    limit: params.sweepLimit,
    businessIds: params.businessIds,
  });

  const claimed = await claimDueEvents({
    identity: params.identity,
    now: nowDate,
    limit: params.eventLimit,
    businessIds: params.businessIds,
  });
  const events = await processClaimedEvents({
    identity: params.identity,
    claimed,
    executor: params.executor,
    now,
  });

  const schedules =
    params.includeSchedules === false
      ? { tenants: 0, started: 0, results: [] }
      : await runSchedules(now);

  const result: WorkerPassResult = {
    owner: params.identity.owner,
    sweep,
    events,
    schedules,
    durationMs: timer(),
  };

  // A pass summary belongs to the tenants it touched. Tenants with no activity in this pass
  // get no record, which keeps the trail meaningful rather than filling it with "nothing
  // happened" lines.
  const touched = new Set<string>();
  for (const dispatch of events.dispatches) touched.add(dispatch.tenantId);
  for (const scheduled of schedules.results) touched.add(scheduled.tenantId);
  for (const tenantId of touched) {
    platformAudit.record({
      source: "automation_engine",
      action: "worker.pass",
      outcome: "SUCCESS",
      tenantId,
      actorRole: "SYSTEM",
      durationMs: result.durationMs,
      metadata: {
        owner: params.identity.owner,
        recovered: sweep.recovered,
        claimedTenantEvents: events.dispatches.filter((dispatch) => dispatch.tenantId === tenantId).length,
        schedulesStarted: schedules.results.filter((entry) => entry.tenantId === tenantId).length,
      },
    });
  }

  return result;
}

export type { WorkflowRunResult };

/**
 * JATA AFTERCALL — Automation Engine dispatcher.
 *
 * Bridges the durable event outbox to workflow execution:
 *
 *   pending IntegrationEventRecord (OUTBOUND, this tenant)
 *        → match enabled EVENT triggers by event type
 *        → load + validate the workflow
 *        → execute with the event payload
 *        → mark the event DELIVERED, or FAILED with attempt count
 *
 * Two invariants this module exists to protect:
 *   1. An event for tenant A can only ever start workflows owned by tenant A. The query is
 *      scoped by `businessId` on both the event and the workflow.
 *   2. A duplicate delivery is absorbed by the run-level unique (businessId, idempotencyKey);
 *      the dispatcher does not need to be exactly-once to be safe.
 */

import prisma from "../db";
import type { TenantScope } from "../integration/contracts";
import { platformAudit, startTimer } from "../integration/audit";
import { executeWorkflow, backoffMs, type WorkflowRunResult } from "./engine";
import { createDefaultNodeExecutor } from "./nodes";
import { eventTypeMatches } from "../integration/contracts";
import { prismaWorkflowRunPersistence } from "./persistence";
import { validateWorkflowDefinition, type WorkflowDefinition } from "./workflow";

export type DispatchResult = {
  tenantId: string;
  eventId: string;
  eventType: string;
  matchedWorkflows: number;
  runs: Array<{ workflowId: string; workflowName: string; result: WorkflowRunResult }>;
  skipped: Array<{ workflowId: string; reason: string }>;
  durationMs: number;
};

const MAX_WORKFLOWS_PER_EVENT = 10;

/** Execute every enabled workflow for this tenant that subscribes to this event. */
export async function dispatchEvent(params: {
  tenantId: string;
  eventRecordId: string;
  executor?: ReturnType<typeof createDefaultNodeExecutor>;
  now?: () => number;
}): Promise<DispatchResult> {
  const timer = startTimer();
  const now = params.now ?? (() => Date.now());

  const record = await prisma.integrationEventRecord.findFirst({
    where: { id: params.eventRecordId, businessId: params.tenantId, direction: "OUTBOUND" },
  });
  if (!record) {
    throw new Error("Refusing to dispatch an event that is not owned by this tenant.");
  }

  const envelope = JSON.parse(record.payloadJson) as {
    id: string;
    type: string;
    data: Record<string, unknown>;
    correlationId: string;
    tenantId: string;
  };
  if (envelope.tenantId !== params.tenantId) {
    throw new Error("Refusing to dispatch an event whose envelope names a different tenant.");
  }

  const triggers = await prisma.automationWorkflowTrigger.findMany({
    where: { businessId: params.tenantId, kind: "EVENT", isEnabled: true },
    include: { workflow: true },
    take: 200,
  });

  const matching = triggers
    .filter((trigger) => trigger.workflow.businessId === params.tenantId)
    .filter((trigger) => trigger.workflow.isEnabled && trigger.workflow.status === "ACTIVE")
    .filter((trigger) => eventTypeMatches(trigger.eventType, envelope.type))
    .slice(0, MAX_WORKFLOWS_PER_EVENT);

  const scope: TenantScope = Object.freeze({
    tenantId: params.tenantId,
    businessId: params.tenantId,
    actorRole: "SYSTEM" as const,
    actorId: null,
  });

  const runs: DispatchResult["runs"] = [];
  const skipped: DispatchResult["skipped"] = [];

  for (const trigger of matching) {
    const workflow = trigger.workflow;
    let definition: unknown;
    try {
      definition = JSON.parse(workflow.definitionJson);
    } catch {
      skipped.push({ workflowId: workflow.id, reason: "DEFINITION_UNREADABLE" });
      continue;
    }
    const validation = validateWorkflowDefinition(definition);
    if (!validation.ok) {
      skipped.push({ workflowId: workflow.id, reason: "DEFINITION_INVALID" });
      continue;
    }

    const result = await executeWorkflow({
      scope,
      workflowId: workflow.id,
      workflowVersion: workflow.version,
      definition: definition as WorkflowDefinition,
      triggerKind: "EVENT",
      triggerEventId: record.eventId,
      correlationId: envelope.correlationId,
      payload: {
        ...envelope.data,
        eventType: envelope.type,
        eventId: envelope.id,
        tenantId: params.tenantId,
      },
      persistence: prismaWorkflowRunPersistence,
      executor: params.executor ?? createDefaultNodeExecutor(),
      maxSteps: workflow.maxSteps,
      now,
    });
    runs.push({ workflowId: workflow.id, workflowName: workflow.name, result });
  }

  const anyFailed = runs.some((entry) => entry.result.ok === false && entry.result.status === "FAILED");
  await prisma.integrationEventRecord.updateMany({
    where: { id: record.id, businessId: params.tenantId },
    data: anyFailed
      ? {
          status: record.attempts + 1 >= 5 ? "DEAD" : "FAILED",
          attempts: { increment: 1 },
          availableAt: new Date(now() + backoffMs(record.attempts + 1)),
        }
      : { status: "DELIVERED", deliveredAt: new Date(now()), attempts: { increment: 1 } },
  });

  platformAudit.record({
    source: "automation_engine",
    action: "event.dispatch",
    outcome: anyFailed ? "FAILURE" : matching.length === 0 ? "SKIPPED" : "SUCCESS",
    tenantId: params.tenantId,
    actorRole: "SYSTEM",
    correlationId: envelope.correlationId,
    subjectType: "IntegrationEventRecord",
    subjectId: record.id,
    durationMs: timer(),
    metadata: {
      eventType: envelope.type,
      matchedWorkflows: matching.length,
      runStatuses: runs.map((entry) => entry.result.status),
      skippedReasons: skipped.map((entry) => entry.reason),
    },
  });

  return {
    tenantId: params.tenantId,
    eventId: envelope.id,
    eventType: envelope.type,
    matchedWorkflows: matching.length,
    runs,
    skipped,
    durationMs: timer(),
  };
}

/**
 * Drain due events for one tenant. This is the operation a scheduler (cron) or an owner
 * "process now" button invokes. Bounded so one call cannot monopolise a request.
 */
export async function drainTenantEvents(params: {
  tenantId: string;
  limit?: number;
  executor?: ReturnType<typeof createDefaultNodeExecutor>;
  /** Identity recorded on each claim. Defaults to a per-call id. */
  workerId?: string;
  now?: () => number;
}): Promise<{ processed: number; dispatches: DispatchResult[]; skipped: number }> {
  const nowMs = params.now ?? (() => Date.now());
  const now = new Date(nowMs());
  const due = await prisma.integrationEventRecord.findMany({
    where: {
      businessId: params.tenantId,
      direction: "OUTBOUND",
      status: { in: ["PENDING", "FAILED"] },
      availableAt: { lte: now },
      OR: [{ leaseExpiresAt: null }, { leaseExpiresAt: { lte: now } }],
    },
    orderBy: { createdAt: "asc" },
    take: Math.max(1, Math.min(params.limit ?? 10, 25)),
  });

  const workerId = params.workerId ?? `drain_${params.tenantId}_${Math.random().toString(36).slice(2, 10)}`;
  const leaseExpiresAt = new Date(now.getTime() + 2 * 60 * 1000);
  const dispatches: DispatchResult[] = [];
  let skipped = 0;

  for (const record of due) {
    // Claim by an atomic transition PENDING|FAILED -> PROCESSING under a compare on the state
    // just read. A previous version wrote the status back to PENDING, which claimed nothing:
    // two concurrent drainers would both process the same event. The guard here is the fix.
    const claimed = await prisma.integrationEventRecord.updateMany({
      where: {
        id: record.id,
        businessId: params.tenantId,
        status: record.status,
        availableAt: { lte: now },
        OR: [{ leaseExpiresAt: null }, { leaseExpiresAt: { lte: now } }],
      },
      data: { status: "PROCESSING", leaseOwner: workerId, leaseExpiresAt },
    });
    if (claimed.count === 0) {
      skipped += 1;
      continue;
    }
    try {
      const result = await dispatchEvent({
        tenantId: params.tenantId,
        eventRecordId: record.id,
        executor: params.executor,
        now: nowMs,
      });
      dispatches.push(result);
    } finally {
      // Never leave a claim dangling, even if the dispatcher throws.
      await prisma.integrationEventRecord
        .updateMany({
          where: { id: record.id, leaseOwner: workerId, status: "PROCESSING" },
          data: { leaseOwner: null, leaseExpiresAt: null },
        })
        .catch(() => undefined);
    }
  }
  return { processed: dispatches.length, dispatches, skipped };
}

/** Drain due scheduled workflows for one tenant. */
export async function drainTenantSchedules(params: {
  tenantId: string;
  executor?: ReturnType<typeof createDefaultNodeExecutor>;
  now?: () => number;
}): Promise<{ started: number; results: Array<{ workflowId: string; result: WorkflowRunResult }> }> {
  const now = params.now ?? (() => Date.now());
  const current = new Date(now());
  const triggers = await prisma.automationWorkflowTrigger.findMany({
    where: { businessId: params.tenantId, kind: "SCHEDULE", isEnabled: true },
    include: { workflow: true },
    take: 50,
  });

  const scope: TenantScope = Object.freeze({
    tenantId: params.tenantId,
    businessId: params.tenantId,
    actorRole: "SYSTEM" as const,
    actorId: null,
  });

  const results: Array<{ workflowId: string; result: WorkflowRunResult }> = [];
  for (const trigger of triggers) {
    const workflow = trigger.workflow;
    if (!workflow.isEnabled || workflow.status !== "ACTIVE") continue;
    const intervalMinutes = trigger.intervalMinutes ?? 0;
    if (!Number.isInteger(intervalMinutes) || intervalMinutes < 5) continue;

    const lastRun = await prisma.automationWorkflowRun.findFirst({
      where: { businessId: params.tenantId, workflowId: workflow.id, triggerKind: "SCHEDULE" },
      orderBy: { createdAt: "desc" },
      select: { createdAt: true },
    });
    if (lastRun && current.getTime() - lastRun.createdAt.getTime() < intervalMinutes * 60_000) continue;

    let definition: unknown;
    try {
      definition = JSON.parse(workflow.definitionJson);
    } catch {
      continue;
    }
    if (!validateWorkflowDefinition(definition).ok) continue;

    // Bucket the schedule so concurrent drainers derive the same idempotency key.
    const bucket = Math.floor(current.getTime() / (intervalMinutes * 60_000));
    const result = await executeWorkflow({
      scope,
      workflowId: workflow.id,
      workflowVersion: workflow.version,
      definition: definition as WorkflowDefinition,
      triggerKind: "SCHEDULE",
      triggerEventId: `${workflow.id}:${bucket}`,
      correlationId: `sch_${workflow.id}_${bucket}`,
      payload: { scheduledAt: current.toISOString(), intervalMinutes, bucket },
      persistence: prismaWorkflowRunPersistence,
      executor: params.executor ?? createDefaultNodeExecutor(),
      maxSteps: workflow.maxSteps,
      now,
    });
    results.push({ workflowId: workflow.id, result });
  }
  return { started: results.filter((entry) => entry.result.ok).length, results };
}

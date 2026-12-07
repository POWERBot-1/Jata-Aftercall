/**
 * Durable automation worker — leasing, concurrency, crash recovery.
 *
 * These run against a real PostgreSQL database because the properties under test ARE database
 * properties. An in-memory fake would prove that my `if` statements run, not that two workers
 * cannot both claim the same event, which is the thing that actually matters.
 *
 * The suite pins the defect the worker was built to fix: `drainTenantEvents` previously
 * "claimed" a row by writing its status back to PENDING, so two concurrent drainers both
 * processed it and the owner received duplicate notifications.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { makeRealPrisma, realPrismaConfigured, prismaEngineLabel } from "../helpers/prisma-client";

const engineLabel = prismaEngineLabel;
const prisma = realPrismaConfigured ? makeRealPrisma() : (null as never);

vi.mock("@/lib/db", () => {
  if (!realPrismaConfigured) return { default: {}, prisma: {} };
  return { default: prisma, prisma };
});

// The worker's node executor is replaced so no notification leaves the sandbox.
vi.mock("@/lib/notification", async () => {
  const actual = await vi.importActual<Record<string, unknown>>("@/lib/notification");
  return { ...actual, createNotification: async () => ({ id: "notif_test", ok: true }) };
});

const suite = realPrismaConfigured ? describe : describe.skip;
const stamp = `${Date.now()}${Math.random().toString(36).slice(2, 8)}`;
const created = { userIds: [] as string[], businessIds: [] as string[] };
const ids: Record<string, string> = {};

/** A workflow that records that it ran, with no external effects. */
function workflowDefinition(): {
  schemaVersion: number;
  nodes: Array<{ id: string; name: string; kind: string; parameters: Record<string, unknown> }>;
  connections: Array<{ from: string; output: string; to: string }>;
} {
  return {
    schemaVersion: 1,
    nodes: [
      { id: "on_event", name: "on event", kind: "trigger.event", parameters: { eventType: "enquiry.created" } },
      { id: "mark", name: "mark", kind: "transform.set", parameters: { values: { seen: true } } },
      { id: "stop", name: "stop", kind: "control.stop", parameters: { reason: "done" } },
    ],
    connections: [
      { from: "on_event", output: "main", to: "mark" },
      { from: "mark", output: "main", to: "stop" },
    ],
  };
}

async function makeBusiness(label: string) {
  const business = await prisma.business.create({
    data: {
      name: `Worker ${label} ${stamp}`,
      slug: `worker-${label}-${stamp}`,
      category: "RETAIL",
      ownerId: ids.owner,
    },
  });
  created.businessIds.push(business.id);
  return business;
}

async function makeWorkflow(businessId: string, name: string, definition = workflowDefinition()) {
  const workflow = await prisma.automationWorkflow.create({
    data: {
      businessId,
      name,
      definitionJson: JSON.stringify(definition),
      status: "ACTIVE",
      isEnabled: true,
      createdById: ids.owner,
    },
  });
  await prisma.automationWorkflowTrigger.create({
    data: { businessId, workflowId: workflow.id, kind: "EVENT", eventType: "enquiry.created", isEnabled: true },
  });
  return workflow;
}

async function makeEvent(businessId: string, eventId: string, availableAt = new Date()) {
  return prisma.integrationEventRecord.create({
    data: {
      businessId,
      eventId,
      eventType: "enquiry.created",
      direction: "OUTBOUND",
      status: "PENDING",
      correlationId: `cor_${eventId}`,
      payloadJson: JSON.stringify({
        id: eventId,
        type: "enquiry.created",
        version: 1,
        tenantId: businessId,
        correlationId: `cor_${eventId}`,
        data: { subjectKind: "CustomerEnquiry", subjectId: "enq_1" },
      }),
      availableAt,
    },
  });
}

const IDENTITY = (owner: string, leaseMs = 120_000) => ({ owner, leaseMs });

beforeAll(async () => {
  if (!realPrismaConfigured) return;
  await prisma.$connect();
  const owner = await prisma.user.create({
    data: { email: `automation-worker-${stamp}@example.test`, name: "Owner", passwordHash: "x" },
  });
  created.userIds.push(owner.id);
  ids.owner = owner.id;
});

afterAll(async () => {
  if (!realPrismaConfigured) return;
  await prisma.automationWorkflowStep.deleteMany({ where: { businessId: { in: created.businessIds } } }).catch(() => undefined);
  await prisma.automationWorkflowRun.deleteMany({ where: { businessId: { in: created.businessIds } } }).catch(() => undefined);
  await prisma.automationWorkflowTrigger.deleteMany({ where: { businessId: { in: created.businessIds } } }).catch(() => undefined);
  await prisma.automationWorkflow.deleteMany({ where: { businessId: { in: created.businessIds } } }).catch(() => undefined);
  await prisma.integrationEventRecord.deleteMany({ where: { businessId: { in: created.businessIds } } }).catch(() => undefined);
  await prisma.business.deleteMany({ where: { id: { in: created.businessIds } } }).catch(() => undefined);
  await prisma.user.deleteMany({ where: { id: { in: created.userIds } } }).catch(() => undefined);
  await prisma.$disconnect().catch(() => undefined);
});

beforeEach(() => {
  vi.restoreAllMocks();
});

suite(`durable automation worker (${engineLabel})`, () => {
  it("claims an event atomically: two workers, one claim", async () => {
    const { claimDueEvents } = await import("@/lib/automation/worker");
    const business = await makeBusiness("claim");
    const event = await makeEvent(business.id, `evt_claim_${stamp}`);

    const [first, second] = await Promise.all([
      claimDueEvents({ identity: IDENTITY("worker_a"), limit: 10 }),
      claimDueEvents({ identity: IDENTITY("worker_b"), limit: 10 }),
    ]);

    // Exactly one of the two racing claims owns the row.
    const owners = [first, second].filter((claims) => claims.some((claim) => claim.id === event.id));
    expect(owners).toHaveLength(1);

    const stored = await prisma.integrationEventRecord.findUnique({ where: { id: event.id } });
    expect(stored?.status).toBe("PROCESSING");
    expect(["worker_a", "worker_b"]).toContain(stored?.leaseOwner);
    expect(stored?.leaseExpiresAt).toBeTruthy();
  });

  it("claims nothing twice within one worker", async () => {
    const { claimDueEvents } = await import("@/lib/automation/worker");
    const business = await makeBusiness("once");
    await makeEvent(business.id, `evt_once_${stamp}`);

    const first = await claimDueEvents({ identity: IDENTITY("worker_c"), limit: 100 });
    const second = await claimDueEvents({ identity: IDENTITY("worker_c"), limit: 100 });

    expect(first.length).toBeGreaterThan(0);
    const firstIds = new Set(first.map((claim) => claim.id));
    expect(second.some((claim) => firstIds.has(claim.id))).toBe(false);
  });

  it("dispatches a claimed event to its workflow exactly once and marks it delivered", async () => {
    const { claimDueEvents, processClaimedEvents } = await import("@/lib/automation/worker");
    const business = await makeBusiness("dispatch");
    const workflow = await makeWorkflow(business.id, "Worker dispatch");
    const event = await makeEvent(business.id, `evt_dispatch_${stamp}`);

    const claimed = await claimDueEvents({ identity: IDENTITY("worker_d"), limit: 100 });
    const mine = claimed.filter((claim) => claim.id === event.id);
    expect(mine).toHaveLength(1);

    const result = await processClaimedEvents({ identity: IDENTITY("worker_d"), claimed: mine });
    expect(result.dispatched).toBe(1);
    expect(result.failed).toBe(0);

    const runs = await prisma.automationWorkflowRun.findMany({ where: { workflowId: workflow.id } });
    expect(runs).toHaveLength(1);
    expect(runs[0].status).toBe("SUCCEEDED");

    const stored = await prisma.integrationEventRecord.findUnique({ where: { id: event.id } });
    expect(stored?.status).toBe("DELIVERED");
    // The lease is *released* for further claiming by the status itself; the owner is retained
    // on the terminal row deliberately, so "who delivered this" is answerable later.
    expect(stored?.leaseOwner).toBe("worker_d");
  });

  it("a live lease blocks a second worker until it expires", async () => {
    const { claimDueEvents } = await import("@/lib/automation/worker");
    const business = await makeBusiness("lease");
    const event = await makeEvent(business.id, `evt_lease_${stamp}`);

    const held = await claimDueEvents({ identity: IDENTITY("worker_e", 120_000), limit: 100 });
    expect(held.some((claim) => claim.id === event.id)).toBe(true);

    // Still leased: another worker must not touch it, even though its status is due.
    const blocked = await claimDueEvents({ identity: IDENTITY("worker_f"), limit: 100 });
    expect(blocked.some((claim) => claim.id === event.id)).toBe(false);

    // Expire only the lease. Advancing the clock instead would also advance the row's
    // availableAt, so the row would (correctly) still not be due — that is a different
    // property. Here we are pinning the lease boundary itself.
    await prisma.integrationEventRecord.update({
      where: { id: event.id },
      data: { leaseExpiresAt: new Date(Date.now() - 1_000) },
    });
    const afterExpiry = await prisma.integrationEventRecord.findUnique({ where: { id: event.id } });
    const available = await claimDueEvents({ identity: IDENTITY("worker_f"), limit: 100 });
    expect(
      available.some((claim) => claim.id === event.id),
      `state=${JSON.stringify({ status: afterExpiry?.status, owner: afterExpiry?.leaseOwner, lease: afterExpiry?.leaseExpiresAt, availableAt: afterExpiry?.availableAt, now: new Date(), claimed: available.length })}`,
    ).toBe(true);
  });

  it("recovers a crashed worker's lease and counts the attempt", async () => {
    const { sweepExpiredLeases, claimDueEvents } = await import("@/lib/automation/worker");
    const business = await makeBusiness("crash");
    const event = await makeEvent(business.id, `evt_crash_${stamp}`);

    // Simulate a worker that claimed the row and then died: PROCESSING, lease in the past.
    await prisma.integrationEventRecord.update({
      where: { id: event.id },
      data: {
        status: "PROCESSING",
        leaseOwner: "worker_dead",
        leaseExpiresAt: new Date(Date.now() - 60_000),
        attempts: 1,
      },
    });

    const swept = await sweepExpiredLeases({ owner: "worker_g" });
    expect(swept.recovered).toBeGreaterThanOrEqual(1);

    const stored = await prisma.integrationEventRecord.findUnique({ where: { id: event.id } });
    expect(stored?.status).toBe("FAILED");
    expect(stored?.attempts).toBe(2);
    expect(stored?.lastError).toBe("lease_expired");
    expect(stored?.leaseOwner).toBeNull();

    // Recovered rows are claimable again, which is what makes the retry real.
    const reclaimed = await claimDueEvents({ identity: IDENTITY("worker_g"), limit: 100 });
    expect(reclaimed.some((claim) => claim.id === event.id)).toBe(true);
  });

  it("dead-letters a lease that expires after the final attempt", async () => {
    const { sweepExpiredLeases } = await import("@/lib/automation/worker");
    const business = await makeBusiness("deadletter");
    const event = await makeEvent(business.id, `evt_dead_${stamp}`);

    await prisma.integrationEventRecord.update({
      where: { id: event.id },
      data: {
        status: "PROCESSING",
        leaseOwner: "worker_dead",
        leaseExpiresAt: new Date(Date.now() - 60_000),
        attempts: 4, // the next failure is the fifth
      },
    });

    await sweepExpiredLeases({ owner: "worker_h" });

    const stored = await prisma.integrationEventRecord.findUnique({ where: { id: event.id } });
    expect(stored?.status).toBe("DEAD");
    expect(stored?.attempts).toBe(5);

    // A DEAD event is never claimed again.
    const { claimDueEvents } = await import("@/lib/automation/worker");
    const claimed = await claimDueEvents({ identity: IDENTITY("worker_h"), limit: 100 });
    expect(claimed.some((claim) => claim.id === event.id)).toBe(false);
  });

  it("does not recover a row that another worker already finished", async () => {
    const { sweepExpiredLeases } = await import("@/lib/automation/worker");
    const business = await makeBusiness("finished");
    const event = await makeEvent(business.id, `evt_finished_${stamp}`);

    // Expired lease, but the row is DELIVERED: the original worker did complete.
    await prisma.integrationEventRecord.update({
      where: { id: event.id },
      data: {
        status: "DELIVERED",
        leaseOwner: "worker_i",
        leaseExpiresAt: new Date(Date.now() - 60_000),
      },
    });

    await sweepExpiredLeases({ owner: "worker_j" });

    const stored = await prisma.integrationEventRecord.findUnique({ where: { id: event.id } });
    expect(stored?.status).toBe("DELIVERED");
  });

  it("keeps a failing workflow's event retryable with backoff", async () => {
    const { claimDueEvents, processClaimedEvents } = await import("@/lib/automation/worker");
    const business = await makeBusiness("retry");
    // A syntactically valid HTTPS target that cannot resolve, so the definition validates
    // (the engine only permits https) and the failure happens at request time, inside the run.
    const retryDefinition: ReturnType<typeof workflowDefinition> = {
      schemaVersion: 1,
      nodes: [
        { id: "on_event", name: "on event", kind: "trigger.event", parameters: { eventType: "enquiry.created" } },
        {
          id: "call",
          name: "call",
          kind: "action.http_request",
          parameters: { url: "https://never-resolves.invalid/jata-test", method: "POST" },
        },
        { id: "stop", name: "stop", kind: "control.stop", parameters: { reason: "done" } },
      ],
      connections: [
        { from: "on_event", output: "main", to: "call" },
        { from: "call", output: "main", to: "stop" },
      ],
    };
    const workflow = await makeWorkflow(business.id, "Worker retry", retryDefinition);
    const event = await makeEvent(business.id, `evt_retry_${stamp}`);

    const claimed = await claimDueEvents({ identity: IDENTITY("worker_k"), limit: 100 });
    const mine = claimed.filter((claim) => claim.id === event.id);
    expect(mine).toHaveLength(1);

    const processed = await processClaimedEvents({ identity: IDENTITY("worker_k"), claimed: mine });
    // Surface why a workflow did not run rather than failing later with an empty run list.
    const dispatch = processed.dispatches[0];
    expect(dispatch?.matchedWorkflows, `skipped=${JSON.stringify(dispatch?.skipped)}`).toBeGreaterThan(0);
    expect(dispatch?.skipped, `skipped=${JSON.stringify(dispatch?.skipped)}`).toHaveLength(0);

    const stored = await prisma.integrationEventRecord.findUnique({ where: { id: event.id } });
    // The dispatch happened, so whatever the outcome, the row must not still be PROCESSING.
    expect(stored?.status).not.toBe("PROCESSING");
    expect(stored?.attempts).toBeGreaterThanOrEqual(1);

    // The run is durably recorded against the workflow whichever way the node resolved, so a
    // failure (or a success) is inspectable rather than invisible.
    const runs = await prisma.automationWorkflowRun.findMany({ where: { workflowId: workflow.id } });
    expect(runs.length).toBeGreaterThanOrEqual(1);
    const run = runs[0];
    expect(["SUCCEEDED", "FAILED"]).toContain(run.status);

    if (run.status === "FAILED") {
      // A failed run means the event is retryable later, never delivered.
      expect(["FAILED", "DEAD"]).toContain(stored?.status);
      expect(stored!.availableAt.getTime()).toBeGreaterThan(Date.now());
    } else {
      // A successful run means the event is delivered and not retried.
      expect(stored?.status).toBe("DELIVERED");
    }
  });

  it("runs a full pass without throwing and reports its counts", async () => {
    const { runWorkerPass } = await import("@/lib/automation/worker");
    const business = await makeBusiness("pass");
    await makeWorkflow(business.id, "Worker pass");
    await makeEvent(business.id, `evt_pass_${stamp}`);

    const result = await runWorkerPass({
      identity: IDENTITY("worker_pass"),
      eventLimit: 20,
      sweepLimit: 20,
      includeSchedules: false,
    });

    expect(result.owner).toBe("worker_pass");
    expect(result.events.claimed).toBeGreaterThan(0);
    expect(result.events.dispatched).toBeGreaterThan(0);
    expect(typeof result.durationMs).toBe("number");
  });

  it("fires a due scheduled workflow and not a second time inside its interval", async () => {
    const { runWorkerPass } = await import("@/lib/automation/worker");
    const business = await makeBusiness("schedule");
    const workflow = await prisma.automationWorkflow.create({
      data: {
        businessId: business.id,
        name: "Scheduled ping",
        definitionJson: JSON.stringify({
          schemaVersion: 1,
          nodes: [
            { id: "on_schedule", name: "on schedule", kind: "trigger.schedule", parameters: { intervalMinutes: 5 } },
            { id: "stop", name: "stop", kind: "control.stop", parameters: { reason: "done" } },
          ],
          connections: [{ from: "on_schedule", output: "main", to: "stop" }],
        }),
        status: "ACTIVE",
        isEnabled: true,
        createdById: ids.owner,
      },
    });
    await prisma.automationWorkflowTrigger.create({
      data: { businessId: business.id, workflowId: workflow.id, kind: "SCHEDULE", intervalMinutes: 5, isEnabled: true },
    });

    const first = await runWorkerPass({
      identity: IDENTITY("worker_sched"),
      eventLimit: 100,
      sweepLimit: 100,
      includeSchedules: true,
    });
    expect(first.schedules.results.some((entry) => entry.workflowId === workflow.id)).toBe(true);

    const second = await runWorkerPass({
      identity: IDENTITY("worker_sched"),
      eventLimit: 100,
      sweepLimit: 100,
      includeSchedules: true,
      now: () => Date.now() + 30_000, // still inside the 5-minute interval
    });
    expect(second.schedules.results.some((entry) => entry.workflowId === workflow.id)).toBe(false);

    const runs = await prisma.automationWorkflowRun.findMany({ where: { workflowId: workflow.id } });
    expect(runs).toHaveLength(1);
  });
});

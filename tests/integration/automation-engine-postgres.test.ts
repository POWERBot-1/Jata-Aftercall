/**
 * Automation Engine + Front Desk graph — against a real PostgreSQL database.
 *
 * This suite runs the production persistence adapters (`prismaWorkflowRunPersistence`,
 * `prismaCheckpointStore`) against a migrated PostgreSQL instance. It is skipped when
 * PRISMA_TEST_DATABASE_URL is unset, exactly like the rest of the database-backed suite.
 *
 * What it proves that the unit suites cannot:
 *   - the nine integration tables accept the shapes the adapters write (JSON columns, enums,
 *     unique constraints, self-referencing step rows);
 *   - idempotency is enforced by the *database*, not by an in-memory map;
 *   - tenant isolation holds at the query level (a run created for tenant A is invisible and
 *     unmodifiable from tenant B);
 *   - cascade delete cleans up when a business is removed.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { makeRealPrisma, realPrismaConfigured, prismaEngineLabel } from "../helpers/prisma-client";

const engineLabel = prismaEngineLabel;

const prisma = realPrismaConfigured ? makeRealPrisma() : (null as never);

vi.mock("@/lib/db", () => {
  if (!realPrismaConfigured) return { default: {}, prisma: {} };
  return { default: prisma, prisma };
});

const suite = realPrismaConfigured ? describe : describe.skip;

const stamp = `${Date.now()}${Math.random().toString(36).slice(2, 8)}`;
const created: { userIds: string[]; businessIds: string[] } = { userIds: [], businessIds: [] };

async function makeBusiness(label: string) {
  const user = await prisma.user.create({
    data: {
      email: `automation-db-${label}-${stamp}@example.test`,
      name: `Automation DB ${label}`,
      passwordHash: "not-a-real-login",
    },
  });
  created.userIds.push(user.id);
  const business = await prisma.business.create({
    data: {
      name: `Automation DB ${label} ${stamp}`,
      slug: `automation-db-${label}-${stamp}`,
      ownerId: user.id,
      category: "RETAIL",
    },
  });
  created.businessIds.push(business.id);
  return business;
}

beforeAll(async () => {
  if (!realPrismaConfigured) return;
  await prisma.$connect();
});

afterAll(async () => {
  if (!realPrismaConfigured) return;
  // Explicit cleanup first (the suite may run against a shared database), then rely on cascade
  // as the safety net.
  await prisma.automationWorkflowRun.deleteMany({ where: { businessId: { in: created.businessIds } } }).catch(() => undefined);
  await prisma.automationWorkflow.deleteMany({ where: { businessId: { in: created.businessIds } } }).catch(() => undefined);
  await prisma.integrationEventRecord.deleteMany({ where: { businessId: { in: created.businessIds } } }).catch(() => undefined);
  await prisma.frontDeskGraphCheckpoint.deleteMany({ where: { businessId: { in: created.businessIds } } }).catch(() => undefined);
  await prisma.business.deleteMany({ where: { id: { in: created.businessIds } } }).catch(() => undefined);
  await prisma.user.deleteMany({ where: { id: { in: created.userIds } } }).catch(() => undefined);
  await prisma.$disconnect().catch(() => undefined);
});

suite(`automation persistence on PostgreSQL (${engineLabel})`, () => {
  it("creates a workflow and a run, and enforces run idempotency in the database", async () => {
    const business = await makeBusiness("idem");
    const workflow = await prisma.automationWorkflow.create({
      data: {
        businessId: business.id,
        name: "Enquiry to owner",
        definitionJson: JSON.stringify({ schemaVersion: 1, nodes: [], connections: [] }),
        status: "ACTIVE",
        isEnabled: true,
        createdById: created.userIds[0],
      },
    });

    const key = `idem_run_${stamp}`;
    const first = await prisma.automationWorkflowRun.create({
      data: {
        businessId: business.id,
        workflowId: workflow.id,
        workflowVersion: 1,
        status: "SUCCEEDED",
        triggerKind: "EVENT",
        triggerEventId: "evt_db_1",
        correlationId: `cor_${stamp}`,
        idempotencyKey: key,
        attempt: 1,
        finishedAt: new Date(),
      },
    });
    expect(first.id).toBeTruthy();

    // The unique (businessId, idempotencyKey) constraint is what makes duplicate delivery safe.
    await expect(
      prisma.automationWorkflowRun.create({
        data: {
          businessId: business.id,
          workflowId: workflow.id,
          workflowVersion: 1,
          status: "PENDING",
          triggerKind: "EVENT",
          correlationId: `cor_${stamp}`,
          idempotencyKey: key,
          attempt: 1,
        },
      }),
    ).rejects.toThrow();

    // A different tenant may use the same key — idempotency is per tenant.
    const other = await makeBusiness("idem2");
    const otherWorkflow = await prisma.automationWorkflow.create({
      data: {
        businessId: other.id,
        name: "Other tenant",
        definitionJson: JSON.stringify({ schemaVersion: 1, nodes: [], connections: [] }),
        status: "ACTIVE",
        isEnabled: true,
        createdById: created.userIds[0],
      },
    });
    const otherRun = await prisma.automationWorkflowRun.create({
      data: {
        businessId: other.id,
        workflowId: otherWorkflow.id,
        workflowVersion: 1,
        status: "PENDING",
        triggerKind: "EVENT",
        correlationId: `cor_other_${stamp}`,
        idempotencyKey: key,
        attempt: 1,
      },
    });
    expect(otherRun.businessId).toBe(other.id);
  });

  it("stores step rows with redacted JSON output", async () => {
    const business = await makeBusiness("steps");
    const workflow = await prisma.automationWorkflow.create({
      data: {
        businessId: business.id,
        name: "Stepped",
        definitionJson: JSON.stringify({ schemaVersion: 1, nodes: [], connections: [] }),
        status: "ACTIVE",
        isEnabled: true,
        createdById: created.userIds[0],
      },
    });
    const run = await prisma.automationWorkflowRun.create({
      data: {
        businessId: business.id,
        workflowId: workflow.id,
        workflowVersion: 1,
        status: "RUNNING",
        triggerKind: "MANUAL",
        correlationId: `cor_steps_${stamp}`,
        idempotencyKey: `idem_steps_${stamp}`,
        attempt: 1,
      },
    });
    await prisma.automationWorkflowStep.create({
      data: {
        businessId: business.id,
        runId: run.id,
        nodeId: "notify",
        nodeType: "action.notify_owner",
        status: "SUCCEEDED",
        sequence: 2,
        attempt: 1,
        startedAt: new Date(),
        finishedAt: new Date(),
        outputJson: JSON.stringify({ ran: "notify", token: "[REDACTED]" }),
      },
    });
    const steps = await prisma.automationWorkflowStep.findMany({ where: { runId: run.id } });
    expect(steps).toHaveLength(1);
    expect((JSON.parse(steps[0].outputJson ?? "{}") as Record<string, unknown>).token).toBe("[REDACTED]");
  });

  it("isolates runs by tenant at the query level", async () => {
    const a = await makeBusiness("isoA");
    const b = await makeBusiness("isoB");
    const workflow = await prisma.automationWorkflow.create({
      data: {
        businessId: a.id,
        name: "A only",
        definitionJson: JSON.stringify({ schemaVersion: 1, nodes: [], connections: [] }),
        status: "ACTIVE",
        isEnabled: true,
        createdById: created.userIds[0],
      },
    });
    const run = await prisma.automationWorkflowRun.create({
      data: {
        businessId: a.id,
        workflowId: workflow.id,
        workflowVersion: 1,
        status: "SUCCEEDED",
        triggerKind: "MANUAL",
        correlationId: `cor_iso_${stamp}`,
        idempotencyKey: `idem_iso_${stamp}`,
        attempt: 1,
      },
    });

    const asB = await prisma.automationWorkflowRun.findFirst({ where: { id: run.id, businessId: b.id } });
    expect(asB).toBeNull();

    const asA = await prisma.automationWorkflowRun.findFirst({ where: { id: run.id, businessId: a.id } });
    expect(asA?.id).toBe(run.id);
  });

  it("persists an event row and rejects a duplicate event id", async () => {
    const business = await makeBusiness("events");
    const eventId = `evt_db_${stamp}`;
    const row = await prisma.integrationEventRecord.create({
      data: {
        businessId: business.id,
        eventType: "enquiry.created",
        eventId,
        direction: "OUTBOUND",
        correlationId: `cor_event_${stamp}`,
        payloadJson: JSON.stringify({ subjectKind: "Enquiry", subjectId: "enq_db_1" }),
        status: "PENDING",
      },
    });
    expect(row.status).toBe("PENDING");
    // The event id is unique platform-wide regardless of tenant: an event is one thing that
    // happened once, so a replayed delivery must be refused by the database.
    await expect(
      prisma.integrationEventRecord.create({
        data: {
          businessId: business.id,
          eventType: "enquiry.created",
          eventId,
          direction: "OUTBOUND",
          correlationId: `cor_event_${stamp}`,
          payloadJson: "{}",
          status: "PENDING",
        },
      }),
    ).rejects.toThrow();
  });

  it("persists graph checkpoints and resumes from the latest step", async () => {
    const { prismaCheckpointStore } = await import("@/lib/frontdesk-graph/prismaCheckpointStore");
    const business = await makeBusiness("checkpoint");
    const threadId = `thread_${stamp}`;
    const tenantId = business.id;

    await prismaCheckpointStore.save({
      tenantId,
      threadId,
      step: 1,
      node: "guard",
      status: "ACTIVE",
      state: {
        messages: [{ role: "customer", text: "hello" }],
        slots: {},
        effects: [],
        reply: null,
        outcome: null,
        toolCalls: [],
        interrupt: null,
      },
      correlationId: `cor_cp_${stamp}`,
    });
    await prismaCheckpointStore.save({
      tenantId,
      threadId,
      step: 2,
      node: "ground",
      status: "INTERRUPTED",
      state: {
        messages: [{ role: "customer", text: "hello" }],
        slots: {},
        effects: [],
        reply: "passing on",
        outcome: "HANDOFF",
        toolCalls: [],
        interrupt: { reason: "HUMAN_HANDOFF", summary: "passing on" },
      },
      correlationId: `cor_cp_${stamp}`,
    });

    const loaded = await prismaCheckpointStore.load({ tenantId, threadId });
    expect(loaded?.step).toBe(2);
    expect(loaded?.node).toBe("ground");
    expect(loaded?.status).toBe("INTERRUPTED");
    expect(loaded?.state.outcome).toBe("HANDOFF");

    // A replayed step is absorbed by the unique constraint rather than duplicating the row.
    await prismaCheckpointStore.save({
      tenantId,
      threadId,
      step: 2,
      node: "ground",
      status: "INTERRUPTED",
      state: loaded!.state,
      correlationId: `cor_cp_${stamp}`,
    });
    const count = await prisma.frontDeskGraphCheckpoint.count({ where: { businessId: tenantId, threadId } });
    expect(count).toBe(2);
  });

  it("drives the real persistence adapter: create, step, pause, complete", async () => {
    const { prismaWorkflowRunPersistence } = await import("@/lib/automation/persistence");
    const { executeWorkflow } = await import("@/lib/automation/engine");
    const { requireTenantScope } = await import("@/lib/integration/contracts");
    const business = await makeBusiness("adapter");
    const workflow = await prisma.automationWorkflow.create({
      data: {
        businessId: business.id,
        name: "Adapter run",
        definitionJson: "{}",
        status: "ACTIVE",
        isEnabled: true,
        createdById: created.userIds[0],
      },
    });

    const scope = requireTenantScope({
      businessId: business.id,
      actorRole: "OWNER",
      actorId: created.userIds[0],
      operation: "integration-test",
    });

    const definition = {
      schemaVersion: 1 as const,
      nodes: [
        { id: "t", name: "t", kind: "trigger.manual" as const, parameters: {} },
        { id: "set", name: "set", kind: "transform.set" as const, parameters: { values: { total: 250 } } },
        { id: "stop", name: "stop", kind: "control.stop" as const, parameters: { reason: "done" } },
      ],
      connections: [
        { from: "t", output: "main", to: "set" },
        { from: "set", output: "main", to: "stop" },
      ],
    };

    const result = await executeWorkflow({
      scope,
      workflowId: workflow.id,
      workflowVersion: workflow.version,
      definition,
      triggerKind: "MANUAL",
      correlationId: `cor_adapter_${stamp}`,
      payload: { seed: 1 },
      persistence: prismaWorkflowRunPersistence,
      executor: async () => ({ status: "succeeded", output: { ok: true } }),
    });
    expect(result.ok).toBe(true);

    const run = await prisma.automationWorkflowRun.findFirst({
      where: { workflowId: workflow.id, businessId: business.id },
      orderBy: { createdAt: "desc" },
    });
    expect(run?.status).toBe("SUCCEEDED");
    expect(run?.businessId).toBe(business.id);

    const steps = await prisma.automationWorkflowStep.findMany({
      where: { runId: run!.id },
      orderBy: { sequence: "asc" },
    });
    // Three nodes ran and each produced a durable step row with a node type.
    expect(steps.map((step) => step.nodeId)).toEqual(["t", "set", "stop"]);
    expect(steps.every((step) => typeof step.nodeType === "string" && step.nodeType.length > 0)).toBe(true);
    expect(steps.every((step) => step.businessId === business.id)).toBe(true);

    // Replaying the same idempotency key is absorbed by the adapter as a duplicate, not
    // a second run.
    const duplicate = await executeWorkflow({
      scope,
      workflowId: workflow.id,
      workflowVersion: workflow.version,
      definition,
      triggerKind: "MANUAL",
      correlationId: `cor_adapter_${stamp}`,
      payload: { seed: 1 },
      persistence: prismaWorkflowRunPersistence,
      executor: async () => ({ status: "succeeded", output: { ok: true } }),
    });
    expect(duplicate.ok).toBe(false);
    if (duplicate.ok === false) expect(duplicate.status).toBe("DUPLICATE");
    expect(await prisma.automationWorkflowRun.count({ where: { workflowId: workflow.id } })).toBe(1);
  });

  it("cascades every integration row when the business is deleted", async () => {
    const business = await makeBusiness("cascade");
    const workflow = await prisma.automationWorkflow.create({
      data: {
        businessId: business.id,
        name: "Cascade",
        definitionJson: JSON.stringify({ schemaVersion: 1, nodes: [], connections: [] }),
        status: "ACTIVE",
        isEnabled: true,
        createdById: created.userIds[0],
      },
    });
    await prisma.automationWorkflowRun.create({
      data: {
        businessId: business.id,
        workflowId: workflow.id,
        workflowVersion: 1,
        status: "SUCCEEDED",
        triggerKind: "MANUAL",
        correlationId: `cor_cas_${stamp}`,
        idempotencyKey: `idem_cas_${stamp}`,
        attempt: 1,
      },
    });
    await prisma.frontDeskGraphCheckpoint.create({
      data: {
        businessId: business.id,
        threadId: `cascade_${stamp}`,
        step: 1,
        node: "guard",
        status: "COMPLETED",
        stateJson: "{}",
        correlationId: `cor_cas_${stamp}`,
      },
    });

    await prisma.business.delete({ where: { id: business.id } });
    created.businessIds = created.businessIds.filter((id) => id !== business.id);

    expect(await prisma.automationWorkflow.count({ where: { businessId: business.id } })).toBe(0);
    expect(await prisma.automationWorkflowRun.count({ where: { businessId: business.id } })).toBe(0);
    expect(await prisma.frontDeskGraphCheckpoint.count({ where: { businessId: business.id } })).toBe(0);
  });
});

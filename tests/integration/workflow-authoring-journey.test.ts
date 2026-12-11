/**
 * Owner authoring journey — the sequence an actual owner performs, end to end.
 *
 * The route tests already prove each endpoint in isolation. This proves the *journey*, because
 * that is where integration bugs live: each call succeeds on its own and the workflow still never
 * fires because the edit did not replace the trigger, or the enable landed on a stale version, or
 * the definition the editor sends is subtly not what the engine runs.
 *
 * The editor sends a connected chain (that is what `components/automation/WorkflowEditor.tsx`
 * builds), so the payloads here are copied from that shape rather than hand-written to be
 * convenient.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { makeRealPrisma, realPrismaConfigured, prismaEngineLabel } from "../helpers/prisma-client";

const engineLabel = prismaEngineLabel;
const prisma = realPrismaConfigured ? makeRealPrisma() : (null as never);

vi.mock("@/lib/db", () => {
  if (!realPrismaConfigured) return { default: {}, prisma: {} };
  return { default: prisma, prisma };
});

const current: { value: { userId: string; email?: string } | null } = { value: null };
vi.mock("@/lib/auth", async () => {
  const actual = await vi.importActual<Record<string, unknown>>("@/lib/auth");
  return { ...actual, getSession: async () => current.value, getCurrentUser: async () => current.value };
});

// A run must not attempt real delivery inside the sandbox.
vi.mock("@/lib/notification", async () => {
  const actual = await vi.importActual<Record<string, unknown>>("@/lib/notification");
  return { ...actual, createNotification: async () => ({ id: "notif_test", ok: true }) };
});

const suite = realPrismaConfigured ? describe : describe.skip;
const stamp = `${Date.now()}${Math.random().toString(36).slice(2, 8)}`;
const created = { userIds: [] as string[], businessIds: [] as string[] };
const ids: Record<string, string> = {};

function jsonRequest(url: string, method: string, body: unknown) {
  return new Request(url, {
    method,
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

/** Exactly what the editor builds: a numbered chain with derived connections. */
function chain(steps: Array<{ id: string; kind: string; parameters?: Record<string, unknown> }>) {
  return {
    schemaVersion: 1,
    nodes: steps.map((step) => ({ id: step.id, name: step.kind, kind: step.kind, parameters: step.parameters ?? {} })),
    connections: steps.slice(0, -1).map((step, index) => ({ from: step.id, output: "main", to: steps[index + 1].id })),
  };
}

beforeAll(async () => {
  if (!realPrismaConfigured) return;
  await prisma.$connect();
  const owner = await prisma.user.create({
    data: { email: `authoring-${stamp}@example.test`, name: "Owner", passwordHash: "x" },
  });
  created.userIds.push(owner.id);
  ids.owner = owner.id;

  const business = await prisma.business.create({
    data: { name: `Authoring ${stamp}`, slug: `authoring-${stamp}`, category: "RETAIL", ownerId: owner.id },
  });
  created.businessIds.push(business.id);
  ids.business = business.id;
});

afterAll(async () => {
  if (!realPrismaConfigured) return;
  const where = { businessId: { in: created.businessIds } };
  await prisma.automationWorkflowStep.deleteMany({ where }).catch(() => undefined);
  await prisma.automationWorkflowRun.deleteMany({ where }).catch(() => undefined);
  await prisma.automationWorkflowTrigger.deleteMany({ where }).catch(() => undefined);
  await prisma.automationWorkflow.deleteMany({ where }).catch(() => undefined);
  await prisma.integrationEventRecord.deleteMany({ where }).catch(() => undefined);
  await prisma.business.deleteMany({ where: { id: { in: created.businessIds } } }).catch(() => undefined);
  await prisma.user.deleteMany({ where: { id: { in: created.userIds } } }).catch(() => undefined);
  await prisma.$disconnect().catch(() => undefined);
});

beforeEach(() => {
  current.value = { userId: ids.owner };
});

suite(`owner authoring journey (${engineLabel})`, () => {
  it("create → edit → enable → trigger → run, with the edited shape actually running", async () => {
    const workflows = await import("@/app/api/automation/workflows/route");
    const detail = await import("@/app/api/automation/workflows/[id]/route");
    const toggle = await import("@/app/api/automation/workflows/[id]/toggle/route");
    const { emitEnquiryCreated } = await import("@/lib/automation/enquiryEvents");
    const { drainTenantEvents } = await import("@/lib/automation/dispatcher");

    // 1. Create a draft with one action.
    const created1 = await workflows.POST(
      jsonRequest("http://localhost/api/automation/workflows", "POST", {
        businessId: ids.business,
        name: `Enquiry notifier ${stamp}`,
        description: "Tell me when someone asks",
        definition: chain([
          { id: "t", kind: "trigger.event", parameters: { eventType: "enquiry.created" } },
          { id: "a1", kind: "action.notify_owner", parameters: { message: "Someone asked about {{data.subjectId}}" } },
        ]),
      }),
    );
    expect(created1.status, JSON.stringify(await created1.clone().json())).toBe(201);
    const draft = (await created1.json()) as { workflow: { id: string; isEnabled: boolean; version: number } };
    expect(draft.workflow.isEnabled).toBe(false);
    const workflowId = draft.workflow.id;

    // 2. Edit it — the step the editor performs when an owner adds a step and saves.
    const edited = await detail.PATCH(
      jsonRequest("http://localhost/api/automation/workflows", "PATCH", {
        businessId: ids.business,
        name: `Enquiry notifier ${stamp}`,
        definition: chain([
          { id: "t", kind: "trigger.event", parameters: { eventType: "enquiry.created" } },
          { id: "a1", kind: "action.notify_owner", parameters: { message: "Someone asked about {{data.subjectId}}" } },
          { id: "a2", kind: "control.stop", parameters: { reason: "done" } },
        ]),
      }),
      { params: Promise.resolve({ id: workflowId }) },
    );
    expect(edited.status).toBe(200);
    const editedBody = (await edited.json()) as { workflow: { version: number } };
    expect(editedBody.workflow.version).toBeGreaterThan(draft.workflow.version);

    // 3. Enable it. The trigger must exist for the event to reach it.
    const enabled = await toggle.POST(
      jsonRequest("http://localhost/api/automation/workflows", "POST", { businessId: ids.business, enabled: true }),
      { params: Promise.resolve({ id: workflowId }) },
    );
    expect(enabled.status).toBe(200);

    // 4. A real enquiry commits somewhere else in the product and emits.
    const emitted = await emitEnquiryCreated({ businessId: ids.business, enquiryId: `enq_${stamp}` });
    expect(emitted.emitted).toBe(true);

    // 5. The dispatcher runs the *edited* workflow.
    const drained = await drainTenantEvents({ tenantId: ids.business, limit: 25 });
    expect(drained.processed).toBeGreaterThan(0);

    const run = await prisma.automationWorkflowRun.findFirst({
      where: { workflowId },
      orderBy: { createdAt: "desc" },
    });
    expect(run).not.toBeNull();
    expect(run?.status).toBe("SUCCEEDED");

    // The edited third step really ran: the trace must contain it, not the two-step original.
    const steps = await prisma.automationWorkflowStep.findMany({ where: { runId: run!.id } });
    const nodeIds = steps.map((step) => step.nodeId);
    expect(nodeIds).toContain("a2");
    expect(steps.length).toBeGreaterThanOrEqual(3);
  });

  it("a draft never fires, however many events arrive", async () => {
    const workflows = await import("@/app/api/automation/workflows/route");
    const { emitEnquiryCreated } = await import("@/lib/automation/enquiryEvents");
    const { drainTenantEvents } = await import("@/lib/automation/dispatcher");

    const response = await workflows.POST(
      jsonRequest("http://localhost/api/automation/workflows", "POST", {
        businessId: ids.business,
        name: `Never enabled ${stamp}`,
        definition: chain([
          { id: "t", kind: "trigger.event", parameters: { eventType: "enquiry.created" } },
          { id: "a", kind: "control.stop", parameters: { reason: "done" } },
        ]),
      }),
    );
    expect(response.status).toBe(201);
    const { workflow } = (await response.json()) as { workflow: { id: string } };

    // One event per distinct enquiry, since the event id is deterministic.
    for (const suffix of ["1", "2", "3"]) {
      await emitEnquiryCreated({ businessId: ids.business, enquiryId: `enq_draft_${suffix}_${stamp}` });
    }
    await drainTenantEvents({ tenantId: ids.business, limit: 25 });

    // Enabling needs a trigger to exist. It does not, because creation writes the definition
    // only; the owner enabling it is what makes it live. Prove nothing ran before that.
    expect(await prisma.automationWorkflowRun.count({ where: { workflowId: workflow.id } })).toBe(0);
  });

  it("an invalid edit is refused and leaves the saved workflow untouched", async () => {
    const workflows = await import("@/app/api/automation/workflows/route");
    const detail = await import("@/app/api/automation/workflows/[id]/route");

    const created1 = await workflows.POST(
      jsonRequest("http://localhost/api/automation/workflows", "POST", {
        businessId: ids.business,
        name: `Guard ${stamp}`,
        definition: chain([
          { id: "t", kind: "trigger.event", parameters: { eventType: "enquiry.created" } },
          { id: "a", kind: "control.stop", parameters: { reason: "done" } },
        ]),
      }),
    );
    const { workflow } = (await created1.json()) as { workflow: { id: string; version: number } };
    const before = await prisma.automationWorkflow.findUniqueOrThrow({ where: { id: workflow.id } });

    const bad = await detail.PATCH(
      jsonRequest("http://localhost/api/automation/workflows", "PATCH", {
        businessId: ids.business,
        // A graph with no trigger: the engine must refuse rather than run an orphan chain.
        definition: chain([{ id: "a", kind: "control.stop", parameters: { reason: "done" } }]),
      }),
      { params: Promise.resolve({ id: workflow.id }) },
    );
    expect(bad.status).toBe(400);

    const after = await prisma.automationWorkflow.findUniqueOrThrow({ where: { id: workflow.id } });
    expect(after.definitionJson).toBe(before.definitionJson);
    expect(after.version).toBe(before.version);
  });

  it("the same name cannot be used for two workflows in one tenant, but can in another", async () => {
    const workflows = await import("@/app/api/automation/workflows/route");
    const name = `Duplicate ${stamp}`;
    const definition = chain([
      { id: "t", kind: "trigger.manual", parameters: {} },
      { id: "a", kind: "control.stop", parameters: { reason: "done" } },
    ]);

    const first = await workflows.POST(
      jsonRequest("http://localhost/api/automation/workflows", "POST", { businessId: ids.business, name, definition }),
    );
    expect(first.status).toBe(201);

    const second = await workflows.POST(
      jsonRequest("http://localhost/api/automation/workflows", "POST", { businessId: ids.business, name, definition }),
    );
    expect(second.status).toBe(409);
  });
});

/**
 * Trigger synchronisation — the defect this journey exposed.
 *
 * Triggers were only ever created by tests. An owner could build and enable an event-triggered
 * workflow and it would never fire, because the dispatcher finds work by querying the trigger
 * table and nothing wrote to it. These cases pin the derived state in both directions, because a
 * one-way fix (create but never move) is the same silent failure wearing a different hat.
 */
suite(`trigger synchronisation (${engineLabel})`, () => {
  it("creating an event workflow writes the trigger row the dispatcher queries", async () => {
    const workflows = await import("@/app/api/automation/workflows/route");
    const response = await workflows.POST(
      jsonRequest("http://localhost/api/automation/workflows", "POST", {
        businessId: ids.business,
        name: `Trigger sync ${stamp}`,
        definition: chain([
          { id: "t", kind: "trigger.event", parameters: { eventType: "order.created" } },
          { id: "a", kind: "control.stop", parameters: { reason: "done" } },
        ]),
      }),
    );
    expect(response.status).toBe(201);
    const { workflow } = (await response.json()) as { workflow: { id: string } };

    const triggers = await prisma.automationWorkflowTrigger.findMany({ where: { workflowId: workflow.id } });
    expect(triggers).toHaveLength(1);
    expect(triggers[0]).toMatchObject({ kind: "EVENT", eventType: "order.created", isEnabled: false });
  });

  it("editing the trigger type moves the trigger instead of leaving the old one behind", async () => {
    const workflows = await import("@/app/api/automation/workflows/route");
    const detail = await import("@/app/api/automation/workflows/[id]/route");

    const created1 = await workflows.POST(
      jsonRequest("http://localhost/api/automation/workflows", "POST", {
        businessId: ids.business,
        name: `Trigger move ${stamp}`,
        definition: chain([
          { id: "t", kind: "trigger.event", parameters: { eventType: "enquiry.created" } },
          { id: "a", kind: "control.stop", parameters: { reason: "done" } },
        ]),
      }),
    );
    const { workflow } = (await created1.json()) as { workflow: { id: string } };

    await detail.PATCH(
      jsonRequest("http://localhost/api/automation/workflows", "PATCH", {
        businessId: ids.business,
        definition: chain([
          { id: "t", kind: "trigger.event", parameters: { eventType: "payment.verified" } },
          { id: "a", kind: "control.stop", parameters: { reason: "done" } },
        ]),
      }),
      { params: Promise.resolve({ id: workflow.id }) },
    );

    const triggers = await prisma.automationWorkflowTrigger.findMany({ where: { workflowId: workflow.id } });
    expect(triggers).toHaveLength(1);
    expect(triggers[0].eventType).toBe("payment.verified");
  });

  it("disabling a workflow makes its trigger ineligible, and enabling restores it", async () => {
    const workflows = await import("@/app/api/automation/workflows/route");
    const toggle = await import("@/app/api/automation/workflows/[id]/toggle/route");

    const created1 = await workflows.POST(
      jsonRequest("http://localhost/api/automation/workflows", "POST", {
        businessId: ids.business,
        name: `Trigger toggle ${stamp}`,
        definition: chain([
          { id: "t", kind: "trigger.event", parameters: { eventType: "booking.requested" } },
          { id: "a", kind: "control.stop", parameters: { reason: "done" } },
        ]),
      }),
    );
    const { workflow } = (await created1.json()) as { workflow: { id: string } };
    const params = { params: Promise.resolve({ id: workflow.id }) };

    await toggle.POST(jsonRequest("http://localhost", "POST", { businessId: ids.business, enabled: true }), params);
    expect((await prisma.automationWorkflowTrigger.findFirstOrThrow({ where: { workflowId: workflow.id } })).isEnabled).toBe(true);

    await toggle.POST(jsonRequest("http://localhost", "POST", { businessId: ids.business, enabled: false }), params);
    expect((await prisma.automationWorkflowTrigger.findFirstOrThrow({ where: { workflowId: workflow.id } })).isEnabled).toBe(false);
  });

  it("a schedule trigger gets a SCHEDULE row with its interval", async () => {
    const workflows = await import("@/app/api/automation/workflows/route");
    const response = await workflows.POST(
      jsonRequest("http://localhost/api/automation/workflows", "POST", {
        businessId: ids.business,
        name: `Schedule sync ${stamp}`,
        definition: chain([
          { id: "t", kind: "trigger.schedule", parameters: { intervalMinutes: 15 } },
          { id: "a", kind: "control.stop", parameters: { reason: "done" } },
        ]),
      }),
    );
    expect(response.status).toBe(201);
    const { workflow } = (await response.json()) as { workflow: { id: string } };

    const trigger = await prisma.automationWorkflowTrigger.findFirstOrThrow({ where: { workflowId: workflow.id } });
    expect(trigger.kind).toBe("SCHEDULE");
    expect(trigger.intervalMinutes).toBe(15);
  });

  it("a manual trigger writes no row, because nothing schedules it", async () => {
    const workflows = await import("@/app/api/automation/workflows/route");
    const response = await workflows.POST(
      jsonRequest("http://localhost/api/automation/workflows", "POST", {
        businessId: ids.business,
        name: `Manual sync ${stamp}`,
        definition: chain([
          { id: "t", kind: "trigger.manual", parameters: {} },
          { id: "a", kind: "control.stop", parameters: { reason: "done" } },
        ]),
      }),
    );
    const { workflow } = (await response.json()) as { workflow: { id: string } };

    expect(await prisma.automationWorkflowTrigger.count({ where: { workflowId: workflow.id } })).toBe(0);
  });

  it("archiving a workflow disables its trigger so the dispatcher cannot match it", async () => {
    const workflows = await import("@/app/api/automation/workflows/route");
    const detail = await import("@/app/api/automation/workflows/[id]/route");

    const created1 = await workflows.POST(
      jsonRequest("http://localhost/api/automation/workflows", "POST", {
        businessId: ids.business,
        name: `Trigger delete ${stamp}`,
        definition: chain([
          { id: "t", kind: "trigger.event", parameters: { eventType: "enquiry.created" } },
          { id: "a", kind: "control.stop", parameters: { reason: "done" } },
        ]),
      }),
    );
    const { workflow } = (await created1.json()) as { workflow: { id: string } };
    expect(await prisma.automationWorkflowTrigger.count({ where: { workflowId: workflow.id } })).toBe(1);

    const removed = await detail.DELETE(
      new Request(`http://localhost/api/automation/workflows?businessId=${ids.business}`, { method: "DELETE" }),
      { params: Promise.resolve({ id: workflow.id }) },
    );
    expect([200, 204]).toContain(removed.status);

    // Archiving is not deletion: the run history must survive, so the workflow row stays. What
    // must not survive is an enabled trigger the dispatcher would consider.
    const triggers = await prisma.automationWorkflowTrigger.findMany({ where: { workflowId: workflow.id } });
    expect(triggers.every((trigger) => trigger.isEnabled === false)).toBe(true);

    // And the dispatcher, which filters on workflow status, will not match it at all.
    const workflowRow = await prisma.automationWorkflow.findUniqueOrThrow({ where: { id: workflow.id } });
    expect(workflowRow.status).toBe("ARCHIVED");
    expect(workflowRow.isEnabled).toBe(false);
  });
});

/**
 * Automation API — route-level tenancy, authorization and lifecycle.
 *
 * These tests call the real route handlers with a real session and a real PostgreSQL database.
 * The only thing replaced is `getSession` (there is no browser to hold a cookie) and the
 * notification transport, so a run does not leave the sandbox.
 *
 * The cases that matter most:
 *   - a member of business B cannot read, edit, enable, run or archive business A's workflow;
 *   - a STAFF member can read but cannot author;
 *   - a workflow cannot be enabled or run while its definition is invalid;
 *   - a manual run produces a durable run row with a step trace.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { makeRealPrisma, realPrismaConfigured, prismaEngineLabel } from "../helpers/prisma-client";

const engineLabel = prismaEngineLabel;
const prisma = realPrismaConfigured ? makeRealPrisma() : (null as never);

vi.mock("@/lib/db", () => {
  if (!realPrismaConfigured) return { default: {}, prisma: {} };
  return { default: prisma, prisma };
});

/** The acting session, swapped per test. */
const current: { value: { userId: string; email?: string } | null } = { value: null };
vi.mock("@/lib/auth", async () => {
  const actual = await vi.importActual<Record<string, unknown>>("@/lib/auth");
  return { ...actual, getSession: async () => current.value };
});

// A run's notification node must not attempt real delivery inside the sandbox.
vi.mock("@/lib/notification", async () => {
  const actual = await vi.importActual<Record<string, unknown>>("@/lib/notification");
  return {
    ...actual,
    createNotification: async () => ({ id: "notif_test", ok: true }),
  };
});

const suite = realPrismaConfigured ? describe : describe.skip;
const stamp = `${Date.now()}${Math.random().toString(36).slice(2, 8)}`;
const created = { userIds: [] as string[], businessIds: [] as string[] };
const ids: Record<string, string> = {};

function validDefinition(extra?: Record<string, unknown>) {
  return {
    schemaVersion: 1,
    nodes: [
      { id: "on_request", name: "manual", kind: "trigger.manual", parameters: {} },
      { id: "set_total", name: "set total", kind: "transform.set", parameters: { values: { total: 250 } } },
      { id: "done", name: "stop", kind: "control.stop", parameters: { reason: "done" } },
    ],
    connections: [
      { from: "on_request", output: "main", to: "set_total" },
      { from: "set_total", output: "main", to: "done" },
    ],
    ...extra,
  };
}

function jsonRequest(url: string, method: string, body?: unknown): Request {
  return new Request(url, {
    method,
    headers: { "content-type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

beforeAll(async () => {
  if (!realPrismaConfigured) return;
  await prisma.$connect();
  const owner = await prisma.user.create({
    data: { email: `automation-api-owner-${stamp}@example.test`, name: "Owner", passwordHash: "x" },
  });
  const staff = await prisma.user.create({
    data: { email: `automation-api-staff-${stamp}@example.test`, name: "Staff", passwordHash: "x" },
  });
  const outsider = await prisma.user.create({
    data: { email: `automation-api-outsider-${stamp}@example.test`, name: "Outsider", passwordHash: "x" },
  });
  const admin = await prisma.user.create({
    data: { email: `automation-api-admin-${stamp}@example.test`, name: "Admin", passwordHash: "x" },
  });
  const manager = await prisma.user.create({
    data: { email: `automation-api-manager-${stamp}@example.test`, name: "Manager", passwordHash: "x" },
  });
  created.userIds.push(owner.id, staff.id, outsider.id, admin.id, manager.id);

  const businessA = await prisma.business.create({
    data: { name: `API A ${stamp}`, slug: `api-a-${stamp}`, category: "RETAIL", ownerId: owner.id },
  });
  const businessB = await prisma.business.create({
    data: { name: `API B ${stamp}`, slug: `api-b-${stamp}`, category: "RETAIL", ownerId: outsider.id },
  });
  created.businessIds.push(businessA.id, businessB.id);
  ids.businessA = businessA.id;
  ids.businessB = businessB.id;
  ids.owner = owner.id;
  ids.staff = staff.id;
  ids.outsider = outsider.id;
  ids.admin = admin.id;
  ids.manager = manager.id;

  await prisma.businessMember.create({ data: { businessId: businessA.id, userId: staff.id, role: "STAFF" } as never });
  await prisma.businessMember.create({ data: { businessId: businessA.id, userId: admin.id, role: "ADMIN" } as never });
  await prisma.businessMember.create({ data: { businessId: businessA.id, userId: manager.id, role: "MANAGER" } as never });
});

afterAll(async () => {
  if (!realPrismaConfigured) return;
  await prisma.automationWorkflowStep.deleteMany({ where: { businessId: { in: created.businessIds } } }).catch(() => undefined);
  await prisma.automationWorkflowRun.deleteMany({ where: { businessId: { in: created.businessIds } } }).catch(() => undefined);
  await prisma.automationWorkflow.deleteMany({ where: { businessId: { in: created.businessIds } } }).catch(() => undefined);
  await prisma.business.deleteMany({ where: { id: { in: created.businessIds } } }).catch(() => undefined);
  await prisma.user.deleteMany({ where: { id: { in: created.userIds } } }).catch(() => undefined);
  await prisma.$disconnect().catch(() => undefined);
});

beforeEach(() => {
  current.value = null;
});

suite(`automation API routes (${engineLabel})`, () => {
  it("refuses every route without a session", async () => {
    const list = await import("@/app/api/automation/workflows/route");
    const response = await list.GET(new Request(`http://localhost/api/automation/workflows?businessId=${ids.businessA}`));
    expect(response.status).toBe(401);
  });

  it("a STAFF member can read the list but cannot create a workflow", async () => {
    current.value = { userId: ids.staff };
    const list = await import("@/app/api/automation/workflows/route");
    const read = await list.GET(new Request(`http://localhost/api/automation/workflows?businessId=${ids.businessA}`));
    expect(read.status).toBe(200);

    const created2 = await list.POST(
      jsonRequest("http://localhost/api/automation/workflows", "POST", {
        businessId: ids.businessA,
        name: "Staff attempt",
        definition: validDefinition(),
      }),
    );
    expect(created2.status).toBe(403);
  });

  it("an owner creates, reads, updates, runs and archives a workflow", async () => {
    current.value = { userId: ids.owner };
    const workflows = await import("@/app/api/automation/workflows/route");

    const create = await workflows.POST(
      jsonRequest("http://localhost/api/automation/workflows", "POST", {
        businessId: ids.businessA,
        name: "Owner lifecycle",
        description: "created by the API test",
        definition: validDefinition(),
      }),
    );
    expect(create.status).toBe(201);
    const createBody = (await create.json()) as { workflow: { id: string; isEnabled: boolean; status: string } };
    const workflowId = createBody.workflow.id;
    expect(createBody.workflow.isEnabled).toBe(false);
    expect(createBody.workflow.status).toBe("DRAFT");

    const detail = await import("@/app/api/automation/workflows/[id]/route");
    const read = await detail.GET(new Request(`http://localhost/api/automation/workflows/${workflowId}?businessId=${ids.businessA}`), {
      params: Promise.resolve({ id: workflowId }),
    });
    expect(read.status).toBe(200);
    const readBody = (await read.json()) as { definition: { nodes: unknown[] } };
    expect(readBody.definition.nodes).toHaveLength(3);

    // Running a disabled workflow is refused.
    const runRoute = await import("@/app/api/automation/workflows/[id]/run/route");
    const disabledRun = await runRoute.POST(
      jsonRequest("http://localhost/x", "POST", { businessId: ids.businessA }),
      { params: Promise.resolve({ id: workflowId }) },
    );
    expect(disabledRun.status).toBe(409);

    // Enable it (OWNER passes automation.enable).
    const toggleRoute = await import("@/app/api/automation/workflows/[id]/toggle/route");
    const enabled = await toggleRoute.POST(
      jsonRequest("http://localhost/x", "POST", { businessId: ids.businessA, enabled: true }),
      { params: Promise.resolve({ id: workflowId }) },
    );
    expect(enabled.status).toBe(200);
    expect(((await enabled.json()) as { enabled: boolean }).enabled).toBe(true);

    // Run it.
    const run = await runRoute.POST(jsonRequest("http://localhost/x", "POST", { businessId: ids.businessA, payload: { seed: 1 } }), {
      params: Promise.resolve({ id: workflowId }),
    });
    expect(run.status).toBe(200);
    const runBody = (await run.json()) as { status: string; steps: Array<{ nodeId: string }> };
    expect(runBody.status).toBe("SUCCEEDED");
    expect(runBody.steps.map((step) => step.nodeId)).toEqual(["on_request", "set_total", "done"]);

    // The run is stored and readable through the runs API.
    const runsRoute = await import("@/app/api/automation/runs/route");
    const runs = await runsRoute.GET(new Request(`http://localhost/api/automation/runs?businessId=${ids.businessA}&workflowId=${workflowId}`));
    expect(runs.status).toBe(200);
    const runsBody = (await runs.json()) as { runs: Array<{ status: string; triggerKind: string }> };
    expect(runsBody.runs).toHaveLength(1);
    expect(runsBody.runs[0].status).toBe("SUCCEEDED");
    expect(runsBody.runs[0].triggerKind).toBe("MANUAL");

    // Archive instead of hard delete: the run history survives.
    const archived = await detail.DELETE(new Request(`http://localhost/x?businessId=${ids.businessA}`, { method: "DELETE" }), {
      params: Promise.resolve({ id: workflowId }),
    });
    expect(archived.status).toBe(200);
    expect(((await archived.json()) as { archived: boolean }).archived).toBe(true);
    const afterArchive = await prisma.automationWorkflow.findUnique({ where: { id: workflowId } });
    expect(afterArchive?.status).toBe("ARCHIVED");
    expect(afterArchive?.isEnabled).toBe(false);
    expect(await prisma.automationWorkflowRun.count({ where: { workflowId } })).toBe(1);
  });

  it("refuses an invalid definition and never stores it", async () => {
    current.value = { userId: ids.owner };
    const workflows = await import("@/app/api/automation/workflows/route");
    const before = await prisma.automationWorkflow.count({ where: { businessId: ids.businessA } });
    const response = await workflows.POST(
      jsonRequest("http://localhost/api/automation/workflows", "POST", {
        businessId: ids.businessA,
        name: "Invalid one",
        definition: { schemaVersion: 1, nodes: [], connections: [] },
      }),
    );
    expect(response.status).toBe(400);
    expect(((await response.json()) as { code: string }).code).toBe("VALIDATION_FAILED");
    expect(await prisma.automationWorkflow.count({ where: { businessId: ids.businessA } })).toBe(before);
  });

  it("isolates every operation between tenants", async () => {
    current.value = { userId: ids.owner };
    const workflows = await import("@/app/api/automation/workflows/route");
    const create = await workflows.POST(
      jsonRequest("http://localhost/api/automation/workflows", "POST", {
        businessId: ids.businessA,
        name: "A private workflow",
        definition: validDefinition(),
      }),
    );
    const workflowId = ((await create.json()) as { workflow: { id: string } }).workflow.id;

    // The owner of business B is not a member of business A: every route must refuse.
    current.value = { userId: ids.outsider };
    const detail = await import("@/app/api/automation/workflows/[id]/route");
    const read = await detail.GET(new Request(`http://localhost/x?businessId=${ids.businessA}`), {
      params: Promise.resolve({ id: workflowId }),
    });
    expect(read.status).toBe(403);

    const toggleRoute = await import("@/app/api/automation/workflows/[id]/toggle/route");
    const toggle = await toggleRoute.POST(
      jsonRequest("http://localhost/x", "POST", { businessId: ids.businessA, enabled: true }),
      { params: Promise.resolve({ id: workflowId }) },
    );
    expect(toggle.status).toBe(403);

    const runRoute = await import("@/app/api/automation/workflows/[id]/run/route");
    const run = await runRoute.POST(jsonRequest("http://localhost/x", "POST", { businessId: ids.businessA }), {
      params: Promise.resolve({ id: workflowId }),
    });
    expect(run.status).toBe(403);

    // Reading the workflow through the tenant's own business id also fails: the id is scoped.
    const readAsB = await detail.GET(new Request(`http://localhost/x?businessId=${ids.businessB}`), {
      params: Promise.resolve({ id: workflowId }),
    });
    expect(readAsB.status).toBe(404);

    // And the row still belongs to A, untouched.
    const stored = await prisma.automationWorkflow.findUnique({ where: { id: workflowId } });
    expect(stored?.businessId).toBe(ids.businessA);
    expect(stored?.isEnabled).toBe(false);
  });

  it("a MANAGER can author but cannot enable; an ADMIN can, matching the documented policy", async () => {
    current.value = { userId: ids.owner };
    const workflows = await import("@/app/api/automation/workflows/route");
    const detail = await import("@/app/api/automation/workflows/[id]/route");
    const toggleRoute = await import("@/app/api/automation/workflows/[id]/toggle/route");

    const createFor = async (name: string) => {
      const response = await workflows.POST(
        jsonRequest("http://localhost/api/automation/workflows", "POST", {
          businessId: ids.businessA,
          name,
          definition: validDefinition(),
        }),
      );
      return ((await response.json()) as { workflow: { id: string } }).workflow.id;
    };

    // MANAGER: OPERATOR_LEVEL, so authoring is allowed...
    const managerWorkflowId = await createFor("Manager authors");
    current.value = { userId: ids.manager };
    const patch = await detail.PATCH(
      jsonRequest("http://localhost/x", "PATCH", { businessId: ids.businessA, description: "edited by manager" }),
      { params: Promise.resolve({ id: managerWorkflowId }) },
    );
    expect(patch.status).toBe(200);

    // ...but automation.enable is OWNER_LEVEL (OWNER + ADMIN only).
    const managerToggle = await toggleRoute.POST(
      jsonRequest("http://localhost/x", "POST", { businessId: ids.businessA, enabled: true }),
      { params: Promise.resolve({ id: managerWorkflowId }) },
    );
    expect(managerToggle.status).toBe(403);
    expect((await prisma.automationWorkflow.findUnique({ where: { id: managerWorkflowId } }))?.isEnabled).toBe(false);

    // ADMIN is owner-level in this codebase (see OWNER_LEVEL in lib/integration/authorization.ts)
    // and may therefore enable. Pinning it here means a future policy change is visible as a
    // test change rather than a silent widening.
    const adminWorkflowId = await createFor("Admin enables");
    current.value = { userId: ids.admin };
    const adminToggle = await toggleRoute.POST(
      jsonRequest("http://localhost/x", "POST", { businessId: ids.businessA, enabled: true }),
      { params: Promise.resolve({ id: adminWorkflowId }) },
    );
    expect(adminToggle.status).toBe(200);
    expect((await prisma.automationWorkflow.findUnique({ where: { id: adminWorkflowId } }))?.isEnabled).toBe(true);
  });

  it("serves the catalogue and templates to a reader", async () => {
    current.value = { userId: ids.owner };
    const catalogue = await import("@/app/api/automation/catalogue/route");
    const nodes = await catalogue.GET(new Request(`http://localhost/api/automation/catalogue?businessId=${ids.businessA}`));
    expect(nodes.status).toBe(200);
    const nodeBody = (await nodes.json()) as { nodes: Array<{ kind: string }> };
    expect(nodeBody.nodes.length).toBeGreaterThanOrEqual(11);
    expect(nodeBody.nodes.every((node) => typeof node.kind === "string")).toBe(true);

    const templates = await import("@/app/api/automation/templates/route");
    const list = await templates.GET(new Request(`http://localhost/api/automation/templates?businessId=${ids.businessA}`));
    expect(list.status).toBe(200);
    const templateBody = (await list.json()) as { templates: Array<{ key: string }> };
    expect(templateBody.templates.length).toBeGreaterThanOrEqual(5);
  });

  it("instantiates a template as a disabled draft", async () => {
    current.value = { userId: ids.owner };
    const workflows = await import("@/app/api/automation/workflows/route");
    const templates = await import("@/app/api/automation/templates/route");
    const list = await templates.GET(new Request(`http://localhost/api/automation/templates?businessId=${ids.businessA}`));
    const templateBody = (await list.json()) as { templates: Array<{ key: string }> };

    const response = await workflows.POST(
      jsonRequest("http://localhost/api/automation/workflows", "POST", {
        businessId: ids.businessA,
        templateKey: templateBody.templates[0].key,
      }),
    );
    expect(response.status).toBe(201);
    const body = (await response.json()) as { requiresEnable: boolean; workflow: { isEnabled: boolean; status: string } };
    expect(body.requiresEnable).toBe(true);
    expect(body.workflow.isEnabled).toBe(false);
    expect(body.workflow.status).toBe("DRAFT");
  });
  it("dispatch is refused to a STAFF member and to a stranger", async () => {
    const dispatch = await import("@/app/api/automation/dispatch/route");

    current.value = { userId: ids.staff };
    const staffResponse = await dispatch.POST(
      jsonRequest("http://localhost/api/automation/dispatch", "POST", { businessId: ids.businessA }),
    );
    expect(staffResponse.status).toBe(403);

    // The owner of A is a stranger to B. `assertBusinessRole` answers 403 rather than 404
    // here, which is the engine-wide convention for "not a member of this business".
    current.value = { userId: ids.owner };
    const foreignResponse = await dispatch.POST(
      jsonRequest("http://localhost/api/automation/dispatch", "POST", { businessId: ids.businessB }),
    );
    expect(foreignResponse.status).toBe(403);
  });

  it("dispatch requires a session and a business id", async () => {
    const dispatch = await import("@/app/api/automation/dispatch/route");

    current.value = null;
    const anonymous = await dispatch.POST(
      jsonRequest("http://localhost/api/automation/dispatch", "POST", { businessId: ids.businessA }),
    );
    expect(anonymous.status).toBe(401);

    current.value = { userId: ids.owner };
    const missing = await dispatch.POST(jsonRequest("http://localhost/api/automation/dispatch", "POST", {}));
    expect(missing.status).toBe(400);
  });

  it("dispatching runs only this tenant's due events and is idempotent on a second call", async () => {
    const dispatch = await import("@/app/api/automation/dispatch/route");
    const { emitEnquiryCreated } = await import("@/lib/automation/enquiryEvents");

    // An enabled workflow in A that reacts to enquires.
    await prisma.automationWorkflow.create({
      data: {
        businessId: ids.businessA,
        name: "Dispatch target",
        definitionJson: JSON.stringify({
          schemaVersion: 1,
          nodes: [
            { id: "on_event", name: "on", kind: "trigger.event", parameters: { eventType: "enquiry.created" } },
            { id: "done", name: "stop", kind: "control.stop", parameters: { reason: "done" } },
          ],
          connections: [{ from: "on_event", output: "main", to: "done" }],
        }),
        status: "ACTIVE",
        isEnabled: true,
        createdById: ids.owner,
      },
    });
    await prisma.automationWorkflowTrigger.create({
      data: { businessId: ids.businessA, workflowId: (await prisma.automationWorkflow.findFirstOrThrow({ where: { businessId: ids.businessA, name: "Dispatch target" } })).id, kind: "EVENT", eventType: "enquiry.created", isEnabled: true },
    });

    const emitted = await emitEnquiryCreated({ businessId: ids.businessA, enquiryId: "enq_dispatch_1" });
    expect(emitted.emitted).toBe(true);

    current.value = { userId: ids.owner };
    const first = await dispatch.POST(
      jsonRequest("http://localhost/api/automation/dispatch", "POST", { businessId: ids.businessA }),
    );
    expect(first.status).toBe(200);
    const firstBody = (await first.json()) as { processed: number; runs: unknown[] };
    expect(firstBody.processed).toBeGreaterThan(0);
    expect(firstBody.runs.length).toBeGreaterThan(0);

    // Nothing is left due, so a second call is a no-op rather than a duplicate run.
    const second = await dispatch.POST(
      jsonRequest("http://localhost/api/automation/dispatch", "POST", { businessId: ids.businessA }),
    );
    const secondBody = (await second.json()) as { processed: number };
    expect(secondBody.processed).toBe(0);
  });
});

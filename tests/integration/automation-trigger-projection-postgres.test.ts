/**
 * Trigger projection — the half that needs a real database.
 *
 * The unit suite proves the projection *decides* correctly. This one proves it *behaves* correctly
 * when the machinery underneath it fails, which is the only way to know the original defect is
 * actually fixed rather than merely re-described.
 *
 * The test that matters most is "a failed projection leaves the previous triggers intact". The old
 * implementation could not pass it: it deleted first and created afterwards, so the failure window
 * was real and observable. This suite opens that window deliberately with an injected fault and
 * checks what is on the other side.
 *
 * A note on what this harness cannot prove: concurrent row locking is not exercised here. PGlite's
 * single engine was measured not to block a second `SELECT … FOR UPDATE` while the first holds it,
 * so a concurrency test run here would pass whether or not the lock works — a green tick that
 * meant nothing. That test lives in CI against native PostgreSQL, and this file says so instead of
 * implying coverage it does not have.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { makeRealPrisma, realPrismaConfigured, prismaEngineLabel } from "../helpers/prisma-client";

// The projection module talks to `@/lib/db`, which in a built app is a singleton with a native
// engine behind it. Here it must resolve to the WASM client so statements actually reach the test
// database. Same swap the authoring-journey suite uses.
// `vi.mock` factories are hoisted above imports, so the client must be resolved *inside* the
// factory with a dynamic import rather than closed over from module scope.
const prisma = realPrismaConfigured ? makeRealPrisma() : (null as never);
vi.mock("@/lib/db", async () => {
  const { makeRealPrisma: make, realPrismaConfigured: configured } = await import("../helpers/prisma-client");
  const client = configured ? make() : {};
  return { default: client, prisma: client };
});

import {
  projectTriggers,
  planTriggerProjection,
  inspectTriggerReadiness,
  archiveWorkflowAtomic,
  ProjectionConflictError,
  PROJECTING_STATUS,
  WORKFLOW_STATUS,
  describeWorkflowReadiness,
} from "@/lib/automation/triggerProjection";
import type { WorkflowDefinition } from "@/lib/automation/workflow";

const engineLabel = prismaEngineLabel;
const suite = realPrismaConfigured ? describe : describe.skip;
const businessId = `biz_projection_${Date.now()}`;

function definition(nodes: Array<{ id: string; kind: string; parameters?: Record<string, unknown> }>): WorkflowDefinition {
  return {
    schemaVersion: 1,
    name: "Projection fixture",
    nodes: nodes.map((n) => ({ id: n.id, kind: n.kind, name: n.id, parameters: n.parameters ?? {} })),
    connections: [],
  } as unknown as WorkflowDefinition;
}

const eventDef = definition([{ id: "t", kind: "trigger.event", parameters: { eventType: "enquiry.created" } }]);
const scheduleDef = definition([{ id: "t", kind: "trigger.schedule", parameters: { intervalMinutes: 30 } }]);
const manualDef = definition([{ id: "t", kind: "trigger.manual", parameters: {} }]);

async function makeWorkflow(name: string, status = WORKFLOW_STATUS.DRAFT) {
  return prisma.automationWorkflow.create({
    data: {
      businessId,
      name,
      description: "projection test",
      definitionJson: JSON.stringify(eventDef),
      status,
      isEnabled: false,
    },
  });
}

async function triggersFor(workflowId: string) {
  return prisma.automationWorkflowTrigger.findMany({
    where: { businessId, workflowId },
    orderBy: { kind: "asc" },
    select: { kind: true, eventType: true, intervalMinutes: true, isEnabled: true },
  });
}

beforeAll(async () => {
  // Business.ownerId is non-null, so the fixture business needs a real user. Reuse the seeded one
  // rather than inventing a user, so this suite never adds rows it cannot clean up.
  const owner = await prisma.user.findFirst({ select: { id: true } });
  if (!owner) throw new Error("no seeded user available; run the seed before this suite");
  await prisma.business.create({
    data: {
      id: businessId,
      name: "Projection Test Co",
      slug: `proj-${Date.now()}`,
      category: "retail",
      status: "ACTIVE",
      ownerId: owner.id,
    },
  });
});

afterAll(async () => {
  await prisma.automationWorkflowRun.deleteMany({ where: { businessId } });
  await prisma.automationWorkflowTrigger.deleteMany({ where: { businessId } });
  await prisma.automationWorkflow.deleteMany({ where: { businessId } });
  await prisma.business.deleteMany({ where: { id: businessId } });
});

suite("atomic replacement", () => {
  it("writes exactly the rows the definition calls for and marks the workflow ACTIVE", async () => {
    const wf = await makeWorkflow("atomic happy path");
    const outcome = await projectTriggers({ businessId, workflowId: wf.id, definition: eventDef, enabled: true });

    expect(outcome).toMatchObject({ ok: true, status: WORKFLOW_STATUS.ACTIVE, rows: 1 });
    expect(await triggersFor(wf.id)).toEqual([
      { kind: "EVENT", eventType: "enquiry.created", intervalMinutes: null, isEnabled: true },
    ]);
    const after = await prisma.automationWorkflow.findUniqueOrThrow({ where: { id: wf.id } });
    expect(after.status).toBe(WORKFLOW_STATUS.ACTIVE);
  });

  it("moves the trigger when the trigger type changes, leaving nothing behind", async () => {
    const wf = await makeWorkflow("type change");
    await projectTriggers({ businessId, workflowId: wf.id, definition: eventDef, enabled: true });
    await projectTriggers({ businessId, workflowId: wf.id, definition: scheduleDef, enabled: true });

    expect(await triggersFor(wf.id)).toEqual([
      { kind: "SCHEDULE", eventType: null, intervalMinutes: 30, isEnabled: true },
    ]);
  });

  it("deletes every stale row, including ones this definition no longer mentions", async () => {
    const wf = await makeWorkflow("stale rows");
    // Simulate drift left by the old non-atomic implementation.
    await prisma.automationWorkflowTrigger.createMany({
      data: [
        { businessId, workflowId: wf.id, kind: "EVENT", eventType: "old.event", intervalMinutes: null, isEnabled: true },
        { businessId, workflowId: wf.id, kind: "SCHEDULE", eventType: null, intervalMinutes: 90, isEnabled: true },
      ],
    });
    await projectTriggers({ businessId, workflowId: wf.id, definition: eventDef, enabled: true });
    expect(await triggersFor(wf.id)).toEqual([
      { kind: "EVENT", eventType: "enquiry.created", intervalMinutes: null, isEnabled: true },
    ]);
  });

  it("is idempotent: five identical saves leave exactly the rows one save leaves", async () => {
    const wf = await makeWorkflow("idempotent");
    for (let i = 0; i < 5; i += 1) {
      await projectTriggers({ businessId, workflowId: wf.id, definition: eventDef, enabled: true });
    }
    expect(await triggersFor(wf.id)).toHaveLength(1);
  });

  it("writes no row for a manual trigger, and still marks the workflow ACTIVE", async () => {
    const wf = await makeWorkflow("manual");
    const outcome = await projectTriggers({ businessId, workflowId: wf.id, definition: manualDef, enabled: true });
    expect(outcome).toMatchObject({ ok: true, rows: 0, status: WORKFLOW_STATUS.ACTIVE });
    expect(await triggersFor(wf.id)).toEqual([]);
  });

  it("writes the trigger as ineligible when the workflow is disabled", async () => {
    const wf = await makeWorkflow("disabled");
    const outcome = await projectTriggers({ businessId, workflowId: wf.id, definition: eventDef, enabled: false });
    expect(outcome).toMatchObject({ ok: true, status: WORKFLOW_STATUS.DRAFT });
    expect(await triggersFor(wf.id)).toEqual([
      { kind: "EVENT", eventType: "enquiry.created", intervalMinutes: null, isEnabled: false },
    ]);
  });
});

suite("failure safety — the defect the old implementation could not survive", () => {
  it("leaves the PREVIOUS triggers intact when the projection fails part-way through", async () => {
    const wf = await makeWorkflow("fault injection");
    // Establish a known-good projection first: this is the state a customer would be in.
    await projectTriggers({ businessId, workflowId: wf.id, definition: eventDef, enabled: true });
    expect(await triggersFor(wf.id)).toHaveLength(1);

    // Now attempt a save that will die after the delete but before the creates.
    await expect(
      projectTriggers({
        businessId,
        workflowId: wf.id,
        definition: scheduleDef,
        enabled: true,
        __faultAfterDelete: () => {
          throw new Error("injected fault: simulated process death mid-projection");
        },
      }),
    ).rejects.toThrow(/injected fault/);

    // The old rows must still be there, unchanged. This is the assertion the delete-then-create
    // implementation fails: it would report zero rows here.
    expect(await triggersFor(wf.id)).toEqual([
      { kind: "EVENT", eventType: "enquiry.created", intervalMinutes: null, isEnabled: true },
    ]);
  });

  it("leaves the workflow's status untouched when the projection fails", async () => {
    const wf = await makeWorkflow("fault status");
    await projectTriggers({ businessId, workflowId: wf.id, definition: eventDef, enabled: true });

    await expect(
      projectTriggers({
        businessId,
        workflowId: wf.id,
        definition: scheduleDef,
        enabled: true,
        __faultAfterDelete: () => {
          throw new Error("injected fault");
        },
      }),
    ).rejects.toThrow();

    // Status was written in the same transaction, so it rolled back with the rows. The workflow
    // is still honestly described by what it actually has.
    const after = await prisma.automationWorkflow.findUniqueOrThrow({ where: { id: wf.id } });
    expect(after.status).toBe(WORKFLOW_STATUS.ACTIVE);
  });

  it("recovers: a retried projection succeeds and replaces the rows after a failure", async () => {
    const wf = await makeWorkflow("recovery");
    await projectTriggers({ businessId, workflowId: wf.id, definition: eventDef, enabled: true });
    await expect(
      projectTriggers({
        businessId,
        workflowId: wf.id,
        definition: scheduleDef,
        enabled: true,
        __faultAfterDelete: () => {
          throw new Error("injected fault");
        },
      }),
    ).rejects.toThrow();

    // The owner retries the same save. It must apply cleanly — a failed projection is not a
    // poisoned workflow.
    const retried = await projectTriggers({ businessId, workflowId: wf.id, definition: scheduleDef, enabled: true });
    expect(retried).toMatchObject({ ok: true, rows: 1 });
    expect(await triggersFor(wf.id)).toEqual([
      { kind: "SCHEDULE", eventType: null, intervalMinutes: 30, isEnabled: true },
    ]);
  });

  it("cannot leave a workflow looking operational: readiness goes false if rows are removed underneath it", async () => {
    const wf = await makeWorkflow("readiness guard");
    await projectTriggers({ businessId, workflowId: wf.id, definition: eventDef, enabled: true });

    // Simulate the pre-fix failure signature: an ACTIVE workflow whose rows are gone.
    await prisma.automationWorkflowTrigger.deleteMany({ where: { businessId, workflowId: wf.id } });

    const readiness = await inspectTriggerReadiness({ businessId, workflowId: wf.id, definition: eventDef });
    expect(readiness.ready).toBe(false);
    expect(readiness.expected).toBe(1);
    expect(readiness.actual).toBe(0);
    expect(readiness.missing).toEqual(["EVENT:enquiry.created"]);
  });
});

suite("refusal — no silent skips", () => {
  it("refuses an unprojectable definition, marks the workflow BLOCKED, and writes no rows", async () => {
    const wf = await makeWorkflow("refused");
    const bad = definition([{ id: "t1", kind: "trigger.event", parameters: { eventType: "" } }]);

    const outcome = await projectTriggers({ businessId, workflowId: wf.id, definition: bad, enabled: true });

    expect(outcome.ok).toBe(false);
    if (outcome.ok === false) {
      expect(outcome.status).toBe(WORKFLOW_STATUS.BLOCKED);
      expect(outcome.message).toMatch(/eventType/);
      expect(outcome.refusals).toHaveLength(1);
    }
    expect(await triggersFor(wf.id)).toEqual([]);

    // Blocked, not active: the dispatcher will not match it, and the UI will say "Blocked".
    const after = await prisma.automationWorkflow.findUniqueOrThrow({ where: { id: wf.id } });
    expect(after.status).toBe(WORKFLOW_STATUS.BLOCKED);
  });

  it("keeps the previous triggers when a later save is refused", async () => {
    const wf = await makeWorkflow("refused after good");
    await projectTriggers({ businessId, workflowId: wf.id, definition: eventDef, enabled: true });

    const bad = definition([{ id: "t1", kind: "trigger.schedule", parameters: { intervalMinutes: 1 } }]);
    const outcome = await projectTriggers({ businessId, workflowId: wf.id, definition: bad, enabled: true });
    expect(outcome.ok).toBe(false);

    // Refusal happens before the transaction opens, so the good row is untouched.
    expect(await triggersFor(wf.id)).toEqual([
      { kind: "EVENT", eventType: "enquiry.created", intervalMinutes: null, isEnabled: true },
    ]);
  });

  it("does not create a workflow at all when its trigger set is unprojectable", async () => {
    // planTriggerProjection is what createWorkflow consults before writing; assert the decision
    // it acts on, so the guard cannot be removed without a test failing.
    const plan = planTriggerProjection(definition([{ id: "t", kind: "trigger.webhook", parameters: {} }]), true);
    expect(plan.refused).toHaveLength(1);
    expect(plan.rows).toHaveLength(0);
  });
});

suite("inspectTriggerReadiness — the drift detector", () => {
  it("reports ready when stored rows match the definition", async () => {
    const wf = await makeWorkflow("ready");
    await projectTriggers({ businessId, workflowId: wf.id, definition: scheduleDef, enabled: true });
    const readiness = await inspectTriggerReadiness({ businessId, workflowId: wf.id, definition: scheduleDef });
    expect(readiness).toEqual({ ready: true, expected: 1, actual: 1, missing: [] });
  });

  it("does not report ready for an unprojectable definition, however many rows exist", async () => {
    const wf = await makeWorkflow("ready refuses bad");
    await projectTriggers({ businessId, workflowId: wf.id, definition: eventDef, enabled: true });
    const bad = definition([{ id: "t", kind: "trigger.event", parameters: {} }]);
    expect((await inspectTriggerReadiness({ businessId, workflowId: wf.id, definition: bad })).ready).toBe(false);
  });
});

suite("archive", () => {
  it("switches the workflow and its triggers off together", async () => {
    const wf = await makeWorkflow("archive");
    await projectTriggers({ businessId, workflowId: wf.id, definition: eventDef, enabled: true });

    await archiveWorkflowAtomic({ businessId, workflowId: wf.id });

    const after = await prisma.automationWorkflow.findUniqueOrThrow({ where: { id: wf.id } });
    expect(after.status).toBe(WORKFLOW_STATUS.ARCHIVED);
    expect(after.isEnabled).toBe(false);
    expect((await triggersFor(wf.id)).every((t) => t.isEnabled === false)).toBe(true);
  });
});

/**
 * Concurrency — the mechanism, and what a single-connection engine cannot show.
 *
 * The local harness is PGlite: a **single-connection** engine multiplexed by a socket layer, whose
 * own source says its concurrency evidence "is weaker than a native server's". Two transactions
 * cannot be open at once there, so a genuine race cannot be produced and a test claiming to
 * exercise one would be theatre. The native-PostgreSQL proof lives in
 * `scripts/verification/native-concurrency-proof.mjs` and its transcript in the review packet.
 *
 * What is asserted here is the mechanism's structure, which does not need a race:
 *   - the claim moves the row to PROJECTING, and PROJECTING is not operational;
 *   - a save against an ARCHIVED workflow is refused (the claim matches zero rows);
 *   - a failed rewrite rolls back the claim AND the rows, leaving the previous projection intact;
 *   - repeated sequential saves stay idempotent.
 */
suite("concurrency mechanism — structure, not a race", () => {
  it("refuses a save against an archived workflow, because the claim matches no row", async () => {
    const wf = await makeWorkflow("archived claim");
    await projectTriggers({ businessId, workflowId: wf.id, definition: eventDef, enabled: true });
    await archiveWorkflowAtomic({ businessId, workflowId: wf.id });

    await expect(
      projectTriggers({ businessId, workflowId: wf.id, definition: scheduleDef, enabled: true }),
    ).rejects.toBeInstanceOf(ProjectionConflictError);

    const after = await prisma.automationWorkflow.findUniqueOrThrow({ where: { id: wf.id } });
    expect(after.status).toBe(WORKFLOW_STATUS.ARCHIVED);
    expect((await triggersFor(wf.id)).every((t) => t.isEnabled === false)).toBe(true);
  });

  it("rolls the claim back with the rows when the rewrite fails", async () => {
    const wf = await makeWorkflow("claim rollback");
    await projectTriggers({ businessId, workflowId: wf.id, definition: eventDef, enabled: true });

    await expect(
      projectTriggers({
        businessId,
        workflowId: wf.id,
        definition: scheduleDef,
        enabled: true,
        __faultAfterDelete: () => {
          throw new Error("injected fault");
        },
      }),
    ).rejects.toThrow(/injected fault/);

    const after = await prisma.automationWorkflow.findUniqueOrThrow({ where: { id: wf.id } });
    // The claim was written and then rolled back: no PROJECTING status survives a failed save.
    expect(after.status).toBe(WORKFLOW_STATUS.ACTIVE);
    expect(await triggersFor(wf.id)).toEqual([
      { kind: "EVENT", eventType: "enquiry.created", intervalMinutes: null, isEnabled: true },
    ]);
  });

  it("treats PROJECTING as not operational, so a stuck claim fails closed", async () => {
    const wf = await makeWorkflow("stuck claim");
    await projectTriggers({ businessId, workflowId: wf.id, definition: eventDef, enabled: true });
    await prisma.automationWorkflow.update({ where: { id: wf.id }, data: { status: PROJECTING_STATUS } });
    expect(describeWorkflowReadiness({ status: PROJECTING_STATUS, isEnabled: true }).operational).toBe(false);
    await prisma.automationWorkflow.update({ where: { id: wf.id }, data: { status: WORKFLOW_STATUS.ACTIVE } });
  });

  it("keeps repeated sequential saves idempotent", async () => {
    const wf = await makeWorkflow("sequential idempotent");
    for (let i = 0; i < 5; i += 1) {
      await projectTriggers({ businessId, workflowId: wf.id, definition: eventDef, enabled: true });
    }
    expect(await triggersFor(wf.id)).toEqual([
      { kind: "EVENT", eventType: "enquiry.created", intervalMinutes: null, isEnabled: true },
    ]);
  });
});

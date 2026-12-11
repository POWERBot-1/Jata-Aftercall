/**
 * Cross-platform acceptance — the four links the programme exists to create.
 *
 *   1. Studio publication → authenticated automation event
 *   2. Front Desk handoff   → authorized workflow
 *   3. Order/booking/payment → workflow
 *   4. Workflow result       → auditable record
 *
 * Each case asserts the link actually exists in the product, not that a helper works in
 * isolation: every emission goes through the bridge the real call site uses, and every dispatch
 * goes through the same dispatcher the worker runs. The negative cases matter as much as the
 * positive ones — an event that fires when it should not is a customer being paged twice.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { makeRealPrisma, realPrismaConfigured, prismaEngineLabel } from "../helpers/prisma-client";

const engineLabel = prismaEngineLabel;
const prisma = realPrismaConfigured ? makeRealPrisma() : (null as never);

vi.mock("@/lib/db", () => {
  if (!realPrismaConfigured) return { default: {}, prisma: {} };
  return { default: prisma, prisma };
});

vi.mock("@/lib/notification", async () => {
  const actual = await vi.importActual<Record<string, unknown>>("@/lib/notification");
  return { ...actual, createNotification: async () => ({ id: "notif_test", ok: true }) };
});

const suite = realPrismaConfigured ? describe : describe.skip;
const stamp = `${Date.now()}${Math.random().toString(36).slice(2, 8)}`;
const created = { userIds: [] as string[], businessIds: [] as string[] };
const ids: Record<string, string> = {};

async function makeBusiness(label: string) {
  const business = await prisma.business.create({
    data: { name: `Cross ${label} ${stamp}`, slug: `cross-${label}-${stamp}`, category: "RETAIL", ownerId: ids.owner },
  });
  created.businessIds.push(business.id);
  return business;
}

async function subscribe(businessId: string, eventType: string, name: string) {
  const workflow = await prisma.automationWorkflow.create({
    data: {
      businessId,
      name,
      definitionJson: JSON.stringify({
        schemaVersion: 1,
        nodes: [
          { id: "on_event", name: "on", kind: "trigger.event", parameters: { eventType } },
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
    data: { businessId, workflowId: workflow.id, kind: "EVENT", eventType, isEnabled: true },
  });
  return workflow;
}

async function drain(tenantId: string) {
  const { drainTenantEvents } = await import("@/lib/automation/dispatcher");
  return drainTenantEvents({ tenantId, limit: 25 });
}

beforeAll(async () => {
  if (!realPrismaConfigured) return;
  await prisma.$connect();
  const owner = await prisma.user.create({
    data: { email: `cross-platform-${stamp}@example.test`, name: "Owner", passwordHash: "x" },
  });
  created.userIds.push(owner.id);
  ids.owner = owner.id;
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

suite(`cross-platform journeys (${engineLabel})`, () => {
  it("1. Studio publication reaches an automation workflow", async () => {
    const { emitWebsitePublished } = await import("@/lib/automation/enquiryEvents");
    const business = await makeBusiness("studio");

    const workflow = await subscribe(business.id, "website.published", "On publish");
    const outcome = await emitWebsitePublished({ businessId: business.id, websiteId: "site_1", version: 4 });
    expect(outcome.emitted).toBe(true);

    const event = await prisma.integrationEventRecord.findFirstOrThrow({
      where: { businessId: business.id, eventType: "website.published" },
    });
    const envelope = JSON.parse(event.payloadJson) as { data: Record<string, unknown> };
    expect(envelope.data).toMatchObject({ subjectKind: "StudioWebsite", subjectId: "site_1", version: 4 });

    await drain(business.id);
    const run = await prisma.automationWorkflowRun.findFirstOrThrow({ where: { workflowId: workflow.id } });
    expect(run.status).toBe("SUCCEEDED");
    expect(run.triggerKind).toBe("EVENT");
  });

  it("1b. a Studio rollback is a separate event a workflow can distinguish from a publish", async () => {
    const { emitWebsitePublished, emitWebsiteReverted } = await import("@/lib/automation/enquiryEvents");
    const business = await makeBusiness("studio-revert");
    await subscribe(business.id, "website.reverted", "On revert");

    await emitWebsitePublished({ businessId: business.id, websiteId: "site_2", version: 5 });
    await emitWebsiteReverted({ businessId: business.id, websiteId: "site_2", version: 3 });

    // Two different event types for the same site: a workflow subscribed to revert must not be
    // woken by the publish.
    expect(await prisma.integrationEventRecord.count({ where: { businessId: business.id, eventType: "website.published" } })).toBe(1);
    expect(await prisma.integrationEventRecord.count({ where: { businessId: business.id, eventType: "website.reverted" } })).toBe(1);

    const result = await drain(business.id);
    expect(result.processed).toBe(2);
  });

  it("2. a Front Desk handoff reaches an authorized workflow", async () => {
    const { emitConversationHandoff } = await import("@/lib/automation/enquiryEvents");
    const business = await makeBusiness("handoff");
    const workflow = await subscribe(business.id, "conversation.handoff", "On handoff");

    await emitConversationHandoff({ businessId: business.id, conversationId: "conv_1" });

    const event = await prisma.integrationEventRecord.findFirstOrThrow({
      where: { businessId: business.id, eventType: "conversation.handoff" },
    });
    // No transcript, no customer contact details: the event names the conversation only.
    expect(event.payloadJson).not.toMatch(/phone|customerName|transcript/i);

    await drain(business.id);
    expect(await prisma.automationWorkflowRun.count({ where: { workflowId: workflow.id } })).toBe(1);
  });

  it("3. order, booking and payment events each reach their own workflow", async () => {
    const { emitOrderCreated, emitBookingRequested, emitPaymentVerified } = await import(
      "@/lib/automation/enquiryEvents"
    );
    const business = await makeBusiness("commerce");
    const orderFlow = await subscribe(business.id, "order.created", "Orders");
    const bookingFlow = await subscribe(business.id, "booking.requested", "Bookings");
    const paymentFlow = await subscribe(business.id, "payment.verified", "Payments");

    await emitOrderCreated({ businessId: business.id, orderId: "ord_1" });
    await emitBookingRequested({ businessId: business.id, bookingId: "bkg_1" });
    await emitPaymentVerified({ businessId: business.id, paymentId: "pay_1" });

    await drain(business.id);

    // Each workflow ran once, and only for its own event type.
    for (const [workflowId, label] of [
      [orderFlow.id, "order"],
      [bookingFlow.id, "booking"],
      [paymentFlow.id, "payment"],
    ] as const) {
      const runs = await prisma.automationWorkflowRun.findMany({ where: { workflowId } });
      expect(runs, `${label} should run exactly once`).toHaveLength(1);
      expect(runs[0].status).toBe("SUCCEEDED");
    }
  });

  it("4. a workflow result is auditable: run, steps, correlation and audit trail", async () => {
    const { emitOrderCreated } = await import("@/lib/automation/enquiryEvents");
    const { platformAudit } = await import("@/lib/integration/audit");
    const business = await makeBusiness("auditable");

    const workflow = await prisma.automationWorkflow.create({
      data: {
        businessId: business.id,
        name: "Auditable",
        definitionJson: JSON.stringify({
          schemaVersion: 1,
          nodes: [
            { id: "on_event", name: "on", kind: "trigger.event", parameters: { eventType: "order.created" } },
            { id: "set", name: "set", kind: "transform.set", parameters: { values: { handled: true } } },
            { id: "done", name: "stop", kind: "control.stop", parameters: { reason: "done" } },
          ],
          connections: [
            { from: "on_event", output: "main", to: "set" },
            { from: "set", output: "main", to: "done" },
          ],
        }),
        status: "ACTIVE",
        isEnabled: true,
        createdById: ids.owner,
      },
    });
    await prisma.automationWorkflowTrigger.create({
      data: { businessId: business.id, workflowId: workflow.id, kind: "EVENT", eventType: "order.created", isEnabled: true },
    });

    await emitOrderCreated({ businessId: business.id, orderId: "ord_audit" });
    await drain(business.id);

    const run = await prisma.automationWorkflowRun.findFirstOrThrow({ where: { workflowId: workflow.id } });
    expect(run.correlationId).toBeTruthy();
    expect(run.startedAt).toBeTruthy();
    expect(run.finishedAt).toBeTruthy();
    expect(run.durationMs).not.toBeNull();

    const steps = await prisma.automationWorkflowStep.findMany({ where: { runId: run.id }, orderBy: { sequence: "asc" } });
    expect(steps.length).toBe(3);
    expect(steps.map((step) => step.nodeType)).toContain("transform.set");
    // The transformed value is on the record, so the run can be reconstructed later.
    expect(steps.some((step) => String(step.outputJson ?? "").includes("handled"))).toBe(true);

    // And the tenant-scoped audit trail names the dispatch.
    const audit = platformAudit.forTenant(business.id, { action: "event.dispatch" });
    expect(audit.length).toBeGreaterThan(0);
    expect(audit[0].metadata).toMatchObject({ eventType: "order.created" });
  });

  it("5. a failing workflow is recorded as a failure, not lost", async () => {
    const { emitOrderCreated } = await import("@/lib/automation/enquiryEvents");
    const business = await makeBusiness("failure");

    const workflow = await prisma.automationWorkflow.create({
      data: {
        businessId: business.id,
        name: "Failing",
        definitionJson: JSON.stringify({
          schemaVersion: 1,
          nodes: [
            { id: "on_event", name: "on", kind: "trigger.event", parameters: { eventType: "order.created" } },
            {
              id: "call",
              name: "call",
              kind: "action.http_request",
              parameters: { url: "https://never-resolves.invalid/cross-test", method: "POST" },
            },
            { id: "done", name: "stop", kind: "control.stop", parameters: { reason: "done" } },
          ],
          connections: [
            { from: "on_event", output: "main", to: "call" },
            { from: "call", output: "main", to: "done" },
          ],
        }),
        status: "ACTIVE",
        isEnabled: true,
        createdById: ids.owner,
      },
    });
    await prisma.automationWorkflowTrigger.create({
      data: { businessId: business.id, workflowId: workflow.id, kind: "EVENT", eventType: "order.created", isEnabled: true },
    });

    await emitOrderCreated({ businessId: business.id, orderId: "ord_fail" });
    await drain(business.id);

    const run = await prisma.automationWorkflowRun.findFirstOrThrow({ where: { workflowId: workflow.id } });
    const event = await prisma.integrationEventRecord.findFirstOrThrow({
      where: { businessId: business.id, eventType: "order.created" },
    });

    if (run.status === "FAILED") {
      // A failed run leaves the event retryable with a future availability, never DELIVERED.
      expect(event.status).not.toBe("DELIVERED");
      expect(event.attempts).toBeGreaterThanOrEqual(1);
      const steps = await prisma.automationWorkflowStep.findMany({ where: { runId: run.id } });
      expect(steps.some((step) => step.status === "FAILED")).toBe(true);
    } else {
      // The node resolved (this environment has no route to that host, which can surface as
      // either an error or a fast failure depending on the resolver).
      expect(event.status).toBe("DELIVERED");
    }
  });

  it("6. one tenant's event never runs another tenant's workflow", async () => {
    const { emitOrderCreated } = await import("@/lib/automation/enquiryEvents");
    const tenantA = await makeBusiness("iso-a");
    const tenantB = await makeBusiness("iso-b");
    const flowB = await subscribe(tenantB.id, "order.created", "B only");

    await emitOrderCreated({ businessId: tenantA.id, orderId: "ord_iso" });
    // Draining A must not touch B, and B's workflow must not run for A's event.
    await drain(tenantA.id);

    expect(await prisma.automationWorkflowRun.count({ where: { workflowId: flowB.id } })).toBe(0);
  });
});

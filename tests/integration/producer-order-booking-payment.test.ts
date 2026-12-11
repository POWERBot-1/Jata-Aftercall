/**
 * Order, booking and payment producers — end-to-end through a real database.
 *
 * The interesting question for each of these is not "does the producer write a row" but "does
 * the event carry the right identity, and can a workflow actually be started by it?" So each
 * case asserts three things: one event per committed subject, the envelope names the right
 * subject kind and id, and an enabled workflow subscribed to that event type runs exactly once.
 *
 * Payment is deliberately different from the others: it must announce a *verified* settlement
 * and must not announce a replay that settled nothing.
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

/** A workflow that just records that it fired, subscribed to one event type. */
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

async function makeBusiness(label: string) {
  const business = await prisma.business.create({
    data: { name: `Producer ${label} ${stamp}`, slug: `producer-${label}-${stamp}`, category: "RETAIL", ownerId: ids.owner },
  });
  created.businessIds.push(business.id);
  return business;
}

async function eventsFor(businessId: string, eventType: string) {
  const rows = await prisma.integrationEventRecord.findMany({ where: { businessId, eventType } });
  return rows.map((row) => ({ ...row, envelope: JSON.parse(row.payloadJson) as Record<string, unknown> }));
}

const drain = async (tenantId: string) => {
  const { drainTenantEvents } = await import("@/lib/automation/dispatcher");
  return drainTenantEvents({ tenantId, limit: 25 });
};

beforeAll(async () => {
  if (!realPrismaConfigured) return;
  await prisma.$connect();
  const owner = await prisma.user.create({
    data: { email: `producer-${stamp}@example.test`, name: "Owner", passwordHash: "x" },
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

suite(`order, booking and payment producers (${engineLabel})`, () => {
  it("an order emits exactly one order.created naming the order, and starts one workflow", async () => {
    const { emitOrderCreated } = await import("@/lib/automation/enquiryEvents");
    const business = await makeBusiness("order");
    const workflow = await subscribe(business.id, "order.created", "Order handler");

    const outcome = await emitOrderCreated({ businessId: business.id, orderId: "ord_1" });
    expect(outcome.emitted).toBe(true);

    const events = await eventsFor(business.id, "order.created");
    expect(events).toHaveLength(1);
    expect(events[0].envelope).toMatchObject({
      type: "order.created",
      tenantId: business.id,
      data: { subjectKind: "Order", subjectId: "ord_1" },
    });

    await drain(business.id);

    const runs = await prisma.automationWorkflowRun.findMany({ where: { workflowId: workflow.id } });
    expect(runs).toHaveLength(1);
    expect(runs[0].status).toBe("SUCCEEDED");
  });

  it("re-emitting the same order is absorbed as a duplicate, not a second run", async () => {
    const { emitOrderCreated } = await import("@/lib/automation/enquiryEvents");
    const business = await makeBusiness("order-dup");
    const workflow = await subscribe(business.id, "order.created", "Order handler dup");

    await emitOrderCreated({ businessId: business.id, orderId: "ord_2" });
    const again = await emitOrderCreated({ businessId: business.id, orderId: "ord_2" });
    expect(again.emitted).toBe(true);
    expect(again.emitted === true && again.duplicate).toBe(true);

    expect(await eventsFor(business.id, "order.created")).toHaveLength(1);

    await drain(business.id);
    expect(await prisma.automationWorkflowRun.count({ where: { workflowId: workflow.id } })).toBe(1);
  });

  it("a booking emits booking.requested naming the booking and starts one workflow", async () => {
    const { emitBookingRequested } = await import("@/lib/automation/enquiryEvents");
    const business = await makeBusiness("booking");
    const workflow = await subscribe(business.id, "booking.requested", "Booking handler");

    await emitBookingRequested({ businessId: business.id, bookingId: "bkg_1" });

    const events = await eventsFor(business.id, "booking.requested");
    expect(events).toHaveLength(1);
    expect(events[0].envelope).toMatchObject({
      type: "booking.requested",
      data: { subjectKind: "Booking", subjectId: "bkg_1" },
    });

    await drain(business.id);
    expect(await prisma.automationWorkflowRun.count({ where: { workflowId: workflow.id } })).toBe(1);
  });

  it("a verified payment emits payment.verified and starts its workflow", async () => {
    const { emitPaymentVerified } = await import("@/lib/automation/enquiryEvents");
    const business = await makeBusiness("payment");
    const workflow = await subscribe(business.id, "payment.verified", "Payment handler");

    await emitPaymentVerified({ businessId: business.id, paymentId: "pay_1" });

    const events = await eventsFor(business.id, "payment.verified");
    expect(events).toHaveLength(1);
    expect(events[0].envelope).toMatchObject({
      type: "payment.verified",
      data: { subjectKind: "Payment", subjectId: "pay_1" },
    });

    await drain(business.id);
    expect(await prisma.automationWorkflowRun.count({ where: { workflowId: workflow.id } })).toBe(1);
  });

  it("no payment amount or provider reference is put on the wire", async () => {
    const { emitPaymentVerified } = await import("@/lib/automation/enquiryEvents");
    const business = await makeBusiness("payment-privacy");

    await emitPaymentVerified({ businessId: business.id, paymentId: "pay_private" });

    const [event] = await eventsFor(business.id, "payment.verified");
    const serialised = JSON.stringify(event.envelope);
    // A workflow must ask JATA for the authoritative figure; the event must not quote one, and
    // must not carry a provider identifier that a downstream system could replay.
    for (const forbidden of ["amount", "reference", "paystack", "kobo", "fee"]) {
      expect(serialised.toLowerCase()).not.toContain(forbidden);
    }
    expect(event.envelope).toMatchObject({ data: { subjectKind: "Payment", subjectId: "pay_private" } });
  });

  it("keeps each tenant's events separate when the same subject id is used twice", async () => {
    const { emitOrderCreated } = await import("@/lib/automation/enquiryEvents");
    const first = await makeBusiness("iso-a");
    const second = await makeBusiness("iso-b");

    const a = await emitOrderCreated({ businessId: first.id, orderId: "shared_subject" });
    const b = await emitOrderCreated({ businessId: second.id, orderId: "shared_subject" });

    // The event id is deterministic over the tenant, so the same subject in two tenants is two
    // events, not one duplicate.
    expect(a.emitted && a.duplicate).toBe(false);
    expect(b.emitted && b.duplicate).toBe(false);
    expect(await eventsFor(first.id, "order.created")).toHaveLength(1);
    expect(await eventsFor(second.id, "order.created")).toHaveLength(1);
  });

  it("emits nothing at all when emission is disabled", async () => {
    const { emitOrderCreated } = await import("@/lib/automation/enquiryEvents");
    const business = await makeBusiness("disabled");

    vi.stubEnv("AUTOMATION_EVENTS_DISABLED", "true");
    try {
      const outcome = await emitOrderCreated({ businessId: business.id, orderId: "ord_off" });
      expect(outcome).toEqual({ emitted: false, reason: "DISABLED" });
    } finally {
      vi.unstubAllEnvs();
    }

    expect(await eventsFor(business.id, "order.created")).toHaveLength(0);
  });

  it("refuses a missing tenant or subject without writing anything", async () => {
    const { emitOrderCreated, emitBookingRequested, emitPaymentVerified } = await import(
      "@/lib/automation/enquiryEvents"
    );

    expect((await emitOrderCreated({ businessId: "", orderId: "x" })).emitted).toBe(false);
    expect((await emitBookingRequested({ businessId: "b", bookingId: "" })).emitted).toBe(false);
    expect((await emitPaymentVerified({ businessId: "", paymentId: "" })).emitted).toBe(false);
  });
});

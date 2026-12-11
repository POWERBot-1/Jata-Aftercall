/**
 * The enquiry → automation event path, end to end, against real PostgreSQL.
 *
 * This is the integration the evidence report listed as the highest-value remaining gap: the
 * producers existed but no real business path called them. This suite proves the wiring works
 * through the actual `createEnquiry` service — not through a hand-built event — and that the
 * three properties which matter all hold on a real database:
 *
 *   1. a committed enquiry produces exactly one `enquiry.created` event;
 *   2. a replayed enquiry (same requestKey) does NOT produce a second event;
 *   3. a failure in the automation layer does NOT lose the enquiry.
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
const created = { userIds: [] as string[], businessIds: [] as string[] };

beforeAll(async () => {
  if (!realPrismaConfigured) return;
  await prisma.$connect();
  const owner = await prisma.user.create({
    data: { email: `enquiry-emit-${stamp}@example.test`, name: "Owner", passwordHash: "x" },
  });
  created.userIds.push(owner.id);
  const business = await prisma.business.create({
    data: { name: `Enquiry emit ${stamp}`, slug: `enquiry-emit-${stamp}`, category: "RETAIL", ownerId: owner.id },
  });
  created.businessIds.push(business.id);
});

afterAll(async () => {
  if (!realPrismaConfigured) return;
  await prisma.integrationEventRecord.deleteMany({ where: { businessId: { in: created.businessIds } } }).catch(() => undefined);
  await prisma.customerEnquiry.deleteMany({ where: { businessId: { in: created.businessIds } } }).catch(() => undefined);
  await prisma.businessHubActivity.deleteMany({ where: { businessId: { in: created.businessIds } } }).catch(() => undefined);
  await prisma.business.deleteMany({ where: { id: { in: created.businessIds } } }).catch(() => undefined);
  await prisma.user.deleteMany({ where: { id: { in: created.userIds } } }).catch(() => undefined);
  await prisma.$disconnect().catch(() => undefined);
});

function enquiryInput(requestKey: string) {
  return {
    requestKey,
    customerName: "Amina Wanjiru",
    contactMethod: "whatsapp" as const,
    contactValue: "+254712345678",
    subject: "Bulk order",
    message: "Do you deliver 50 plates of ugali to Westlands on Saturday?",
  };
}

suite(`enquiry emits an automation event (${engineLabel})`, () => {
  it("persists exactly one enquiry.created event for a committed enquiry", async () => {
    const { createEnquiry } = await import("@/lib/business-hub/enquiries");
    const businessId = created.businessIds[0];
    const requestKey = `req-${stamp}-a`;

    const result = await createEnquiry({ businessId, input: enquiryInput(requestKey) });
    expect(result.record.businessId).toBe(businessId);

    const events = await prisma.integrationEventRecord.findMany({
      where: { businessId, eventType: "enquiry.created" },
    });
    expect(events).toHaveLength(1);
    expect(events[0].status).toBe("PENDING");
    expect(events[0].direction).toBe("OUTBOUND");

    // The payload carries identifiers only — never the customer's name, phone or message.
    const enclosed = JSON.parse(events[0].payloadJson) as { data: Record<string, unknown> };
    expect(enclosed.data.subjectKind).toBe("CustomerEnquiry");
    expect(enclosed.data.subjectId).toBe(result.record.id);
    const serialised = events[0].payloadJson;
    expect(serialised).not.toContain("Amina");
    expect(serialised).not.toContain("254712345678");
    expect(serialised).not.toContain("ugali");
  });

  it("does not emit a second event when the same enquiry is replayed", async () => {
    const { createEnquiry } = await import("@/lib/business-hub/enquiries");
    const businessId = created.businessIds[0];
    const requestKey = `req-${stamp}-b`;

    const first = await createEnquiry({ businessId, input: enquiryInput(requestKey) });
    expect(first.idempotent).toBe(false);
    const second = await createEnquiry({ businessId, input: enquiryInput(requestKey) });
    expect(second.idempotent).toBe(true);

    const events = await prisma.integrationEventRecord.findMany({
      where: { businessId, eventType: "enquiry.created", payloadJson: { contains: first.record.id } },
    });
    expect(events).toHaveLength(1);
  });

  it("keeps the enquiry when automation event storage is unavailable", async () => {
    const { createEnquiry } = await import("@/lib/business-hub/enquiries");
    const { platformAudit } = await import("@/lib/integration/audit");
    const businessId = created.businessIds[0];
    const requestKey = `req-${stamp}-c`;

    // Simulate the automation table being unwritable by making the delegate throw once.
    const original = prisma.integrationEventRecord.create;
    prisma.integrationEventRecord.create = vi.fn(async () => {
      throw new Error("automation storage unavailable");
    });
    try {
      const result = await createEnquiry({ businessId, input: enquiryInput(requestKey) });
      // The enquiry still committed — this is the whole point of the fail-safe.
      expect(result.record.id).toBeTruthy();
      const stored = await prisma.customerEnquiry.findUnique({ where: { id: result.record.id } });
      expect(stored?.businessId).toBe(businessId);
      // And the failure is visible in the audit trail rather than swallowed silently. The
      // producer catches its own storage error and reports a refusal, so the emit helper
      // records `event.emit_refused` (event.emit_failed is for a producer that throws).
      const refused = platformAudit.forTenant(businessId, { action: "event.emit_refused" });
      const threw = platformAudit.forTenant(businessId, { action: "event.emit_failed" });
      expect(refused.length + threw.length).toBeGreaterThan(0);
    } finally {
      prisma.integrationEventRecord.create = original;
    }

    // No event was written for this enquiry, which is the correct outcome of a failed emit.
    const events = await prisma.integrationEventRecord.findMany({
      where: { businessId, payloadJson: { contains: requestKey } },
    });
    expect(events).toHaveLength(0);
  });

  it("does not emit anything at all when emission is disabled", async () => {
    const { createEnquiry } = await import("@/lib/business-hub/enquiries");
    const businessId = created.businessIds[0];
    const requestKey = `req-${stamp}-d`;
    const before = await prisma.integrationEventRecord.count({ where: { businessId } });

    process.env.AUTOMATION_EVENTS_DISABLED = "true";
    try {
      const result = await createEnquiry({ businessId, input: enquiryInput(requestKey) });
      expect(result.record.id).toBeTruthy();
    } finally {
      delete process.env.AUTOMATION_EVENTS_DISABLED;
    }

    const after = await prisma.integrationEventRecord.count({ where: { businessId } });
    expect(after).toBe(before);
  });
});

/**
 * The order route must announce a committed order — on every path that creates one.
 *
 * A bridge that works when called directly proves nothing about the product: the question is
 * whether creating an order through the route an actual customer uses produces an event. This
 * calls the real POST handler against a real database.
 *
 * The authoritative path (`items`/`idempotencyKey`/`preview`) is the one the AI Front Desk and
 * the structured storefront use. It returns early, so without its own call site it would have
 * silently bypassed the announcement entirely — the kind of gap that looks like "orders work"
 * until an owner asks why their automation never fires.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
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

vi.mock("@/lib/notification", async () => {
  const actual = await vi.importActual<Record<string, unknown>>("@/lib/notification");
  return { ...actual, createNotification: async () => ({ id: "notif_test", ok: true }) };
});

const suite = realPrismaConfigured ? describe : describe.skip;
const stamp = `${Date.now()}${Math.random().toString(36).slice(2, 8)}`;
const created = { userIds: [] as string[], businessIds: [] as string[] };
const ids: Record<string, string> = {};

function orderRequest(body: unknown) {
  return new Request("http://localhost/api/orders", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

async function eventsFor(businessId: string) {
  return prisma.integrationEventRecord.findMany({
    where: { businessId, eventType: "order.created" },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
  });
}

beforeAll(async () => {
  if (!realPrismaConfigured) return;
  await prisma.$connect();
  const owner = await prisma.user.create({
    data: { email: `order-route-${stamp}@example.test`, name: "Owner", passwordHash: "x" },
  });
  created.userIds.push(owner.id);
  ids.owner = owner.id;

  const business = await prisma.business.create({
    data: { name: `Order route ${stamp}`, slug: `order-route-${stamp}`, category: "RETAIL", ownerId: owner.id },
  });
  created.businessIds.push(business.id);
  ids.business = business.id;

  // The authoritative order path refuses a line that is not in the business catalogue, so the
  // test needs a real product rather than a hand-waved one.
  const product = await prisma.product.create({
    data: { businessId: business.id, name: "Photo print A4", basePriceKES: 250, currency: "KES" },
  });
  ids.product = product.id;
});

afterAll(async () => {
  if (!realPrismaConfigured) return;
  await prisma.integrationEventRecord.deleteMany({ where: { businessId: { in: created.businessIds } } }).catch(() => undefined);
  await prisma.orderItem.deleteMany({ where: { order: { businessId: { in: created.businessIds } } } }).catch(() => undefined);
  await prisma.order.deleteMany({ where: { businessId: { in: created.businessIds } } }).catch(() => undefined);
  await prisma.business.deleteMany({ where: { id: { in: created.businessIds } } }).catch(() => undefined);
  await prisma.user.deleteMany({ where: { id: { in: created.userIds } } }).catch(() => undefined);
  await prisma.$disconnect().catch(() => undefined);
});

suite(`order route emits order.created (${engineLabel})`, () => {
  it("a simple order POST announces the committed order", async () => {
    current.value = { userId: ids.owner };
    const route = await import("@/app/api/orders/route");

    const response = await route.POST(
      orderRequest({ businessId: ids.business, customerName: "Wanjiku", customerPhone: "0712345678", totalKES: 1500 }),
    );
    expect(response.status).toBe(201);
    const body = (await response.json()) as { order: { id: string } };

    const events = await eventsFor(ids.business);
    expect(events).toHaveLength(1);
    const envelope = JSON.parse(events[0].payloadJson) as { data: { subjectId: string } };
    expect(envelope.data.subjectId).toBe(body.order.id);
    // The customer's name and phone must not be on the wire.
    expect(events[0].payloadJson).not.toContain("Wanjiku");
    expect(events[0].payloadJson).not.toContain("0712345678");
  });

  it("the authoritative (items) path also announces its order", async () => {
    current.value = { userId: ids.owner };
    const route = await import("@/app/api/orders/route");
    const before = (await eventsFor(ids.business)).length;

    const response = await route.POST(
      orderRequest({
        businessId: ids.business,
        customerName: "Otieno",
        items: [{ productId: ids.product, name: "Photo print A4", quantity: 2, unitPriceKES: 1 }],
        idempotencyKey: `idem-${stamp}-1`,
      }),
    );
    expect(response.status).toBe(201);
    const body = (await response.json()) as { order: { id: string } };

    const events = await eventsFor(ids.business);
    expect(events.length).toBe(before + 1);
    const matching = events.find((event) => {
      const envelope = JSON.parse(event.payloadJson) as { data: { subjectId: string } };
      return envelope.data.subjectId === body.order.id;
    });
    expect(matching).toBeDefined();
  });

  it("a preview order announces nothing", async () => {
    current.value = { userId: ids.owner };
    const route = await import("@/app/api/orders/route");
    const before = (await eventsFor(ids.business)).length;

    const response = await route.POST(
      orderRequest({
        businessId: ids.business,
        customerName: "Preview Customer",
        items: [{ productId: ids.product, name: "Photo print A4", quantity: 1, unitPriceKES: 1 }],
        preview: true,
      }),
    );
    expect(response.status).toBe(201);

    // A preview id is `preview_<ref>`; announcing it would tell a workflow about an order that
    // was never placed.
    expect((await eventsFor(ids.business)).length).toBe(before);
  });

  it("an idempotent replay of the same key announces nothing new", async () => {
    current.value = { userId: ids.owner };
    const route = await import("@/app/api/orders/route");
    const before = (await eventsFor(ids.business)).length;

    const replay = await route.POST(
      orderRequest({
        businessId: ids.business,
        customerName: "Otieno",
        items: [{ productId: ids.product, name: "Photo print A4", quantity: 2, unitPriceKES: 1 }],
        idempotencyKey: `idem-${stamp}-1`,
      }),
    );
    expect(replay.status).toBe(201);

    expect((await eventsFor(ids.business)).length).toBe(before);
  });

  it("an unauthorized order creates neither an order nor an event", async () => {
    current.value = null;
    const route = await import("@/app/api/orders/route");
    const before = (await eventsFor(ids.business)).length;

    const response = await route.POST(
      orderRequest({ businessId: ids.business, customerName: "Nobody", totalKES: 1000 }),
    );
    expect(response.status).toBe(401);

    expect((await eventsFor(ids.business)).length).toBe(before);
  });
});

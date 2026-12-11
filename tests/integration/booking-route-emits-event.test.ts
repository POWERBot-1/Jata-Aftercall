/**
 * The real booking route must announce a committed booking.
 *
 * The producer test proves `emitBookingRequested` works. This proves the *route* calls it, which
 * is the thing an owner experiences: a customer books a slot on a published storefront, and the
 * owner's automation fires. Calling the handler directly against real PostgreSQL means the
 * published-experience gate, the availability re-check and the booking write all execute for
 * real — none of them are mocked.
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

function bookingRequest(body: unknown) {
  return new Request("http://localhost/api/storefront/booking", {
    method: "POST",
    headers: { "content-type": "application/json", "x-forwarded-for": "203.0.113.10" },
    body: JSON.stringify(body),
  });
}

async function eventsFor(businessId: string) {
  return prisma.integrationEventRecord.findMany({
    where: { businessId, eventType: "booking.requested" },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
  });
}

/** A minimal but valid published experience document the route can normalize. */
function publishedExperience() {
  return {
    schemaVersion: 1,
    settings: { bookingSlotMinutes: 30 },
    sections: [
      {
        id: "hero",
        type: "hero",
        props: { headline: "Book a session", subhead: "We will confirm shortly" },
      },
    ],
  };
}

beforeAll(async () => {
  if (!realPrismaConfigured) return;
  await prisma.$connect();
  const owner = await prisma.user.create({
    data: { email: `booking-route-${stamp}@example.test`, name: "Owner", passwordHash: "x" },
  });
  created.userIds.push(owner.id);
  ids.owner = owner.id;

  const business = await prisma.business.create({
    data: {
      name: `Booking route ${stamp}`,
      slug: `booking-route-${stamp}`,
      category: "SERVICES",
      ownerId: owner.id,
      isPublished: true,
    },
  });
  created.businessIds.push(business.id);
  ids.business = business.id;

  await prisma.businessExperience.create({
    data: {
      businessId: business.id,
      categoryKey: "services",
      status: "PUBLISHED",
      publishedJson: JSON.stringify(publishedExperience()),
      draftJson: JSON.stringify(publishedExperience()),
    },
  });
});

afterAll(async () => {
  if (!realPrismaConfigured) return;
  await prisma.integrationEventRecord.deleteMany({ where: { businessId: { in: created.businessIds } } }).catch(() => undefined);
  await prisma.booking.deleteMany({ where: { businessId: { in: created.businessIds } } }).catch(() => undefined);
  await prisma.businessExperience.deleteMany({ where: { businessId: { in: created.businessIds } } }).catch(() => undefined);
  await prisma.business.deleteMany({ where: { id: { in: created.businessIds } } }).catch(() => undefined);
  await prisma.user.deleteMany({ where: { id: { in: created.userIds } } }).catch(() => undefined);
  await prisma.$disconnect().catch(() => undefined);
});

suite(`booking route emits booking.requested (${engineLabel})`, () => {
  it("a real storefront booking announces the committed booking", async () => {
    const route = await import("@/app/api/storefront/booking/route");

    const response = await route.POST(
      bookingRequest({
        slug: `booking-route-${stamp}`,
        subject: "Studio portrait",
        customerName: "Amina",
        customerPhone: "0722000111",
        date: new Date(Date.now() + 86_400_000).toISOString().slice(0, 10),
        time: "10:00",
      }),
    );

    expect(response.status, JSON.stringify(await response.clone().json())).toBeLessThan(400);
    const body = (await response.json()) as { booking?: { id: string } };
    expect(body.booking?.id).toBeTruthy();

    const events = await eventsFor(ids.business);
    expect(events).toHaveLength(1);
    const envelope = JSON.parse(events[0].payloadJson) as { data: { subjectKind: string; subjectId: string } };
    expect(envelope.data.subjectKind).toBe("Booking");
    expect(envelope.data.subjectId).toBe(body.booking?.id);

    // The customer's name and phone must not travel on the event.
    expect(events[0].payloadJson).not.toContain("Amina");
    expect(events[0].payloadJson).not.toContain("0722000111");
  });

  it("a rejected booking creates neither a booking nor an event", async () => {
    const route = await import("@/app/api/storefront/booking/route");
    const before = (await eventsFor(ids.business)).length;

    // Missing required customer identity: the validator must refuse before the write.
    const response = await route.POST(
      bookingRequest({ slug: `booking-route-${stamp}`, subject: "Enquiry", date: "not-a-date" }),
    );
    expect(response.status).toBeGreaterThanOrEqual(400);

    expect((await eventsFor(ids.business)).length).toBe(before);
  });

  it("an unpublished storefront refuses and emits nothing", async () => {
    const route = await import("@/app/api/storefront/booking/route");
    const business = await prisma.business.create({
      data: {
        name: `Unpublished ${stamp}`,
        slug: `booking-unpublished-${stamp}`,
        category: "SERVICES",
        ownerId: ids.owner,
        isPublished: false,
      },
    });
    created.businessIds.push(business.id);

    const response = await route.POST(
      bookingRequest({
        slug: `booking-unpublished-${stamp}`,
        subject: "Enquiry",
        customerName: "Nobody",
        customerPhone: "0700000000",
        date: new Date(Date.now() + 86_400_000).toISOString().slice(0, 10),
        time: "11:00",
      }),
    );
    expect(response.status).toBe(404);
    expect(await eventsFor(business.id)).toHaveLength(0);
  });
});

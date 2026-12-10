/**
 * MJENGO payroll persistence and tenant boundaries against real PostgreSQL.
 * Skipped unless PRISMA_TEST_DATABASE_URL points to an isolated, migrated test database.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const holder = vi.hoisted(() => ({ client: null as any }));
vi.mock("@/lib/db", () => ({
  get default() { return holder.client; },
  get prisma() { return holder.client; },
}));

import { makeRealPrisma, realPrismaConfigured } from "../helpers/prisma-client";

const enabled = realPrismaConfigured;
const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
let client: any;
let businessId = "";
let otherBusinessId = "";
let actorId = "";
let staffId = "";
let otherStaffId = "";

describe.skipIf(!enabled)("MJENGO payroll PostgreSQL boundaries", () => {
  beforeAll(async () => {
    client = makeRealPrisma();
    holder.client = client;
    const owner = await client.user.create({
      data: { email: `mjengo-payroll-owner-${stamp}@example.test`, name: "MJENGO Payroll Owner", passwordHash: "not-a-real-login" },
    });
    const otherOwner = await client.user.create({
      data: { email: `mjengo-payroll-other-${stamp}@example.test`, name: "Other Business Owner", passwordHash: "not-a-real-login" },
    });
    actorId = owner.id;
    const business = await client.business.create({
      data: { ownerId: owner.id, slug: `mjengo-payroll-${stamp}`, name: "MJENGO Payroll Test", category: "retail" },
    });
    const other = await client.business.create({
      data: { ownerId: otherOwner.id, slug: `mjengo-payroll-other-${stamp}`, name: "Other Payroll Test", category: "retail" },
    });
    businessId = business.id;
    otherBusinessId = other.id;
    const staff = await client.posStaff.create({ data: { businessId, name: "MJENGO Test Staff", roleKey: "CASHIER", isActive: true } });
    const otherStaff = await client.posStaff.create({ data: { businessId: otherBusinessId, name: "Other Tenant Staff", roleKey: "CASHIER", isActive: true } });
    staffId = staff.id;
    otherStaffId = otherStaff.id;
  }, 60_000);

  afterAll(async () => {
    if (client) await client.$disconnect().catch(() => {});
  }, 60_000);

  it("keeps MJENGO OS subscription and entitlement independent from ERP PRO", async () => {
    const now = new Date();
    const expiresAt = new Date(now.getTime() + 30 * 86_400_000);
    await client.erpSubscription.create({
      data: {
        businessId, userId: actorId, planId: `erp-plan-${stamp}`, planKey: "ERP_PRO",
        status: "ACTIVE", startAt: now, expiresAt,
      },
    });
    await client.mjengoSubscription.create({
      data: {
        businessId, userId: actorId, planId: `mjengo-plan-${stamp}`, planKey: "MJENGO_OS",
        status: "ACTIVE", startAt: now, expiresAt,
      },
    });
    await client.erpEntitlement.create({ data: { businessId, packageKey: "ERP_PRO", status: "ACTIVE" } });
    await client.mjengoEntitlement.create({ data: { businessId, packageKey: "MJENGO_OS", status: "ACTIVE" } });

    await client.mjengoSubscription.update({ where: { businessId }, data: { status: "SUSPENDED" } });
    await client.mjengoEntitlement.update({ where: { businessId }, data: { status: "SUSPENDED" } });

    expect((await client.erpSubscription.findUnique({ where: { businessId } })).status).toBe("ACTIVE");
    expect((await client.erpEntitlement.findUnique({ where: { businessId } })).status).toBe("ACTIVE");
    expect((await client.mjengoSubscription.findUnique({ where: { businessId } })).status).toBe("SUSPENDED");
    expect((await client.mjengoEntitlement.findUnique({ where: { businessId } })).status).toBe("SUSPENDED");
  });

  it("persists payroll runs, line snapshots and events only under the owning tenant", async () => {
    const run = await client.mjengoPayrollRun.create({
      data: {
        businessId,
        periodStart: new Date("2026-11-01T00:00:00.000Z"),
        periodEnd: new Date("2026-11-30T23:59:59.999Z"),
        status: "DRAFT",
        grossKES: 125_000,
        deductionsKES: 15_000,
        netKES: 110_000,
        idempotencyKey: `payroll-${stamp}`,
        createdById: actorId,
        lines: {
          create: [{
            // businessId is inherited from the composite parent relation (runId, businessId).
            staffId,
            staffNameSnapshot: "Staff Snapshot",
            grossKES: 125_000,
            deductionsKES: 15_000,
            netKES: 110_000,
          }],
        },
      },
      include: { lines: true },
    });
    await client.mjengoPayrollEvent.create({
      data: {
        businessId, runId: run.id, eventType: "PAYROLL_DRAFT_CREATED",
        fromStatus: "NONE", toStatus: "DRAFT", actorId,
        reason: "PostgreSQL tenant isolation test.",
      },
    });
    expect(run.lines).toHaveLength(1);
    expect(run.lines[0].staffNameSnapshot).toBe("Staff Snapshot");
    expect(await client.mjengoPayrollRun.count({ where: { businessId } })).toBe(1);
    expect(await client.mjengoPayrollRun.count({ where: { businessId: otherBusinessId } })).toBe(0);
    expect(await client.mjengoPayrollLine.count({ where: { businessId: otherBusinessId } })).toBe(0);
    // A caller cannot attach another tenant's run to a line, even when bypassing the HTTP layer.
    await expect(client.mjengoPayrollLine.create({
      data: {
        businessId: otherBusinessId, runId: run.id, staffId: `cross-tenant-${stamp}`,
        staffNameSnapshot: "Cross-tenant attempt", grossKES: 100, deductionsKES: 0, netKES: 100,
      },
    })).rejects.toBeDefined();
    // A valid run cannot be given a staff member owned by another business.
    await expect(client.mjengoPayrollLine.create({
      data: {
        businessId, runId: run.id, staffId: otherStaffId,
        staffNameSnapshot: "Foreign staff attempt", grossKES: 100, deductionsKES: 0, netKES: 100,
      },
    })).rejects.toBeDefined();
    // Audit events are fenced by the same composite tenant key.
    await expect(client.mjengoPayrollEvent.create({
      data: {
        businessId: otherBusinessId, runId: run.id, eventType: "CROSS_TENANT",
        fromStatus: "NONE", toStatus: "DRAFT", actorId,
      },
    })).rejects.toBeDefined();
  });

  it("enforces payroll arithmetic and period checks in PostgreSQL", async () => {
    await expect(client.mjengoPayrollRun.create({
      data: {
        businessId,
        periodStart: new Date("2026-12-01T00:00:00.000Z"),
        periodEnd: new Date("2026-12-31T23:59:59.999Z"),
        status: "DRAFT",
        grossKES: 100,
        deductionsKES: 101,
        netKES: -1,
        idempotencyKey: `invalid-${stamp}`,
        createdById: actorId,
      },
    })).rejects.toBeDefined();
    await expect(client.mjengoPayrollRun.create({
      data: {
        businessId,
        periodStart: new Date("2026-12-31T23:59:59.999Z"),
        periodEnd: new Date("2026-12-01T00:00:00.000Z"),
        status: "DRAFT",
        grossKES: 100,
        deductionsKES: 0,
        netKES: 100,
        idempotencyKey: `period-invalid-${stamp}`,
        createdById: actorId,
      },
    })).rejects.toBeDefined();
  });

  it("keeps payroll events append-only and prevents deleting a run with audit evidence", async () => {
    const run = await client.mjengoPayrollRun.findFirst({ where: { businessId } });
    const event = await client.mjengoPayrollEvent.findFirst({ where: { businessId, runId: run.id } });
    await expect(client.mjengoPayrollEvent.update({
      where: { id: event.id }, data: { reason: "tampered" },
    })).rejects.toBeDefined();
    await expect(client.mjengoPayrollRun.delete({ where: { id: run.id } })).rejects.toBeDefined();
  });
});

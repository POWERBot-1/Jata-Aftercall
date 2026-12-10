/**
 * MJENGO owner-only payroll/refund journey against real disposable PostgreSQL.
 * No provider API is called: refund authorization is exercised only on the denial path.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const DATABASE_URL = (process.env.DATABASE_URL || process.env.PRISMA_TEST_DATABASE_URL || "").trim();
const enabled = DATABASE_URL.length > 0;
const h = vi.hoisted(() => ({
  session: { current: null as null | { userId: string; role: string; name: string } },
}));

vi.mock("next/headers", () => ({
  cookies: async () => ({ get: () => undefined, set: () => {}, delete: () => {} }),
}));
vi.mock("@/lib/auth", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return { ...actual, getSession: async () => h.session.current };
});

import prisma from "@/lib/db";
import { seedBusiness } from "../helpers/prisma-fixtures";
import { GET as payrollGet, POST as payrollPost } from "@/app/api/mjengo/payroll/route";
import { POST as payrollTransitionPost } from "@/app/api/mjengo/[businessId]/payroll/[runId]/transition/route";
import { POST as refundPost } from "@/app/api/mjengo/[businessId]/payments/[transactionId]/refund/route";

const ctx: Record<string, any> = { owner: null, member: null, businessId: "", staffId: "", runId: "" };

function request(url: string, init: { method?: string; body?: unknown } = {}) {
  const headers: Record<string, string> = {
    host: "jataaftercall.co.ke",
    origin: "https://jataaftercall.co.ke",
    "sec-fetch-site": "same-origin",
    "x-forwarded-proto": "https",
    "x-forwarded-for": `10.88.0.${Math.floor(Math.random() * 200) + 1}`,
  };
  if (init.body !== undefined) headers["content-type"] = "application/json";
  return new Request(url, {
    method: init.method ?? "GET",
    headers,
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
}

async function call(handler: (req: Request, context?: any) => Promise<Response>, url: string, init: { method?: string; body?: unknown } = {}, params: Record<string, string> = {}) {
  const response = await handler(request(url, init), { params: Promise.resolve(params) });
  const body = await response.json().catch(() => null);
  return { status: response.status, body };
}

const payrollUrl = () => `https://jataaftercall.co.ke/api/mjengo/payroll?businessId=${ctx.businessId}`;
const runUrl = () => `https://jataaftercall.co.ke/api/mjengo/${ctx.businessId}/payroll/${ctx.runId}/transition`;
const payrollDraft = () => ({
  businessId: ctx.businessId,
  periodStart: "2026-12-01T00:00:00.000Z",
  periodEnd: "2026-12-31T00:00:00.000Z",
  idempotencyKey: `mjengo-e2e-${ctx.businessId}`,
  lines: [{ staffId: ctx.staffId, grossKES: 100000, deductionsKES: 10000, deductionNote: "Owner-entered test deduction" }],
});

describe.skipIf(!enabled)("MJENGO owner-only payroll and refund boundary", () => {
  beforeAll(async () => {
    const seeded = await seedBusiness(prisma);
    ctx.owner = seeded.owner;
    ctx.businessId = seeded.business.id;

    ctx.member = await prisma.user.create({
      data: {
        email: `mjengo-member-${Date.now()}@test.invalid`,
        name: "MJENGO Viewer",
        passwordHash: "test-only",
        role: "CUSTOMER",
      },
    });
    await prisma.businessMember.create({
      data: { userId: ctx.member.id, businessId: ctx.businessId, role: "VIEWER" },
    });

    const now = new Date();
    const expiresAt = new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000);
    const graceUntil = new Date(now.getTime() + 33 * 24 * 60 * 60 * 1000);
    await prisma.mjengoSubscription.create({
      data: {
        businessId: ctx.businessId,
        userId: ctx.owner.id,
        planId: "mjengo-e2e-plan",
        planKey: "MJENGO_OS",
        status: "ACTIVE",
        startAt: now,
        expiresAt,
        graceUntil,
      },
    });
    await prisma.mjengoEntitlement.create({
      data: { businessId: ctx.businessId, packageKey: "MJENGO_OS", status: "ACTIVE", activatedAt: now, expiresAt },
    });
    const staff = await prisma.posStaff.create({
      data: { businessId: ctx.businessId, name: "Payroll E2E Staff", roleKey: "STAFF", isActive: true },
    });
    ctx.staffId = staff.id;
  }, 120_000);

  afterAll(async () => {
    await prisma.$disconnect().catch(() => undefined);
  }, 120_000);

  it("allows the verified owner to read payroll history", async () => {
    h.session.current = { userId: ctx.owner.id, role: "OWNER", name: ctx.owner.name };
    const result = await call(payrollGet, payrollUrl());
    expect(result.status, JSON.stringify(result.body)).toBe(200);
    expect(result.body).toMatchObject({ businessId: ctx.businessId, runs: [] });
  });

  it("denies an ordinary business member from reading payroll history", async () => {
    h.session.current = { userId: ctx.member.id, role: "CUSTOMER", name: ctx.member.name };
    const result = await call(payrollGet, payrollUrl());
    expect(result.status).toBe(403);
  });

  it("denies a business member from creating a payroll draft", async () => {
    h.session.current = { userId: ctx.member.id, role: "CUSTOMER", name: ctx.member.name };
    const result = await call(payrollPost, "https://jataaftercall.co.ke/api/mjengo/payroll", { method: "POST", body: payrollDraft() });
    expect(result.status).toBe(403);
  });

  it("lets the owner create one draft and makes retries idempotent", async () => {
    h.session.current = { userId: ctx.owner.id, role: "OWNER", name: ctx.owner.name };
    const first = await call(payrollPost, "https://jataaftercall.co.ke/api/mjengo/payroll", { method: "POST", body: payrollDraft() });
    expect(first.status, JSON.stringify(first.body)).toBe(201);
    ctx.runId = first.body.run.id;
    expect(first.body.run.status).toBe("DRAFT");
    expect(first.body.run.lines).toHaveLength(1);
    expect(first.body.run.lines[0]).toMatchObject({ businessId: ctx.businessId, staffId: ctx.staffId, grossKES: 100000, deductionsKES: 10000, netKES: 90000 });

    const replay = await call(payrollPost, "https://jataaftercall.co.ke/api/mjengo/payroll", { method: "POST", body: payrollDraft() });
    expect(replay.status).toBe(200);
    expect(replay.body.run.id).toBe(ctx.runId);
    expect(replay.body.replayed).toBe(true);
  }, 120_000);

  it("denies a member from approving or attesting payment", async () => {
    h.session.current = { userId: ctx.member.id, role: "CUSTOMER", name: ctx.member.name };
    const result = await call(payrollTransitionPost, runUrl(), {
      method: "POST",
      body: { action: "approve", reason: "Unauthorized approval attempt", confirm: true },
    }, { businessId: ctx.businessId, runId: ctx.runId });
    expect(result.status).toBe(403);
  });

  it("allows owner approval and records payment attestation without claiming provider confirmation", async () => {
    h.session.current = { userId: ctx.owner.id, role: "OWNER", name: ctx.owner.name };
    const approved = await call(payrollTransitionPost, runUrl(), {
      method: "POST",
      body: { action: "approve", reason: "Owner approved the draft", confirm: true },
    }, { businessId: ctx.businessId, runId: ctx.runId });
    expect(approved.status, JSON.stringify(approved.body)).toBe(200);
    expect(approved.body.run.status).toBe("APPROVED");

    const attested = await call(payrollTransitionPost, runUrl(), {
      method: "POST",
      body: { action: "attest_payment", reason: "Owner attests external payment", payoutReference: "BANK-REF-MJENGO-2026", confirm: true },
    }, { businessId: ctx.businessId, runId: ctx.runId });
    expect(attested.status, JSON.stringify(attested.body)).toBe(200);
    expect(attested.body.run.status).toBe("PAYMENT_ATTESTED");
    expect(attested.body.notice).toMatch(/not bank or provider confirmation/i);

    const events = await prisma.mjengoPayrollEvent.findMany({ where: { businessId: ctx.businessId, runId: ctx.runId }, orderBy: { createdAt: "asc" } });
    expect(events.map((event: any) => event.eventType)).toEqual(["PAYROLL_DRAFT_CREATED", "PAYROLL_APPROVED", "PAYMENT_OWNER_ATTESTED"]);
  }, 120_000);

  it("denies a business member from initiating a refund before any provider call", async () => {
    h.session.current = { userId: ctx.member.id, role: "CUSTOMER", name: ctx.member.name };
    const result = await call(
      refundPost,
      `https://jataaftercall.co.ke/api/mjengo/${ctx.businessId}/payments/not-a-real-payment/refund`,
      { method: "POST", body: { reason: "Unauthorized refund attempt", confirm: true } },
      { businessId: ctx.businessId, transactionId: "not-a-real-payment" },
    );
    expect(result.status).toBe(403);
  });
});

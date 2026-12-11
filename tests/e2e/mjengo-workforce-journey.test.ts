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
import { GET as projectsGet, POST as projectsPost } from "@/app/api/mjengo/[businessId]/projects/route";
import { PATCH as projectPatch } from "@/app/api/mjengo/[businessId]/projects/[projectId]/route";
import { POST as projectTaskPost } from "@/app/api/mjengo/[businessId]/projects/[projectId]/tasks/route";
import { PATCH as projectTaskPatch } from "@/app/api/mjengo/[businessId]/projects/[projectId]/tasks/[taskId]/route";
import { POST as projectCostPost } from "@/app/api/mjengo/[businessId]/projects/[projectId]/costs/route";
import MjengoLayout from "@/app/dashboard/mjengo/[businessId]/layout";
import MjengoOverview from "@/app/dashboard/mjengo/[businessId]/page";
import MjengoProjects from "@/app/dashboard/mjengo/[businessId]/projects/page";

const ctx: Record<string, any> = { owner: null, member: null, businessId: "", staffId: "", runId: "" };

function request(url: string, init: { method?: string; body?: unknown } = {}) {
  const headers: Record<string, string> = {
    host: "jataaftercall.co.ke",
    origin: "https://jataaftercall.co.ke",
    "sec-fetch-site": "same-origin",
    "x-forwarded-proto": "https",
    "x-forwarded-for": "10.88.0.10",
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

function flattenTree(node: any): any[] {
  if (node === null || node === undefined || typeof node === "boolean") return [];
  if (Array.isArray(node)) return node.flatMap(flattenTree);
  if (typeof node !== "object") return [node];
  return [node, ...flattenTree(node.props?.children)];
}

function renderedText(node: any): string {
  return flattenTree(node).filter((value) => typeof value === "string" || typeof value === "number").join(" ");
}

function renderedHrefs(node: any): string[] {
  return flattenTree(node)
    .filter((value) => value && typeof value === "object" && typeof value.props?.href === "string")
    .map((value) => value.props.href);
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

describe.skipIf(!enabled)("MJENGO operating workspace, projects, payroll and refund boundaries", () => {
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

  it("renders the entitled MJENGO workspace shell and real operational overview", async () => {
    h.session.current = { userId: ctx.owner.id, role: "OWNER", name: ctx.owner.name };
    const shell = await MjengoLayout({
      children: "MJENGO_OVERVIEW_CHILD",
      params: Promise.resolve({ businessId: ctx.businessId }),
    });
    const shellText = renderedText(shell);
    const hrefs = renderedHrefs(shell);

    expect(shellText).toContain("MJENGO OS");
    expect(shellText).toContain("ACTIVE");
    expect(shellText).toContain("MJENGO_OVERVIEW_CHILD");
    for (const module of ["sales", "projects", "inventory", "procurement", "customers", "accounting", "workforce", "reports", "settings"]) {
      expect(hrefs).toContain(`/dashboard/mjengo/${ctx.businessId}/${module}`);
    }

    const projectsPage = await MjengoProjects({ params: Promise.resolve({ businessId: ctx.businessId }) });
    const projectsWorkspace = flattenTree(projectsPage).find((node) =>
      node && typeof node === "object" && node.props?.businessId === ctx.businessId && Array.isArray(node.props?.projects),
    );
    expect(projectsWorkspace?.props?.canManage).toBe(true);
    expect(projectsWorkspace?.props?.canViewFinancials).toBe(true);

    const overview = await MjengoOverview({ params: Promise.resolve({ businessId: ctx.businessId }) });
    const overviewText = renderedText(overview);
    expect(overviewText).toContain("Today, at a glance");
    expect(overviewText).toContain("Sales, last 30 days");
    expect(overviewText).toContain("Stock items");
    expect(overviewText).toContain("Customer credit");
    expect(overviewText).toContain("Active projects");
    expect(overviewText).toContain("Reports");
  }, 120_000);

  it("renders the operational shell for a member while sensitive payroll remains owner-only", async () => {
    h.session.current = { userId: ctx.member.id, role: "CUSTOMER", name: ctx.member.name };
    const shell = await MjengoLayout({
      children: "MJENGO_MEMBER_OVERVIEW",
      params: Promise.resolve({ businessId: ctx.businessId }),
    });
    const text = renderedText(shell);
    expect(text).toContain("MJENGO OS");
    expect(text).toContain("MJENGO_MEMBER_OVERVIEW");
    expect(renderedHrefs(shell).some((href) => href.includes("/dashboard/mjengo/"))).toBe(true);
    const projectsPage = await MjengoProjects({ params: Promise.resolve({ businessId: ctx.businessId }) });
    const projectsWorkspace = flattenTree(projectsPage).find((node) =>
      node && typeof node === "object" && node.props?.businessId === ctx.businessId && Array.isArray(node.props?.projects),
    );
    expect(projectsWorkspace?.props?.canManage).toBe(false);
    expect(projectsWorkspace?.props?.canViewFinancials).toBe(false);
    // The payroll/refund API tests below independently prove that workspace membership
    // never grants owner-only financial authority.
  });

  it("creates a tenant-scoped project, plans tasks, records costs and enforces append-only history", async () => {
    h.session.current = { userId: ctx.owner.id, role: "OWNER", name: ctx.owner.name };
    const suffix = Date.now().toString(36);
    const created = await call(
      projectsPost,
      `https://jataaftercall.co.ke/api/mjengo/${ctx.businessId}/projects`,
      {
        method: "POST",
        body: {
          name: "Riverside Build " + suffix,
          code: "RB-" + suffix,
          clientName: "E2E Client",
          siteAddress: "Nairobi",
          description: "Project lifecycle acceptance",
          budgetKES: 500000,
          plannedStartAt: "2026-12-12",
          plannedEndAt: "2027-03-31",
        },
      },
      { businessId: ctx.businessId },
    );
    expect(created.status).toBe(201);
    const projectId = created.body.project.id as string;

    const task = await call(
      projectTaskPost,
      `https://jataaftercall.co.ke/api/mjengo/${ctx.businessId}/projects/${projectId}/tasks`,
      { method: "POST", body: { title: "Foundation excavation", priority: "HIGH", assignedToName: "Site team", dueAt: "2026-12-20", estimatedCostKES: 120000 } },
      { businessId: ctx.businessId, projectId },
    );
    expect(task.status).toBe(201);
    const taskId = task.body.task.id as string;

    const progressed = await call(
      projectTaskPatch,
      `https://jataaftercall.co.ke/api/mjengo/${ctx.businessId}/projects/${projectId}/tasks/${taskId}`,
      { method: "PATCH", body: { status: "IN_PROGRESS", expectedUpdatedAt: new Date(task.body.task.updatedAt).toISOString() } },
      { businessId: ctx.businessId, projectId, taskId },
    );
    expect(progressed.status).toBe(200);
    expect(progressed.body.task.status).toBe("IN_PROGRESS");

    const costPayload = {
      category: "MATERIALS",
      description: "Cement and aggregate",
      amountKES: 85000,
      occurredAt: "2026-12-13",
      reference: "SUP-INV-001",
      idempotencyKey: "mjengo-cost-" + suffix,
    };
    const cost = await call(
      projectCostPost,
      `https://jataaftercall.co.ke/api/mjengo/${ctx.businessId}/projects/${projectId}/costs`,
      { method: "POST", body: costPayload },
      { businessId: ctx.businessId, projectId },
    );
    expect(cost.status).toBe(201);
    const costReplay = await call(
      projectCostPost,
      `https://jataaftercall.co.ke/api/mjengo/${ctx.businessId}/projects/${projectId}/costs`,
      { method: "POST", body: costPayload },
      { businessId: ctx.businessId, projectId },
    );
    expect(costReplay.status).toBe(200);
    expect(costReplay.body.replayed).toBe(true);
    expect(costReplay.body.cost.id).toBe(cost.body.cost.id);

    const activated = await call(
      projectPatch,
      `https://jataaftercall.co.ke/api/mjengo/${ctx.businessId}/projects/${projectId}`,
      { method: "PATCH", body: { status: "ACTIVE", expectedUpdatedAt: new Date(created.body.project.updatedAt).toISOString() } },
      { businessId: ctx.businessId, projectId },
    );
    expect(activated.status).toBe(200);
    expect(activated.body.project.status).toBe("ACTIVE");

    const prematureCompletion = await call(
      projectPatch,
      `https://jataaftercall.co.ke/api/mjengo/${ctx.businessId}/projects/${projectId}`,
      { method: "PATCH", body: { status: "COMPLETED", expectedUpdatedAt: new Date(activated.body.project.updatedAt).toISOString() } },
      { businessId: ctx.businessId, projectId },
    );
    expect(prematureCompletion.status).toBe(409);
    expect(prematureCompletion.body.error).toContain("remaining task");

    const taskCompleted = await call(
      projectTaskPatch,
      `https://jataaftercall.co.ke/api/mjengo/${ctx.businessId}/projects/${projectId}/tasks/${taskId}`,
      { method: "PATCH", body: { status: "DONE", expectedUpdatedAt: new Date(progressed.body.task.updatedAt).toISOString() } },
      { businessId: ctx.businessId, projectId, taskId },
    );
    expect(taskCompleted.status).toBe(200);

    const completed = await call(
      projectPatch,
      `https://jataaftercall.co.ke/api/mjengo/${ctx.businessId}/projects/${projectId}`,
      { method: "PATCH", body: { status: "COMPLETED", expectedUpdatedAt: new Date(activated.body.project.updatedAt).toISOString() } },
      { businessId: ctx.businessId, projectId },
    );
    expect(completed.status).toBe(200);
    expect(completed.body.project.status).toBe("COMPLETED");

    const taskAfterClose = await call(
      projectTaskPatch,
      `https://jataaftercall.co.ke/api/mjengo/${ctx.businessId}/projects/${projectId}/tasks/${taskId}`,
      { method: "PATCH", body: { status: "DONE", expectedUpdatedAt: new Date(taskCompleted.body.task.updatedAt).toISOString() } },
      { businessId: ctx.businessId, projectId, taskId },
    );
    expect(taskAfterClose.status).toBe(409);

    const listed = await call(
      projectsGet,
      `https://jataaftercall.co.ke/api/mjengo/${ctx.businessId}/projects`,
      {},
      { businessId: ctx.businessId },
    );
    expect(listed.status).toBe(200);
    const project = listed.body.projects.find((row: any) => row.id === projectId);
    expect(project).toMatchObject({ name: "Riverside Build " + suffix, status: "COMPLETED", budgetKES: 500000, actualCostKES: 85000, taskCount: 1, completedTasks: 1 });
    expect(project.tasks[0]).toMatchObject({ title: "Foundation excavation", status: "IN_PROGRESS" });
    expect(project.costs[0]).toMatchObject({ category: "MATERIALS", amountKES: 85000 });

    h.session.current = { userId: ctx.member.id, role: "CUSTOMER", name: ctx.member.name };
    const memberView = await call(
      projectsGet,
      `https://jataaftercall.co.ke/api/mjengo/${ctx.businessId}/projects`,
      {},
      { businessId: ctx.businessId },
    );
    expect(memberView.status).toBe(200);
    expect(memberView.body.canViewFinancials).toBe(false);
    const memberProject = memberView.body.projects.find((row: any) => row.id === projectId);
    expect(memberProject).toMatchObject({ budgetKES: null, actualCostKES: null, remainingBudgetKES: null, costs: [] });
    expect(memberProject.tasks[0].estimatedCostKES).toBeNull();
    const memberCreate = await call(
      projectsPost,
      `https://jataaftercall.co.ke/api/mjengo/${ctx.businessId}/projects`,
      { method: "POST", body: { name: "Unauthorized project", budgetKES: 1 } },
      { businessId: ctx.businessId },
    );
    expect(memberCreate.status).toBe(403);
    h.session.current = { userId: ctx.owner.id, role: "OWNER", name: ctx.owner.name };
    const events = await prisma.mjengoProjectEvent.findMany({ where: { businessId: ctx.businessId, projectId }, orderBy: { createdAt: "asc" } });
    expect(events).toHaveLength(7);
    expect(new Set(events.map((event: any) => event.eventType))).toEqual(new Set([
      "PROJECT_CREATED",
      "PROJECT_TASK_CREATED",
      "PROJECT_TASK_STATUS_CHANGED",
      "PROJECT_COST_RECORDED",
      "PROJECT_STATUS_CHANGED",
    ]));

    await expect(prisma.mjengoProjectCost.update({
      where: { id: cost.body.cost.id },
      data: { amountKES: 1 },
    })).rejects.toThrow(/append-only/i);

    const foreign = await call(
      projectsGet,
      "https://jataaftercall.co.ke/api/mjengo/not-owned-business/projects",
      {},
      { businessId: "not-owned-business" },
    );
    expect(foreign.status).toBe(403);
  }, 120_000);

  it("returns a sign-in gate, not a missing route, for anonymous direct workspace navigation", async () => {
    h.session.current = null;
    const shell = await MjengoLayout({
      children: "MUST_NOT_RENDER",
      params: Promise.resolve({ businessId: ctx.businessId }),
    });
    const text = renderedText(shell);
    expect(text).toContain("Sign in to continue.");
    expect(text).not.toContain("MUST_NOT_RENDER");
  });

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
    expect(events.map((event: any) => event.eventType).sort()).toEqual(["PAYROLL_DRAFT_CREATED", "PAYROLL_APPROVED", "PAYMENT_OWNER_ATTESTED"].sort());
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

/**
 * MJENGO OS must be visible to someone who has not bought it: the contents of the plan and, when a
 * payment is appropriate, the way to pay. The workspace itself stays closed.
 */
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { MJENGO_FEATURES } from "@/lib/mjengo/features";
import { MJENGO_MODULES } from "@/lib/mjengo/navigation";

const mocks = vi.hoisted(() => ({ requireMjengoAccess: vi.fn() }));

vi.mock("@/lib/auth", () => ({ getSession: vi.fn(async () => ({ userId: "owner-1", role: "OWNER" })) }));
vi.mock("@/lib/db", () => ({ default: { business: { findUnique: vi.fn() } } }));
vi.mock("@/lib/mjengo/access", () => ({ requireMjengoAccess: mocks.requireMjengoAccess }));
vi.mock("@/lib/pricing", () => ({
  getMjengoOsPlan: vi.fn(async () => ({ id: "plan-mjengo", key: "MJENGO_OS", priceKES: 2000, durationDays: 30, isActive: true })),
}));
vi.mock("@/lib/mjengo/settlement", () => ({ mjengoCheckoutRefusal: () => null }));

import MjengoLayout from "@/app/dashboard/mjengo/[businessId]/layout";

async function renderGate(gate: unknown) {
  mocks.requireMjengoAccess.mockResolvedValue(gate);
  const element = await MjengoLayout({
    children: React.createElement("p", null, "PRIVATE-WORKSPACE-DATA"),
    params: Promise.resolve({ businessId: "biz1" }),
  });
  return renderToStaticMarkup(element);
}

const refused = (status: number, entitlementStatus: string, nextAction: string) => ({
  ok: false,
  status,
  error: "refused",
  entitlement: { status: entitlementStatus, nextAction },
});

describe("MJENGO OS plan visibility", () => {
  beforeEach(() => vi.clearAllMocks());

  it("describes every workspace section", () => {
    for (const module of MJENGO_MODULES) expect(MJENGO_FEATURES[module.key].length).toBeGreaterThan(0);
  });

  it.each([
    [403, "NONE", "pay"],
    [403, "NONE", "setup"],
    [403, "CANCELLED", "pay"],
    [402, "EXPIRED", "renew"],
  ])("shows contents and a checkout link for %i %s (%s)", async (status, state, action) => {
    const html = await renderGate(refused(status, state, action));
    expect(html).toContain("What the plan includes");
    expect(html).toContain("Draft payroll runs");
    expect(html).toContain("/checkout?businessId=biz1&amp;planId=plan-mjengo");
    expect(html).not.toContain("PRIVATE-WORKSPACE-DATA");
  });

  it.each([
    [402, "PENDING"],
    [403, "SUSPENDED"],
  ])("does not offer a second payment for %i %s", async (status, state) => {
    const html = await renderGate(refused(status, state, "none"));
    expect(html).toContain("What the plan includes");
    expect(html).not.toContain("/checkout?");
    expect(html).not.toContain("PRIVATE-WORKSPACE-DATA");
  });

  it("offers nothing to a visitor without access to the business", async () => {
    const html = await renderGate({ ok: false, status: 403, error: "You do not have access to this business." });
    expect(html).not.toContain("What the plan includes");
    expect(html).not.toContain("/checkout?");
    expect(html).not.toContain("PRIVATE-WORKSPACE-DATA");
  });
});

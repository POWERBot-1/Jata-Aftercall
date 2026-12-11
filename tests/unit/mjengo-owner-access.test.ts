import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  businessFindFirst: vi.fn(),
  canAccessBusiness: vi.fn(),
  assertBusinessOwnership: vi.fn(),
  getMjengoEntitlement: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  default: { business: { findFirst: mocks.businessFindFirst } },
}));
vi.mock("@/lib/tenant", () => ({
  canAccessBusiness: mocks.canAccessBusiness,
  assertBusinessOwnership: mocks.assertBusinessOwnership,
}));
vi.mock("@/lib/mjengo/entitlement", () => ({
  getMjengoEntitlement: mocks.getMjengoEntitlement,
  mjengoFeatureEnabled: () => true,
}));

import { requireMjengoOwner } from "@/lib/mjengo/access";

const ownerSession = { userId: "owner-1", role: "OWNER" };

describe("MJENGO sensitive financial access", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.canAccessBusiness.mockResolvedValue(true);
    mocks.assertBusinessOwnership.mockResolvedValue(undefined);
    mocks.getMjengoEntitlement.mockResolvedValue({ entitled: true, status: "ACTIVE" });
  });

  it("allows the actual business owner after entitlement verification", async () => {
    mocks.businessFindFirst.mockResolvedValue({ id: "business-1" });
    const result = await requireMjengoOwner("business-1", ownerSession);
    expect(result.ok).toBe(true);
    expect(mocks.businessFindFirst).toHaveBeenCalledWith({
      where: { id: "business-1", ownerId: "owner-1" },
      select: { id: true },
    });
  });

  it("denies a member even when ordinary business access succeeds", async () => {
    mocks.businessFindFirst.mockResolvedValue(null);
    const result = await requireMjengoOwner("business-1", { userId: "member-1", role: "ADMIN" });
    expect(result).toMatchObject({ ok: false, status: 403 });
  });

  it("fails closed when the owner record cannot be verified", async () => {
    mocks.businessFindFirst.mockRejectedValue(new Error("database unavailable"));
    const result = await requireMjengoOwner("business-1", ownerSession);
    expect(result).toMatchObject({ ok: false, status: 503 });
  });
});

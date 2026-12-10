import { afterEach, describe, expect, it, vi } from "vitest";
import { recordMerchantSaleAttribution } from "@/lib/agents/merchant-sale-attribution";

afterEach(() => vi.unstubAllEnvs());

describe("consented agent-to-merchant attribution", () => {
  it("fails closed when the merchant attribution feature is not explicitly enabled", async () => {
    vi.stubEnv("AGENT_MERCHANT_ATTRIBUTION_ENABLED", "");
    const tx = { agentReferralLink: { findUnique: vi.fn() } } as any;
    await expect(recordMerchantSaleAttribution(tx, {
      input: { referralConsent: true, referralCode: "A".repeat(43) },
      businessId: "business-1",
      merchantUserId: "merchant-1",
    })).resolves.toBe(false);
    expect(tx.agentReferralLink.findUnique).not.toHaveBeenCalled();
  });

  it("rejects missing consent before resolving a referral token", async () => {
    vi.stubEnv("AGENT_MERCHANT_ATTRIBUTION_ENABLED", "true");
    const tx = { agentReferralLink: { findUnique: vi.fn() } } as any;
    await expect(recordMerchantSaleAttribution(tx, {
      input: { referralConsent: false, referralCode: "A".repeat(43) },
      businessId: "business-1",
      merchantUserId: "merchant-1",
    })).resolves.toBe(false);
    expect(tx.agentReferralLink.findUnique).not.toHaveBeenCalled();
  });

  it("records attribution only after active-agent, unrevoked-link and business-owner locks succeed", async () => {
    vi.stubEnv("AGENT_MERCHANT_ATTRIBUTION_ENABLED", "true");
    const tx = {
      agentReferralLink: { findUnique: vi.fn().mockResolvedValue({ id: "link-1", referrerApplicationId: "agent-1" }) },
      $queryRaw: vi.fn()
        .mockResolvedValueOnce([{ id: "agent-1", userId: "agent-user" }])
        .mockResolvedValueOnce([{ id: "link-1" }])
        .mockResolvedValueOnce([{ id: "business-1" }]),
      agentMerchantSaleAttribution: { create: vi.fn().mockResolvedValue({ id: "attribution-1" }) },
      auditEvent: { create: vi.fn().mockResolvedValue({ id: "audit-1" }) },
    } as any;
    const result = await recordMerchantSaleAttribution(tx, {
      input: { referralConsent: true, referralCode: "A".repeat(43) },
      businessId: "business-1",
      merchantUserId: "merchant-user",
    });
    expect(result).toBe(true);
    expect(tx.$queryRaw).toHaveBeenCalledTimes(3);
    expect(tx.agentMerchantSaleAttribution.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        agentApplicationId: "agent-1",
        businessId: "business-1",
        linkId: "link-1",
        source: "MERCHANT_SIGNUP",
      }),
    }));
    expect(tx.auditEvent.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        actorId: "merchant-user",
        action: "AGENT_MERCHANT_SALE_ATTRIBUTION_RECORDED",
      }),
    }));
  });

  it("rejects self-referral and never writes attribution", async () => {
    vi.stubEnv("AGENT_MERCHANT_ATTRIBUTION_ENABLED", "true");
    const tx = {
      agentReferralLink: { findUnique: vi.fn().mockResolvedValue({ id: "link-1", referrerApplicationId: "agent-1" }) },
      $queryRaw: vi.fn().mockResolvedValueOnce([{ id: "agent-1", userId: "merchant-user" }]),
      agentMerchantSaleAttribution: { create: vi.fn() },
      auditEvent: { create: vi.fn() },
    } as any;
    await expect(recordMerchantSaleAttribution(tx, {
      input: { referralConsent: true, referralCode: "A".repeat(43) },
      businessId: "business-1",
      merchantUserId: "merchant-user",
    })).resolves.toBe(false);
    expect(tx.agentMerchantSaleAttribution.create).not.toHaveBeenCalled();
    expect(tx.auditEvent.create).not.toHaveBeenCalled();
  });
});

import { describe, expect, it } from "vitest";
import { evaluateAgentSalesEligibility, type AgentQualifyingSaleEvidence } from "@/lib/agents/sales-eligibility";

const start = new Date("2026-11-01T00:00:00.000Z");
const end = new Date("2026-12-01T00:00:00.000Z");
const sale = (n: number, overrides: Partial<AgentQualifyingSaleEvidence> = {}): AgentQualifyingSaleEvidence => ({
  paymentId: `payment-${n}`,
  agentApplicationId: "agent-1",
  reference: `reference-${n}`,
  paystackId: `provider-${n}`,
  status: "PAID",
  purpose: "SUBSCRIPTION",
  currency: "KES",
  amountMinor: 10000,
  planId: "plan-1",
  event: "NEW_SALE",
  verifiedAt: new Date("2026-11-15T10:00:00.000Z"),
  provider: { transactionId: `provider-${n}`, reference: `reference-${n}`, status: "success", currency: "KES", amountMinor: 10000 },
  ...overrides,
});

describe("agent monthly sales eligibility", () => {
  it("requires an average of at least five qualifying sales per configured working day", () => {
    const sales = Array.from({ length: 109 }, (_, i) => sale(i));
    expect(evaluateAgentSalesEligibility({ agentApplicationId: "agent-1", periodStart: start, periodEndExclusive: end, eligiblePlanIds: ["plan-1"], workingDays: 22, sales })).toMatchObject({ eligible: false, qualifyingSales: 109, workingDays: 22, averageSalesPerDay: 109 / 22 });
    expect(evaluateAgentSalesEligibility({ agentApplicationId: "agent-1", periodStart: start, periodEndExclusive: end, eligiblePlanIds: ["plan-1"], workingDays: 22, sales: [...sales, sale(109)] })).toMatchObject({ eligible: true, qualifyingSales: 110, workingDays: 22, averageSalesPerDay: 5 });
  });

  it("deduplicates payment events and excludes non-subscription, unpaid, refunded or invalid provider evidence", () => {
    const sales = [
      sale(1), sale(1),
      sale(2), sale(8, { provider: { transactionId: "provider-2", reference: "reference-8", status: "success", currency: "KES", amountMinor: 10000 } }),
      sale(3, { status: "PENDING" }),
      sale(4, { status: "REFUNDED" }),
      sale(5, { purpose: "ORDER" }),
      sale(10, { planId: "unapproved-plan" }),
      sale(11, { event: "RENEWAL" }),
      sale(6, { provider: null }),
      sale(7, { provider: { transactionId: "provider-7", reference: "wrong", status: "success", currency: "KES", amountMinor: 10000 } }),
      sale(12, { paystackId: "different-provider-id" }),
      sale(9, { provider: { transactionId: "provider-9", reference: "reference-9", status: "success", currency: "KES", amountMinor: 9999 } }),
    ];
    expect(evaluateAgentSalesEligibility({ agentApplicationId: "agent-1", periodStart: start, periodEndExclusive: end, eligiblePlanIds: ["plan-1"], workingDays: 22, sales })).toMatchObject({ eligible: false, qualifyingSales: 2, excludedEvidenceCount: 11 });
  });

  it("does not count another agent's sale or a sale outside the assessment period", () => {
    const sales = [
      sale(1, { agentApplicationId: "agent-2" }),
      sale(2, { verifiedAt: new Date("2026-10-31T23:59:59.999Z") }),
      sale(3, { verifiedAt: end }),
    ];
    expect(evaluateAgentSalesEligibility({ agentApplicationId: "agent-1", periodStart: start, periodEndExclusive: end, eligiblePlanIds: ["plan-1"], workingDays: 22, sales })).toMatchObject({ eligible: false, qualifyingSales: 0, excludedEvidenceCount: 3 });
  });

  it("rejects invalid assessment windows", () => {
    expect(() => evaluateAgentSalesEligibility({ agentApplicationId: "agent-1", periodStart: end, periodEndExclusive: start, eligiblePlanIds: ["plan-1"], workingDays: 22, sales: [] })).toThrow("AGENT_SALES_ASSESSMENT_INVALID");
  });
});

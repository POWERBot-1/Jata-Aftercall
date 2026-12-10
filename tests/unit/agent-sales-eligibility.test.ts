import { describe, expect, it } from "vitest";
import { evaluateAgentSalesEligibility, type AgentQualifyingSaleEvidence } from "@/lib/agents/sales-eligibility";

const start = new Date("2026-11-01T00:00:00.000Z");
const end = new Date("2026-12-01T00:00:00.000Z");
const sale = (n: number, overrides: Partial<AgentQualifyingSaleEvidence> = {}): AgentQualifyingSaleEvidence => ({
  paymentId: `payment-${n}`,
  agentApplicationId: "agent-1",
  reference: `reference-${n}`,
  status: "PAID",
  purpose: "SUBSCRIPTION",
  currency: "KES",
  amountMinor: 10000,
  planId: "plan-1",
  verifiedAt: new Date("2026-11-15T10:00:00.000Z"),
  provider: { transactionId: `provider-${n}`, reference: `reference-${n}`, status: "success", currency: "KES", amountMinor: 10000 },
  ...overrides,
});

describe("agent monthly sales eligibility", () => {
  it("requires an average of at least five qualifying sales per configured working day", () => {
    const sales = Array.from({ length: 109 }, (_, i) => sale(i));
    expect(evaluateAgentSalesEligibility({ agentApplicationId: "agent-1", periodStart: start, periodEndExclusive: end, workingDays: 22, sales })).toMatchObject({ eligible: false, qualifyingSales: 109, workingDays: 22, averageSalesPerWorkingDay: 109 / 22 });
    expect(evaluateAgentSalesEligibility({ agentApplicationId: "agent-1", periodStart: start, periodEndExclusive: end, workingDays: 22, sales: [...sales, sale(109)] })).toMatchObject({ eligible: true, qualifyingSales: 110, averageSalesPerWorkingDay: 5 });
  });

  it("deduplicates payment events and excludes non-subscription, unpaid, refunded or invalid provider evidence", () => {
    const sales = [
      sale(1), sale(1),
      sale(2, { status: "PENDING" }),
      sale(3, { status: "REFUNDED" }),
      sale(4, { purpose: "ORDER" }),
      sale(5, { provider: null }),
      sale(6, { provider: { transactionId: "provider-6", reference: "wrong", status: "success", currency: "KES", amountMinor: 10000 } }),
      sale(7, { provider: { transactionId: "provider-7", reference: "reference-7", status: "success", currency: "KES", amountMinor: 9999 } }),
    ];
    expect(evaluateAgentSalesEligibility({ agentApplicationId: "agent-1", periodStart: start, periodEndExclusive: end, workingDays: 1, sales })).toMatchObject({ eligible: false, qualifyingSales: 1, excludedEvidenceCount: 7 });
  });

  it("does not count another agent's sale or a sale outside the assessment period", () => {
    const sales = [
      sale(1, { agentApplicationId: "agent-2" }),
      sale(2, { verifiedAt: new Date("2026-10-31T23:59:59.999Z") }),
      sale(3, { verifiedAt: end }),
    ];
    expect(evaluateAgentSalesEligibility({ agentApplicationId: "agent-1", periodStart: start, periodEndExclusive: end, workingDays: 1, sales })).toMatchObject({ eligible: false, qualifyingSales: 0, excludedEvidenceCount: 3 });
  });

  it("rejects invalid assessment windows and working-day denominators", () => {
    expect(() => evaluateAgentSalesEligibility({ agentApplicationId: "agent-1", periodStart: end, periodEndExclusive: start, workingDays: 22, sales: [] })).toThrow("AGENT_SALES_ASSESSMENT_INVALID");
    expect(() => evaluateAgentSalesEligibility({ agentApplicationId: "agent-1", periodStart: start, periodEndExclusive: end, workingDays: 0, sales: [] })).toThrow("AGENT_SALES_ASSESSMENT_INVALID");
  });
});

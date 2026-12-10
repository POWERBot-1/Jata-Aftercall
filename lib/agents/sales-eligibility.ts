import { isProviderTransactionId } from "@/lib/paymentVerification";

export const AGENT_MINIMUM_AVERAGE_SALES_PER_WORKING_DAY = 5 as const;

export type AgentQualifyingSaleEvidence = {
  paymentId: string;
  agentApplicationId: string;
  reference: string;
  status: string;
  purpose: string;
  currency: string;
  amountMinor: number;
  planId: string | null;
  verifiedAt: Date;
  provider: null | {
    transactionId: string;
    reference: string;
    status: string;
    currency: string;
    amountMinor: number;
  };
};

export type AgentSalesEligibility = {
  eligible: boolean;
  qualifyingSales: number;
  workingDays: number;
  averageSalesPerWorkingDay: number;
  requiredAverage: 5;
  periodStart: Date;
  periodEndExclusive: Date;
  excludedEvidenceCount: number;
};

/**
 * Computes the monthly sales-performance threshold from authoritative, server-loaded evidence.
 * Callers MUST load sale rows from the payment ledger and independently verified provider data,
 * and must bind them to the agent's approved sale-attribution record. This pure function is not
 * an attribution resolver, provider verifier, database writer or payout authorization.
 *
 * The working-day count is an explicit calendar input. No weekday, holiday or partial-month
 * convention is silently invented here.
 */
export function evaluateAgentSalesEligibility(input: {
  agentApplicationId: string;
  periodStart: Date;
  periodEndExclusive: Date;
  workingDays: number;
  sales: readonly AgentQualifyingSaleEvidence[];
}): AgentSalesEligibility {
  const { agentApplicationId, periodStart, periodEndExclusive, workingDays, sales } = input;
  if (!agentApplicationId.trim() ||
      !(periodStart instanceof Date) || !Number.isFinite(periodStart.getTime()) ||
      !(periodEndExclusive instanceof Date) || !Number.isFinite(periodEndExclusive.getTime()) ||
      periodEndExclusive <= periodStart ||
      !Number.isSafeInteger(workingDays) || workingDays <= 0 ||
      !Array.isArray(sales)) {
    throw new Error("AGENT_SALES_ASSESSMENT_INVALID");
  }

  const seen = new Set<string>();
  let qualifyingSales = 0;
  let excludedEvidenceCount = 0;
  for (const sale of sales) {
    if (!sale || typeof sale.paymentId !== "string" || !sale.paymentId.trim() ||
        sale.agentApplicationId !== agentApplicationId || seen.has(sale.paymentId)) {
      excludedEvidenceCount += 1;
      continue;
    }
    seen.add(sale.paymentId);
    const provider = sale.provider;
    const valid = sale.status === "PAID" &&
      sale.purpose === "SUBSCRIPTION" &&
      sale.currency === "KES" &&
      Number.isSafeInteger(sale.amountMinor) && sale.amountMinor > 0 &&
      typeof sale.planId === "string" && sale.planId.trim().length > 0 &&
      sale.verifiedAt instanceof Date && Number.isFinite(sale.verifiedAt.getTime()) &&
      sale.verifiedAt >= periodStart && sale.verifiedAt < periodEndExclusive &&
      provider !== null &&
      isProviderTransactionId(provider.transactionId) &&
      provider.status === "success" &&
      provider.reference === sale.reference &&
      provider.currency === sale.currency &&
      Number.isSafeInteger(provider.amountMinor) &&
      provider.amountMinor === sale.amountMinor;
    if (valid) qualifyingSales += 1;
    else excludedEvidenceCount += 1;
  }

  const averageSalesPerWorkingDay = qualifyingSales / workingDays;
  return {
    eligible: averageSalesPerWorkingDay >= AGENT_MINIMUM_AVERAGE_SALES_PER_WORKING_DAY,
    qualifyingSales,
    workingDays,
    averageSalesPerWorkingDay,
    requiredAverage: AGENT_MINIMUM_AVERAGE_SALES_PER_WORKING_DAY,
    periodStart,
    periodEndExclusive,
    excludedEvidenceCount,
  };
}

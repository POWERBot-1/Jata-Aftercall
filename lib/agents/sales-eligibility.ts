import { isProviderTransactionId } from "@/lib/paymentVerification";
import { nairobiCalendarDay } from "@/lib/dateFormat";

export const AGENT_MINIMUM_AVERAGE_SALES_PER_DAY = 5 as const;

export type AgentQualifyingSaleEvidence = {
  paymentId: string;
  agentApplicationId: string;
  reference: string;
  paystackId: string | null;
  status: string;
  purpose: string;
  currency: string;
  amountMinor: number;
  planId: string | null;
  event: "NEW_SALE" | "RENEWAL" | "UPGRADE";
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
  calendarDays: number;
  averageSalesPerDay: number;
  requiredAverage: 5;
  periodStart: Date;
  periodEndExclusive: Date;
  excludedEvidenceCount: number;
};

/**
 * Computes monthly sales performance from authoritative, server-loaded evidence.
 * Callers MUST bind rows to the agent's approved merchant-sale attribution record and load
 * provider data from an independently verified source. This is not an attribution resolver,
 * provider verifier, database writer or payout authorization.
 *
 * The denominator is Nairobi calendar days in the supplied monthly period. Daily reconciliation
 * after each working day is a separate operational requirement.
 */
export function evaluateAgentSalesEligibility(input: {
  agentApplicationId: string;
  periodStart: Date;
  periodEndExclusive: Date;
  eligiblePlanIds: readonly string[];
  sales: readonly AgentQualifyingSaleEvidence[];
}): AgentSalesEligibility {
  const { agentApplicationId, periodStart, periodEndExclusive, eligiblePlanIds, sales } = input;
  if (typeof agentApplicationId !== "string" || !agentApplicationId.trim() ||
      !(periodStart instanceof Date) || !Number.isFinite(periodStart.getTime()) ||
      !(periodEndExclusive instanceof Date) || !Number.isFinite(periodEndExclusive.getTime()) ||
      periodEndExclusive <= periodStart || !Array.isArray(eligiblePlanIds) || eligiblePlanIds.length === 0 ||
      eligiblePlanIds.some((id) => typeof id !== "string" || !id.trim()) || !Array.isArray(sales)) {
    throw new Error("AGENT_SALES_ASSESSMENT_INVALID");
  }

  const startDay = nairobiCalendarDay(periodStart);
  const endDay = nairobiCalendarDay(periodEndExclusive);
  const dayOrdinal = (day: string) => {
    const [year, month, date] = day.split("-").map(Number);
    return Date.UTC(year, month - 1, date) / 86_400_000;
  };
  const calendarDays = dayOrdinal(endDay) - dayOrdinal(startDay);
  if (!Number.isSafeInteger(calendarDays) || calendarDays <= 0) {
    throw new Error("AGENT_SALES_ASSESSMENT_INVALID");
  }

  const seenPaymentIds = new Set<string>();
  const seenProviderIds = new Set<string>();
  const seenReferences = new Set<string>();
  let qualifyingSales = 0;
  let excludedEvidenceCount = 0;

  for (const sale of sales) {
    if (!sale || typeof sale.paymentId !== "string" || !sale.paymentId.trim() ||
        sale.agentApplicationId !== agentApplicationId || seenPaymentIds.has(sale.paymentId)) {
      excludedEvidenceCount += 1;
      continue;
    }
    seenPaymentIds.add(sale.paymentId);

    const provider = sale.provider;
    const providerId = provider && typeof provider.transactionId === "string" ? provider.transactionId.trim() : "";
    if (provider && ((providerId && seenProviderIds.has(providerId)) ||
        (sale.reference && seenReferences.has(sale.reference)))) {
      excludedEvidenceCount += 1;
      continue;
    }
    if (providerId) seenProviderIds.add(providerId);
    if (sale.reference) seenReferences.add(sale.reference);

    const valid = sale.status === "PAID" &&
      sale.purpose === "SUBSCRIPTION" &&
      sale.currency === "KES" &&
      Number.isSafeInteger(sale.amountMinor) && sale.amountMinor > 0 &&
      typeof sale.planId === "string" && eligiblePlanIds.includes(sale.planId) &&
      sale.event === "NEW_SALE" &&
      sale.verifiedAt instanceof Date && Number.isFinite(sale.verifiedAt.getTime()) &&
      sale.verifiedAt >= periodStart && sale.verifiedAt < periodEndExclusive &&
      provider != null &&
      isProviderTransactionId(provider.transactionId) &&
      sale.paystackId === provider.transactionId &&
      provider.status === "success" &&
      provider.reference === sale.reference &&
      provider.currency === sale.currency &&
      Number.isSafeInteger(provider.amountMinor) &&
      provider.amountMinor === sale.amountMinor;

    if (valid) qualifyingSales += 1;
    else excludedEvidenceCount += 1;
  }

  const averageSalesPerDay = qualifyingSales / calendarDays;
  return {
    eligible: averageSalesPerDay >= AGENT_MINIMUM_AVERAGE_SALES_PER_DAY,
    qualifyingSales,
    calendarDays,
    averageSalesPerDay,
    requiredAverage: AGENT_MINIMUM_AVERAGE_SALES_PER_DAY,
    periodStart,
    periodEndExclusive,
    excludedEvidenceCount,
  };
}

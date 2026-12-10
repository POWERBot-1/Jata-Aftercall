import { isProviderTransactionId } from "@/lib/paymentVerification";
import { nairobiCalendarDay } from "@/lib/dateFormat";

export const AGENT_MINIMUM_AVERAGE_SALES_PER_DAY = 5 as const;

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
  calendarDays: number;
  averageSalesPerDay: number;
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
 * The denominator is the number of Nairobi calendar days in the supplied monthly period.
 * Working-day cadence is a separate reconciliation requirement, not the sales denominator.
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

  const startDay = nairobiCalendarDay(periodStart);
  const endDay = nairobiCalendarDay(periodEndExclusive);
  const dayOrdinal = (day: string) => {
    const [year, month, date] = day.split("-").map(Number);
    return Date.UTC(year, month - 1, date) / 86_400_000;
  };
  const calendarDays = dayOrdinal(endDay) - dayOrdinal(startDay);
  if (!Number.isSafeInteger(calendarDays) || calendarDays <= 0) throw new Error("AGENT_SALES_ASSESSMENT_INVALID");

  const seen = new Set<string>();
  const providerTransactions = new Set<string>();
  const providerReferences = new Set<string>();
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
    const providerId = provider && typeof provider.transactionId === "string" ? provider.transactionId.trim() : "";
    if (provider && ((providerId && providerTransactions.has(providerId)) || (sale.reference && providerReferences.has(sale.reference)))) {
      excludedEvidenceCount += 1;
      continue;
    }
    if (providerId) providerTransactions.add(providerId);
    if (sale.reference) providerReferences.add(sale.reference);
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

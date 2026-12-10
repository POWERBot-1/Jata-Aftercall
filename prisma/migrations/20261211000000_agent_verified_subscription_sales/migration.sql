-- Immutable evidence that a Paystack-verified subscription payment fell within a consented merchant attribution.
-- This is not a commission policy, accrual ledger or payable balance.
CREATE TABLE "AgentVerifiedSubscriptionSale" (
  "id" TEXT NOT NULL,
  "paymentId" TEXT NOT NULL,
  "businessId" TEXT NOT NULL,
  "agentApplicationId" TEXT NOT NULL,
  "linkId" TEXT NOT NULL,
  "providerTransactionId" TEXT NOT NULL,
  "providerVerifiedAt" TIMESTAMP(3) NOT NULL,
  "currency" TEXT NOT NULL,
  "amountMinor" BIGINT NOT NULL,
  "planId" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "AgentVerifiedSubscriptionSale_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "AgentVerifiedSubscriptionSale_paymentId_fkey" FOREIGN KEY ("paymentId") REFERENCES "Payment"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "AgentVerifiedSubscriptionSale_attribution_fkey" FOREIGN KEY ("businessId") REFERENCES "AgentMerchantSaleAttribution"("businessId") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "AgentVerifiedSubscriptionSale_agent_fkey" FOREIGN KEY ("agentApplicationId") REFERENCES "AgentApplication"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "AgentVerifiedSubscriptionSale_link_fkey" FOREIGN KEY ("linkId") REFERENCES "AgentReferralLink"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "AgentVerifiedSubscriptionSale_currency_check" CHECK ("currency" = 'KES'),
  CONSTRAINT "AgentVerifiedSubscriptionSale_amount_check" CHECK ("amountMinor" > 0)
);
CREATE UNIQUE INDEX "AgentVerifiedSubscriptionSale_paymentId_key" ON "AgentVerifiedSubscriptionSale"("paymentId");
CREATE UNIQUE INDEX "AgentVerifiedSubscriptionSale_providerTransactionId_key" ON "AgentVerifiedSubscriptionSale"("providerTransactionId");
CREATE INDEX "AgentVerifiedSubscriptionSale_agent_verifiedAt_idx" ON "AgentVerifiedSubscriptionSale"("agentApplicationId", "providerVerifiedAt");
CREATE INDEX "AgentVerifiedSubscriptionSale_business_verifiedAt_idx" ON "AgentVerifiedSubscriptionSale"("businessId", "providerVerifiedAt");

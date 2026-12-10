-- Durable merchant-to-agent attribution. No commission or payment entitlement is created.
CREATE TABLE "AgentMerchantSaleAttribution" (
  "id" TEXT NOT NULL,
  "agentApplicationId" TEXT NOT NULL,
  "businessId" TEXT NOT NULL,
  "linkId" TEXT NOT NULL,
  "consentedAt" TIMESTAMP(3) NOT NULL,
  "validFrom" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "validUntil" TIMESTAMP(3),
  "source" TEXT NOT NULL DEFAULT 'MERCHANT_SIGNUP',
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "AgentMerchantSaleAttribution_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "AgentMerchantSaleAttribution_valid_window_check" CHECK ("validUntil" IS NULL OR "validUntil" > "validFrom"),
  CONSTRAINT "AgentMerchantSaleAttribution_source_check" CHECK ("source" = 'MERCHANT_SIGNUP'),
  CONSTRAINT "AgentMerchantSaleAttribution_businessId_fkey" FOREIGN KEY ("businessId") REFERENCES "Business"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "AgentMerchantSaleAttribution_linkId_agentApplicationId_fkey" FOREIGN KEY ("linkId", "agentApplicationId") REFERENCES "AgentReferralLink"("id", "referrerApplicationId") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "AgentMerchantSaleAttribution_businessId_key" ON "AgentMerchantSaleAttribution"("businessId");
CREATE INDEX "AgentMerchantSaleAttribution_agentApplicationId_validFrom_idx" ON "AgentMerchantSaleAttribution"("agentApplicationId", "validFrom");
CREATE INDEX "AgentMerchantSaleAttribution_linkId_idx" ON "AgentMerchantSaleAttribution"("linkId");

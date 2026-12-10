-- MJENGO OS payroll preparation ledger.
-- No statutory rates or provider disbursements are inferred; all amounts are owner-entered,
-- tenant-scoped, and snapshotted into an immutable-per-run line record.
CREATE TABLE IF NOT EXISTS "MjengoPayrollRun" (
  "id" TEXT NOT NULL,
  "businessId" TEXT NOT NULL,
  "periodStart" TIMESTAMP(3) NOT NULL,
  "periodEnd" TIMESTAMP(3) NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'DRAFT',
  "grossKES" INTEGER NOT NULL,
  "deductionsKES" INTEGER NOT NULL,
  "netKES" INTEGER NOT NULL,
  "idempotencyKey" TEXT NOT NULL,
  "createdById" TEXT NOT NULL,
  "approvedById" TEXT,
  "approvedAt" TIMESTAMP(3),
  "paidAt" TIMESTAMP(3),
  "payoutReference" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "MjengoPayrollRun_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "MjengoPayrollRun_businessId_fkey"
    FOREIGN KEY ("businessId") REFERENCES "Business"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "MjengoPayrollRun_amounts_check"
    CHECK ("grossKES" >= 0 AND "deductionsKES" >= 0 AND "deductionsKES" <= "grossKES" AND "netKES" = "grossKES" - "deductionsKES"),
  CONSTRAINT "MjengoPayrollRun_period_check" CHECK ("periodEnd" >= "periodStart"),
  CONSTRAINT "MjengoPayrollRun_status_check" CHECK ("status" IN ('DRAFT', 'APPROVED', 'PAYMENT_ATTESTED', 'VOIDED'))
);
CREATE UNIQUE INDEX IF NOT EXISTS "MjengoPayrollRun_id_businessId_key"
  ON "MjengoPayrollRun"("id", "businessId");
CREATE UNIQUE INDEX IF NOT EXISTS "MjengoPayrollRun_businessId_idempotencyKey_key"
  ON "MjengoPayrollRun"("businessId", "idempotencyKey");
CREATE UNIQUE INDEX IF NOT EXISTS "MjengoPayrollRun_businessId_periodStart_periodEnd_key"
  ON "MjengoPayrollRun"("businessId", "periodStart", "periodEnd");
CREATE INDEX IF NOT EXISTS "MjengoPayrollRun_businessId_status_periodStart_idx"
  ON "MjengoPayrollRun"("businessId", "status", "periodStart");

CREATE UNIQUE INDEX IF NOT EXISTS "PosStaff_id_businessId_key"
  ON "PosStaff"("id", "businessId");

CREATE TABLE IF NOT EXISTS "MjengoPayrollLine" (
  "id" TEXT NOT NULL,
  "businessId" TEXT NOT NULL,
  "runId" TEXT NOT NULL,
  "staffId" TEXT NOT NULL,
  "staffNameSnapshot" TEXT NOT NULL,
  "grossKES" INTEGER NOT NULL,
  "deductionsKES" INTEGER NOT NULL,
  "netKES" INTEGER NOT NULL,
  "deductionNote" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "MjengoPayrollLine_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "MjengoPayrollLine_businessId_fkey"
    FOREIGN KEY ("businessId") REFERENCES "Business"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "MjengoPayrollLine_runId_businessId_fkey"
    FOREIGN KEY ("runId", "businessId") REFERENCES "MjengoPayrollRun"("id", "businessId") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "MjengoPayrollLine_staffId_businessId_fkey"
    FOREIGN KEY ("staffId", "businessId") REFERENCES "PosStaff"("id", "businessId") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "MjengoPayrollLine_amounts_check"
    CHECK ("grossKES" >= 0 AND "deductionsKES" >= 0 AND "deductionsKES" <= "grossKES" AND "netKES" = "grossKES" - "deductionsKES")
);
CREATE UNIQUE INDEX IF NOT EXISTS "MjengoPayrollLine_runId_staffId_key"
  ON "MjengoPayrollLine"("runId", "staffId");
CREATE INDEX IF NOT EXISTS "MjengoPayrollLine_businessId_staffId_createdAt_idx"
  ON "MjengoPayrollLine"("businessId", "staffId", "createdAt");

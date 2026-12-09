ALTER TABLE "MjengoPayrollRun"
  ADD COLUMN IF NOT EXISTS "paymentAttestedById" TEXT;

CREATE TABLE IF NOT EXISTS "MjengoPayrollEvent" (
  "id" TEXT NOT NULL,
  "businessId" TEXT NOT NULL,
  "runId" TEXT NOT NULL,
  "eventType" TEXT NOT NULL,
  "fromStatus" TEXT NOT NULL,
  "toStatus" TEXT NOT NULL,
  "actorId" TEXT NOT NULL,
  "reason" TEXT,
  "metadataJson" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "MjengoPayrollEvent_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "MjengoPayrollEvent_businessId_fkey"
    FOREIGN KEY ("businessId") REFERENCES "Business"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "MjengoPayrollEvent_runId_fkey"
    FOREIGN KEY ("runId") REFERENCES "MjengoPayrollRun"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "MjengoPayrollEvent_runId_businessId_fkey"
    FOREIGN KEY ("runId", "businessId") REFERENCES "MjengoPayrollRun"("id", "businessId") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE INDEX IF NOT EXISTS "MjengoPayrollEvent_businessId_createdAt_idx"
  ON "MjengoPayrollEvent"("businessId", "createdAt");
CREATE INDEX IF NOT EXISTS "MjengoPayrollEvent_runId_createdAt_idx"
  ON "MjengoPayrollEvent"("runId", "createdAt");

-- Events are evidence, not editable state. Reject UPDATE and DELETE at the database boundary.
CREATE OR REPLACE FUNCTION "reject_mjengo_payroll_event_mutation"()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'MJENGO payroll events are append-only';
END;
$$;
DROP TRIGGER IF EXISTS "MjengoPayrollEvent_immutable" ON "MjengoPayrollEvent";
CREATE TRIGGER "MjengoPayrollEvent_immutable"
  BEFORE UPDATE OR DELETE ON "MjengoPayrollEvent"
  FOR EACH ROW EXECUTE FUNCTION "reject_mjengo_payroll_event_mutation"();

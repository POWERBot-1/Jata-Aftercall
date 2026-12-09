CREATE TABLE IF NOT EXISTS "MjengoSubscription" (
  "id" TEXT NOT NULL,
  "businessId" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "planId" TEXT NOT NULL,
  "planKey" TEXT NOT NULL DEFAULT 'MJENGO_OS',
  "status" TEXT NOT NULL DEFAULT 'PENDING',
  "startAt" TIMESTAMP(3),
  "expiresAt" TIMESTAMP(3),
  "graceUntil" TIMESTAMP(3),
  "paymentId" TEXT,
  "paymentReference" TEXT,
  "cancelledAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "MjengoSubscription_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "MjengoSubscription_businessId_key" ON "MjengoSubscription"("businessId");
CREATE INDEX IF NOT EXISTS "MjengoSubscription_businessId_status_idx" ON "MjengoSubscription"("businessId", "status");
CREATE INDEX IF NOT EXISTS "MjengoSubscription_paymentId_idx" ON "MjengoSubscription"("paymentId");
DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'MjengoSubscription_businessId_fkey'
  ) THEN
    ALTER TABLE "MjengoSubscription" ADD CONSTRAINT "MjengoSubscription_businessId_fkey"
      FOREIGN KEY ("businessId") REFERENCES "Business"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS "MjengoEntitlement" (
  "id" TEXT NOT NULL,
  "businessId" TEXT NOT NULL,
  "packageKey" TEXT NOT NULL DEFAULT 'MJENGO_OS',
  "status" TEXT NOT NULL DEFAULT 'NONE',
  "activatedAt" TIMESTAMP(3),
  "expiresAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "MjengoEntitlement_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "MjengoEntitlement_businessId_key" ON "MjengoEntitlement"("businessId");
CREATE INDEX IF NOT EXISTS "MjengoEntitlement_businessId_status_idx" ON "MjengoEntitlement"("businessId", "status");
DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'MjengoEntitlement_businessId_fkey'
  ) THEN
    ALTER TABLE "MjengoEntitlement" ADD CONSTRAINT "MjengoEntitlement_businessId_fkey"
      FOREIGN KEY ("businessId") REFERENCES "Business"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;


-- Copy forward only MJENGO OS state. Legacy shared ERP records are never updated or deleted.
INSERT INTO "MjengoSubscription" (
  "id", "businessId", "userId", "planId", "planKey", "status", "startAt", "expiresAt",
  "graceUntil", "paymentId", "paymentReference", "cancelledAt", "createdAt", "updatedAt"
)
SELECT
  'mjengo_' || s."id", s."businessId", s."userId", s."planId", 'MJENGO_OS', s."status",
  s."startAt", s."expiresAt", s."graceUntil", s."paymentId", s."paymentReference",
  s."cancelledAt", s."createdAt", CURRENT_TIMESTAMP
FROM "ErpSubscription" s
WHERE s."planKey" = 'MJENGO_OS'
  AND s."id" = (
    SELECT s2."id" FROM "ErpSubscription" s2
    WHERE s2."businessId" = s."businessId" AND s2."planKey" = 'MJENGO_OS'
    ORDER BY s2."updatedAt" DESC, s2."createdAt" DESC, s2."id" DESC
    LIMIT 1
  )
ON CONFLICT ("businessId") DO NOTHING;

INSERT INTO "MjengoEntitlement" (
  "id", "businessId", "packageKey", "status", "activatedAt", "expiresAt", "createdAt", "updatedAt"
)
SELECT
  'mjengo_' || e."id", e."businessId", 'MJENGO_OS', e."status", e."activatedAt",
  e."expiresAt", e."createdAt", CURRENT_TIMESTAMP
FROM "ErpEntitlement" e
WHERE e."packageKey" = 'MJENGO_OS'
  AND e."id" = (
    SELECT e2."id" FROM "ErpEntitlement" e2
    WHERE e2."businessId" = e."businessId" AND e2."packageKey" = 'MJENGO_OS'
    ORDER BY e2."updatedAt" DESC, e2."createdAt" DESC, e2."id" DESC
    LIMIT 1
  )
ON CONFLICT ("businessId") DO NOTHING;

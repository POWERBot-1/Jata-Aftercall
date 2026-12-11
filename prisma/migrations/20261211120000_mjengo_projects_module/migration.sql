-- MJENGO Projects: tenant-scoped project plans, task progress and append-only cost records.
CREATE TABLE "MjengoProject" (
  "id" TEXT NOT NULL,
  "businessId" TEXT NOT NULL,
  "code" TEXT,
  "name" TEXT NOT NULL,
  "description" TEXT,
  "clientName" TEXT,
  "siteAddress" TEXT,
  "status" TEXT NOT NULL DEFAULT 'PLANNED',
  "plannedStartAt" TIMESTAMP(3),
  "plannedEndAt" TIMESTAMP(3),
  "actualStartAt" TIMESTAMP(3),
  "actualEndAt" TIMESTAMP(3),
  "budgetKES" INTEGER NOT NULL DEFAULT 0,
  "createdById" TEXT NOT NULL,
  "updatedById" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "MjengoProject_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "MjengoProject_budgetKES_check" CHECK ("budgetKES" >= 0),
  CONSTRAINT "MjengoProject_status_check" CHECK ("status" IN ('PLANNED', 'ACTIVE', 'ON_HOLD', 'COMPLETED', 'CANCELLED')),
  CONSTRAINT "MjengoProject_dates_check" CHECK ("plannedEndAt" IS NULL OR "plannedStartAt" IS NULL OR "plannedEndAt" >= "plannedStartAt")
);

CREATE TABLE "MjengoProjectTask" (
  "id" TEXT NOT NULL,
  "businessId" TEXT NOT NULL,
  "projectId" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "description" TEXT,
  "status" TEXT NOT NULL DEFAULT 'TODO',
  "priority" TEXT NOT NULL DEFAULT 'NORMAL',
  "assignedToName" TEXT,
  "plannedStartAt" TIMESTAMP(3),
  "dueAt" TIMESTAMP(3),
  "completedAt" TIMESTAMP(3),
  "estimatedCostKES" INTEGER NOT NULL DEFAULT 0,
  "actualCostKES" INTEGER NOT NULL DEFAULT 0,
  "createdById" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "MjengoProjectTask_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "MjengoProjectTask_status_check" CHECK ("status" IN ('TODO', 'IN_PROGRESS', 'BLOCKED', 'DONE')),
  CONSTRAINT "MjengoProjectTask_priority_check" CHECK ("priority" IN ('LOW', 'NORMAL', 'HIGH', 'URGENT')),
  CONSTRAINT "MjengoProjectTask_costs_check" CHECK ("estimatedCostKES" >= 0 AND "actualCostKES" >= 0),
  CONSTRAINT "MjengoProjectTask_dates_check" CHECK ("dueAt" IS NULL OR "plannedStartAt" IS NULL OR "dueAt" >= "plannedStartAt")
);

CREATE TABLE "MjengoProjectCost" (
  "id" TEXT NOT NULL,
  "businessId" TEXT NOT NULL,
  "projectId" TEXT NOT NULL,
  "category" TEXT NOT NULL,
  "description" TEXT NOT NULL,
  "amountKES" INTEGER NOT NULL,
  "occurredAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "reference" TEXT,
  "idempotencyKey" TEXT NOT NULL,
  "recordedById" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "MjengoProjectCost_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "MjengoProjectCost_amountKES_check" CHECK ("amountKES" > 0),
  CONSTRAINT "MjengoProjectCost_category_check" CHECK ("category" IN ('MATERIALS', 'LABOUR', 'EQUIPMENT', 'TRANSPORT', 'OTHER'))
);

CREATE TABLE "MjengoProjectEvent" (
  "id" TEXT NOT NULL,
  "businessId" TEXT NOT NULL,
  "projectId" TEXT NOT NULL,
  "eventType" TEXT NOT NULL,
  "actorId" TEXT NOT NULL,
  "metadataJson" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "MjengoProjectEvent_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "MjengoProject_id_businessId_key" ON "MjengoProject"("id", "businessId");
CREATE UNIQUE INDEX "MjengoProject_businessId_code_key" ON "MjengoProject"("businessId", "code");
CREATE INDEX "MjengoProject_businessId_status_plannedStartAt_idx" ON "MjengoProject"("businessId", "status", "plannedStartAt");
CREATE INDEX "MjengoProject_businessId_updatedAt_idx" ON "MjengoProject"("businessId", "updatedAt");

CREATE INDEX "MjengoProjectTask_businessId_projectId_status_idx" ON "MjengoProjectTask"("businessId", "projectId", "status");
CREATE INDEX "MjengoProjectTask_businessId_dueAt_idx" ON "MjengoProjectTask"("businessId", "dueAt");

CREATE UNIQUE INDEX "MjengoProjectCost_businessId_idempotencyKey_key" ON "MjengoProjectCost"("businessId", "idempotencyKey");
CREATE INDEX "MjengoProjectCost_businessId_projectId_occurredAt_idx" ON "MjengoProjectCost"("businessId", "projectId", "occurredAt");
CREATE INDEX "MjengoProjectCost_businessId_category_occurredAt_idx" ON "MjengoProjectCost"("businessId", "category", "occurredAt");
CREATE INDEX "MjengoProjectEvent_businessId_projectId_createdAt_idx" ON "MjengoProjectEvent"("businessId", "projectId", "createdAt");

ALTER TABLE "MjengoProject"
  ADD CONSTRAINT "MjengoProject_businessId_fkey"
  FOREIGN KEY ("businessId") REFERENCES "Business"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "MjengoProjectTask"
  ADD CONSTRAINT "MjengoProjectTask_businessId_fkey"
  FOREIGN KEY ("businessId") REFERENCES "Business"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  ADD CONSTRAINT "MjengoProjectTask_projectId_businessId_fkey"
  FOREIGN KEY ("projectId", "businessId") REFERENCES "MjengoProject"("id", "businessId") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "MjengoProjectCost"
  ADD CONSTRAINT "MjengoProjectCost_businessId_fkey"
  FOREIGN KEY ("businessId") REFERENCES "Business"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "MjengoProjectCost_projectId_businessId_fkey"
  FOREIGN KEY ("projectId", "businessId") REFERENCES "MjengoProject"("id", "businessId") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "MjengoProjectEvent"
  ADD CONSTRAINT "MjengoProjectEvent_businessId_fkey"
  FOREIGN KEY ("businessId") REFERENCES "Business"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "MjengoProjectEvent_projectId_businessId_fkey"
  FOREIGN KEY ("projectId", "businessId") REFERENCES "MjengoProject"("id", "businessId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Cost records are append-only: corrections must be represented by a separate offsetting record.
CREATE OR REPLACE FUNCTION prevent_mjengo_project_cost_mutation()
RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'MJENGO project cost records are append-only';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "MjengoProjectCost_append_only"
BEFORE UPDATE OR DELETE ON "MjengoProjectCost"
FOR EACH ROW EXECUTE FUNCTION prevent_mjengo_project_cost_mutation();


CREATE OR REPLACE FUNCTION prevent_mjengo_project_event_mutation()
RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'MJENGO project events are append-only';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "MjengoProjectEvent_append_only"
BEFORE UPDATE OR DELETE ON "MjengoProjectEvent"
FOR EACH ROW EXECUTE FUNCTION prevent_mjengo_project_event_mutation();

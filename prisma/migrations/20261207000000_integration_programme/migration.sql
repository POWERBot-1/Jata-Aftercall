-- JATA AFTERCALL — Integration Programme (2026-12)
-- Additive only: nine new tables for the Automation Engine, the AI Front Desk graph
-- runtime and the shared integration contracts. No existing table, column, index or
-- constraint is modified or dropped, so this migration is safe to apply to a live
-- database and safe to roll back by dropping exactly these tables. The rollback recipe
-- (and the proof that it restores the pre-migration schema) lives in
-- docs/integration/ROLLBACK-20261207-integration-programme.md.

-- ── Automation Engine ──────────────────────────────────────────────────────────────
CREATE TABLE "AutomationWorkflow" (
    "id" TEXT NOT NULL,
    "businessId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "version" INTEGER NOT NULL DEFAULT 1,
    "schemaVersion" INTEGER NOT NULL DEFAULT 1,
    "definitionJson" TEXT NOT NULL,
    "validationJson" TEXT,
    "isEnabled" BOOLEAN NOT NULL DEFAULT false,
    "maxSteps" INTEGER NOT NULL DEFAULT 100,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "AutomationWorkflow_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "AutomationWorkflowTrigger" (
    "id" TEXT NOT NULL,
    "businessId" TEXT NOT NULL,
    "workflowId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "eventType" TEXT,
    "intervalMinutes" INTEGER,
    "isEnabled" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "AutomationWorkflowTrigger_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "AutomationWorkflowRun" (
    "id" TEXT NOT NULL,
    "businessId" TEXT NOT NULL,
    "workflowId" TEXT NOT NULL,
    "workflowVersion" INTEGER NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "triggerKind" TEXT NOT NULL DEFAULT 'MANUAL',
    "triggerEventId" TEXT,
    "correlationId" TEXT NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "attempt" INTEGER NOT NULL DEFAULT 1,
    "maxAttempts" INTEGER NOT NULL DEFAULT 3,
    "cursorNodeId" TEXT,
    "checkpointJson" TEXT,
    "inputJson" TEXT,
    "outputJson" TEXT,
    "errorCode" TEXT,
    "errorMessage" TEXT,
    "availableAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "startedAt" TIMESTAMP(3),
    "finishedAt" TIMESTAMP(3),
    "durationMs" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "AutomationWorkflowRun_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "AutomationWorkflowStep" (
    "id" TEXT NOT NULL,
    "runId" TEXT NOT NULL,
    "businessId" TEXT NOT NULL,
    "nodeId" TEXT NOT NULL,
    "nodeType" TEXT NOT NULL,
    "sequence" INTEGER NOT NULL,
    "status" TEXT NOT NULL,
    "attempt" INTEGER NOT NULL DEFAULT 1,
    "inputJson" TEXT,
    "outputJson" TEXT,
    "errorCode" TEXT,
    "errorMessage" TEXT,
    "durationMs" INTEGER,
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finishedAt" TIMESTAMP(3),
    CONSTRAINT "AutomationWorkflowStep_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "AutomationCredential" (
    "id" TEXT NOT NULL,
    "businessId" TEXT NOT NULL,
    "workflowId" TEXT,
    "name" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "redactedHint" TEXT NOT NULL,
    "sealedSecret" TEXT NOT NULL,
    "keyVersion" INTEGER NOT NULL DEFAULT 1,
    "rotatedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "AutomationCredential_pkey" PRIMARY KEY ("id")
);

-- ── AI Front Desk: Mastra-derived agents, LangGraph-derived checkpoints ────────────
CREATE TABLE "FrontDeskAgent" (
    "id" TEXT NOT NULL,
    "businessId" TEXT NOT NULL,
    "agentKey" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "instructions" TEXT NOT NULL,
    "modelKey" TEXT,
    "allowedToolsJson" TEXT NOT NULL,
    "languagesJson" TEXT NOT NULL,
    "maxSteps" INTEGER NOT NULL DEFAULT 6,
    "isEnabled" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "FrontDeskAgent_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "FrontDeskGraphCheckpoint" (
    "id" TEXT NOT NULL,
    "businessId" TEXT NOT NULL,
    "threadId" TEXT NOT NULL,
    "step" INTEGER NOT NULL,
    "node" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "stateJson" TEXT NOT NULL,
    "correlationId" TEXT NOT NULL,
    "idempotencyKey" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "FrontDeskGraphCheckpoint_pkey" PRIMARY KEY ("id")
);

-- ── Shared integration contracts ──────────────────────────────────────────────────
CREATE TABLE "IntegrationAuditEvent" (
    "id" TEXT NOT NULL,
    "businessId" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "outcome" TEXT NOT NULL,
    "actorRole" TEXT NOT NULL,
    "actorId" TEXT,
    "correlationId" TEXT NOT NULL,
    "subjectType" TEXT,
    "subjectId" TEXT,
    "durationMs" INTEGER,
    "metadataJson" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "IntegrationAuditEvent_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "IntegrationEventRecord" (
    "id" TEXT NOT NULL,
    "businessId" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "eventType" TEXT NOT NULL,
    "direction" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "correlationId" TEXT NOT NULL,
    "payloadJson" TEXT NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "lastError" TEXT,
    "availableAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "deliveredAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "IntegrationEventRecord_pkey" PRIMARY KEY ("id")
);

-- ── Indexes and uniqueness ────────────────────────────────────────────────────────
CREATE UNIQUE INDEX "AutomationWorkflow_businessId_name_key" ON "AutomationWorkflow"("businessId", "name");
CREATE INDEX "AutomationWorkflow_businessId_status_idx" ON "AutomationWorkflow"("businessId", "status");
CREATE INDEX "AutomationWorkflow_businessId_isEnabled_idx" ON "AutomationWorkflow"("businessId", "isEnabled");

-- Explicit short name. The generated name would be 71 bytes, and PostgreSQL cuts
-- identifiers off at 63, so the stored name would silently differ from the one Prisma
-- expects. Naming it here keeps the database and the schema in agreement.
CREATE UNIQUE INDEX "AutomationWorkflowTrigger_workflow_kind_event_interval_key"
    ON "AutomationWorkflowTrigger"("workflowId", "kind", "eventType", "intervalMinutes");
CREATE INDEX "AutomationWorkflowTrigger_businessId_kind_isEnabled_idx" ON "AutomationWorkflowTrigger"("businessId", "kind", "isEnabled");
CREATE INDEX "AutomationWorkflowTrigger_eventType_isEnabled_idx" ON "AutomationWorkflowTrigger"("eventType", "isEnabled");

CREATE UNIQUE INDEX "AutomationWorkflowRun_businessId_idempotencyKey_key" ON "AutomationWorkflowRun"("businessId", "idempotencyKey");
CREATE INDEX "AutomationWorkflowRun_businessId_status_availableAt_idx" ON "AutomationWorkflowRun"("businessId", "status", "availableAt");
CREATE INDEX "AutomationWorkflowRun_workflowId_createdAt_idx" ON "AutomationWorkflowRun"("workflowId", "createdAt");
CREATE INDEX "AutomationWorkflowRun_businessId_correlationId_idx" ON "AutomationWorkflowRun"("businessId", "correlationId");

CREATE UNIQUE INDEX "AutomationWorkflowStep_runId_nodeId_attempt_sequence_key"
    ON "AutomationWorkflowStep"("runId", "nodeId", "attempt", "sequence");
CREATE INDEX "AutomationWorkflowStep_runId_sequence_idx" ON "AutomationWorkflowStep"("runId", "sequence");
CREATE INDEX "AutomationWorkflowStep_businessId_nodeType_status_idx" ON "AutomationWorkflowStep"("businessId", "nodeType", "status");

CREATE UNIQUE INDEX "AutomationCredential_businessId_name_key" ON "AutomationCredential"("businessId", "name");
CREATE INDEX "AutomationCredential_businessId_workflowId_idx" ON "AutomationCredential"("businessId", "workflowId");

CREATE UNIQUE INDEX "FrontDeskAgent_businessId_agentKey_key" ON "FrontDeskAgent"("businessId", "agentKey");
CREATE INDEX "FrontDeskAgent_businessId_isEnabled_idx" ON "FrontDeskAgent"("businessId", "isEnabled");

CREATE UNIQUE INDEX "FrontDeskGraphCheckpoint_businessId_threadId_step_key" ON "FrontDeskGraphCheckpoint"("businessId", "threadId", "step");
CREATE INDEX "FrontDeskGraphCheckpoint_businessId_threadId_createdAt_idx" ON "FrontDeskGraphCheckpoint"("businessId", "threadId", "createdAt");
CREATE INDEX "FrontDeskGraphCheckpoint_businessId_status_idx" ON "FrontDeskGraphCheckpoint"("businessId", "status");

CREATE INDEX "IntegrationAuditEvent_businessId_createdAt_idx" ON "IntegrationAuditEvent"("businessId", "createdAt");
CREATE INDEX "IntegrationAuditEvent_businessId_source_action_idx" ON "IntegrationAuditEvent"("businessId", "source", "action");
CREATE INDEX "IntegrationAuditEvent_businessId_correlationId_idx" ON "IntegrationAuditEvent"("businessId", "correlationId");

CREATE UNIQUE INDEX "IntegrationEventRecord_eventId_direction_key" ON "IntegrationEventRecord"("eventId", "direction");
CREATE INDEX "IntegrationEventRecord_businessId_status_availableAt_idx" ON "IntegrationEventRecord"("businessId", "status", "availableAt");
CREATE INDEX "IntegrationEventRecord_eventType_createdAt_idx" ON "IntegrationEventRecord"("eventType", "createdAt");

-- ── Foreign keys (all cascade from Business: deleting a tenant removes its automation,
--    agent state and integration trail, and never leaves orphaned cross-tenant rows) ──
ALTER TABLE "AutomationWorkflow" ADD CONSTRAINT "AutomationWorkflow_businessId_fkey"
    FOREIGN KEY ("businessId") REFERENCES "Business"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "AutomationWorkflowTrigger" ADD CONSTRAINT "AutomationWorkflowTrigger_businessId_fkey"
    FOREIGN KEY ("businessId") REFERENCES "Business"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "AutomationWorkflowTrigger" ADD CONSTRAINT "AutomationWorkflowTrigger_workflowId_fkey"
    FOREIGN KEY ("workflowId") REFERENCES "AutomationWorkflow"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "AutomationWorkflowRun" ADD CONSTRAINT "AutomationWorkflowRun_businessId_fkey"
    FOREIGN KEY ("businessId") REFERENCES "Business"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "AutomationWorkflowRun" ADD CONSTRAINT "AutomationWorkflowRun_workflowId_fkey"
    FOREIGN KEY ("workflowId") REFERENCES "AutomationWorkflow"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "AutomationWorkflowStep" ADD CONSTRAINT "AutomationWorkflowStep_runId_fkey"
    FOREIGN KEY ("runId") REFERENCES "AutomationWorkflowRun"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "AutomationCredential" ADD CONSTRAINT "AutomationCredential_businessId_fkey"
    FOREIGN KEY ("businessId") REFERENCES "Business"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "AutomationCredential" ADD CONSTRAINT "AutomationCredential_workflowId_fkey"
    FOREIGN KEY ("workflowId") REFERENCES "AutomationWorkflow"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "FrontDeskAgent" ADD CONSTRAINT "FrontDeskAgent_businessId_fkey"
    FOREIGN KEY ("businessId") REFERENCES "Business"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "FrontDeskGraphCheckpoint" ADD CONSTRAINT "FrontDeskGraphCheckpoint_businessId_fkey"
    FOREIGN KEY ("businessId") REFERENCES "Business"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "IntegrationAuditEvent" ADD CONSTRAINT "IntegrationAuditEvent_businessId_fkey"
    FOREIGN KEY ("businessId") REFERENCES "Business"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "IntegrationEventRecord" ADD CONSTRAINT "IntegrationEventRecord_businessId_fkey"
    FOREIGN KEY ("businessId") REFERENCES "Business"("id") ON DELETE CASCADE ON UPDATE CASCADE;

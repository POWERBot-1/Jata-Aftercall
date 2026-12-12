-- JATA AFTERCALL — AI Business Front Desk Employee Upgrade (2026-12-11)
-- Strictly additive migration: five new tables for durable omnichannel conversations,
-- consent-aware cross-channel customer memory, durable scheduled follow-ups, and
-- evidence-based autonomous improvement proposals with safe rollback.
-- Zero alterations, drops, or renames on any pre-existing table.

CREATE TABLE "FrontDeskConversation" (
    "id" TEXT NOT NULL,
    "businessId" TEXT NOT NULL,
    "externalThreadId" TEXT NOT NULL,
    "channel" TEXT NOT NULL DEFAULT 'web_chat',
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "customerKey" TEXT,
    "customerName" TEXT,
    "customerPhone" TEXT,
    "preferredLanguage" TEXT NOT NULL DEFAULT 'en',
    "summary" TEXT,
    "escalationReason" TEXT,
    "assignedHumanId" TEXT,
    "handedOffAt" TIMESTAMP(3),
    "takenOverAt" TIMESTAMP(3),
    "resolvedAt" TIMESTAMP(3),
    "aiPausedForThread" BOOLEAN NOT NULL DEFAULT false,
    "activeProductId" TEXT,
    "activeProductName" TEXT,
    "lastIntent" TEXT,
    "preview" BOOLEAN NOT NULL DEFAULT false,
    "lastMessageAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "FrontDeskConversation_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "FrontDeskMessage" (
    "id" TEXT NOT NULL,
    "businessId" TEXT NOT NULL,
    "conversationId" TEXT NOT NULL,
    "role" TEXT NOT NULL,
    "channel" TEXT NOT NULL DEFAULT 'web_chat',
    "text" TEXT NOT NULL,
    "responseType" TEXT,
    "sourceUsed" TEXT,
    "confidence" TEXT,
    "toolsInvokedJson" TEXT,
    "externalMessageId" TEXT,
    "actorId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "FrontDeskMessage_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "FrontDeskCustomerMemory" (
    "id" TEXT NOT NULL,
    "businessId" TEXT NOT NULL,
    "customerKey" TEXT NOT NULL,
    "customerName" TEXT,
    "customerPhone" TEXT,
    "preferredLanguage" TEXT NOT NULL DEFAULT 'en',
    "consentStatus" TEXT NOT NULL DEFAULT 'TRANSACTIONAL_ONLY',
    "consentUpdatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "summary" TEXT,
    "preferencesJson" TEXT,
    "lastChannel" TEXT NOT NULL DEFAULT 'web_chat',
    "channelsSeenJson" TEXT NOT NULL DEFAULT '[]',
    "lastTopic" TEXT,
    "openFollowUpSummary" TEXT,
    "interactionCount" INTEGER NOT NULL DEFAULT 1,
    "lastInteractionAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "FrontDeskCustomerMemory_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "FrontDeskFollowUpTask" (
    "id" TEXT NOT NULL,
    "businessId" TEXT NOT NULL,
    "conversationId" TEXT,
    "customerKey" TEXT,
    "customerName" TEXT,
    "customerPhone" TEXT,
    "channel" TEXT NOT NULL DEFAULT 'web_chat',
    "purpose" TEXT NOT NULL,
    "messageDraft" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "scheduledFor" TIMESTAMP(3) NOT NULL,
    "consentVerified" BOOLEAN NOT NULL DEFAULT false,
    "authorizedBy" TEXT NOT NULL DEFAULT 'CUSTOMER_REQUEST',
    "idempotencyKey" TEXT NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "maxAttempts" INTEGER NOT NULL DEFAULT 3,
    "nextAttemptAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "leasedBy" TEXT,
    "leasedUntil" TIMESTAMP(3),
    "lastError" TEXT,
    "completedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "FrontDeskFollowUpTask_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "FrontDeskKnowledgeProposal" (
    "id" TEXT NOT NULL,
    "businessId" TEXT NOT NULL,
    "proposalType" TEXT NOT NULL DEFAULT 'KNOWLEDGE_GAP',
    "status" TEXT NOT NULL DEFAULT 'PENDING_REVIEW',
    "question" TEXT NOT NULL,
    "proposedAnswer" TEXT NOT NULL,
    "conflictField" TEXT,
    "conflictSourceTitle" TEXT,
    "evidenceJson" TEXT NOT NULL,
    "regressionPassed" BOOLEAN NOT NULL DEFAULT false,
    "regressionScore" INTEGER NOT NULL DEFAULT 0,
    "regressionReportJson" TEXT NOT NULL,
    "targetFaqId" TEXT,
    "previousAnswerSnapshot" TEXT,
    "approvedById" TEXT,
    "approvedAt" TIMESTAMP(3),
    "rolledBackById" TEXT,
    "rolledBackAt" TIMESTAMP(3),
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "FrontDeskKnowledgeProposal_pkey" PRIMARY KEY ("id")
);

-- Indexes & uniqueness constraints
CREATE UNIQUE INDEX "FrontDeskConversation_businessId_externalThreadId_key" ON "FrontDeskConversation"("businessId", "externalThreadId");
CREATE INDEX "FrontDeskConversation_businessId_status_lastMessageAt_idx" ON "FrontDeskConversation"("businessId", "status", "lastMessageAt");
CREATE INDEX "FrontDeskConversation_businessId_customerKey_idx" ON "FrontDeskConversation"("businessId", "customerKey");

CREATE UNIQUE INDEX "FrontDeskMessage_businessId_externalMessageId_key" ON "FrontDeskMessage"("businessId", "externalMessageId");
CREATE INDEX "FrontDeskMessage_conversationId_createdAt_idx" ON "FrontDeskMessage"("conversationId", "createdAt");
CREATE INDEX "FrontDeskMessage_businessId_createdAt_idx" ON "FrontDeskMessage"("businessId", "createdAt");

CREATE UNIQUE INDEX "FrontDeskCustomerMemory_businessId_customerKey_key" ON "FrontDeskCustomerMemory"("businessId", "customerKey");
CREATE INDEX "FrontDeskCustomerMemory_businessId_lastInteractionAt_idx" ON "FrontDeskCustomerMemory"("businessId", "lastInteractionAt");

CREATE UNIQUE INDEX "FrontDeskFollowUpTask_businessId_idempotencyKey_key" ON "FrontDeskFollowUpTask"("businessId", "idempotencyKey");
CREATE INDEX "FrontDeskFollowUpTask_businessId_status_scheduledFor_idx" ON "FrontDeskFollowUpTask"("businessId", "status", "scheduledFor");
CREATE INDEX "FrontDeskFollowUpTask_status_nextAttemptAt_idx" ON "FrontDeskFollowUpTask"("status", "nextAttemptAt");

CREATE INDEX "FrontDeskKnowledgeProposal_businessId_status_createdAt_idx" ON "FrontDeskKnowledgeProposal"("businessId", "status", "createdAt");

-- Foreign keys
ALTER TABLE "FrontDeskConversation" ADD CONSTRAINT "FrontDeskConversation_businessId_fkey" FOREIGN KEY ("businessId") REFERENCES "Business"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "FrontDeskMessage" ADD CONSTRAINT "FrontDeskMessage_businessId_fkey" FOREIGN KEY ("businessId") REFERENCES "Business"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "FrontDeskMessage" ADD CONSTRAINT "FrontDeskMessage_conversationId_fkey" FOREIGN KEY ("conversationId") REFERENCES "FrontDeskConversation"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "FrontDeskCustomerMemory" ADD CONSTRAINT "FrontDeskCustomerMemory_businessId_fkey" FOREIGN KEY ("businessId") REFERENCES "Business"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "FrontDeskFollowUpTask" ADD CONSTRAINT "FrontDeskFollowUpTask_businessId_fkey" FOREIGN KEY ("businessId") REFERENCES "Business"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "FrontDeskKnowledgeProposal" ADD CONSTRAINT "FrontDeskKnowledgeProposal_businessId_fkey" FOREIGN KEY ("businessId") REFERENCES "Business"("id") ON DELETE CASCADE ON UPDATE CASCADE;

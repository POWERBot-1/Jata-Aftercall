/**
 * JATA AFTERCALL — Unified Master Orchestration Architecture.
 *
 * Consolidates JATA's existing authoritative integration primitives (`lib/integration/*`),
 * Automation outbox (`lib/automation/producers.ts`), Website Studio (OpenPage),
 * AI Front Desk (Mastra + LangGraph + Memory + Follow-Ups + Omnichannel/Voice),
 * and Smart Customer Hub (Enquiries / Bookings) behind ONE central execution coordinator.
 *
 * Architectural invariants:
 *  - Never creates a parallel product or competing workflow engine; reuses `authorizeIntegrationAction`,
 *    `IdempotencyLedger`, `platformAudit`, `writeAuditEvent`, `producePlatformEvent`,
 *    `getBusinessBrain`, `handleAIFrontDeskTurnWithGraph`, `persistFrontDeskTurn`,
 *    `applyHumanHandoffAction`, `scheduleFollowUpTask`, and `drainFrontDeskFollowUps`.
 *  - Resolves tenant scope, actor role, authorization policy, and server-side commercial
 *    entitlements BEFORE dispatching any capability.
 *  - Prevents duplicate/conflicting executions via deterministic idempotency keys + durable
 *    database uniqueness constraints.
 *  - Fails closed on missing tenant scope, unauthorized actors, cross-tenant targets,
 *    or unentitled gated actions; never simulates unavailable external providers as active.
 *  - Writes redacted, tenant-scoped traceable audit records to BOTH `platformAudit` and
 *    durable PostgreSQL `AuditEvent` (`MASTER_ORCHESTRATION_*`).
 */

import prisma from "@/lib/db";
import { AUDIT_ACTIONS, writeAuditEvent } from "@/lib/audit";
import { getBusinessBrain } from "@/lib/ai-business-brain";
import { authorizeAIFrontDeskOperation, getAIFrontDeskPublication } from "@/lib/ai-publication";
import { producePlatformEvent } from "@/lib/automation/producers";
import { getInteractiveEntitlement } from "@/lib/experience/entitlement";
import {
  getFrontDeskChannelReadiness,
  processInboundMessagingTurn,
  processVoiceFrontDeskTurn,
} from "@/lib/frontdesk-channels/adapters";
import { handleAIFrontDeskTurnWithGraph } from "@/lib/frontdesk-graph/orchestratedTurn";
import {
  applyHumanHandoffAction,
  getCustomerMemory,
  getDurableConversation,
  listDurableConversations,
  normalizeCustomerKey,
  persistFrontDeskTurn,
} from "@/lib/frontdesk-memory/store";
import {
  drainFrontDeskFollowUps,
  listFollowUpTasks,
  scheduleFollowUpTask,
} from "@/lib/frontdesk-workflows/followUpEngine";
import { platformAudit, redactIntegrationMetadata } from "@/lib/integration/audit";
import {
  authorizeIntegrationAction,
  statusForIntegrationError,
  type IntegrationAction,
} from "@/lib/integration/authorization";
import {
  assertSameTenant,
  deriveIdempotencyKey,
  isTenantId,
  newCorrelationId,
  requireTenantScope,
  type JataActorRole,
  type JataProductSource,
  type TenantScope,
  type VerifiedEffect,
} from "@/lib/integration/contracts";
import { JATA_EVENT_TYPES } from "@/lib/integration/events";
import { IdempotencyLedger, isValidIdempotencyKey } from "@/lib/integration/idempotency";
import { getDefaultOpenPageSite, resolveOpenPagePublicConfig } from "@/lib/openpage/public-site";
import type { VoiceLanguage } from "@/lib/voice/types";
import {
  getChannelAdapter,
  isSupportedChannel,
  listChannelAdapterContracts,
  validateChannelInboundEnvelope,
  type ChannelInboundEventEnvelope,
  type SupportedChannel,
} from "./channelEnvelope";
import {
  channelCircuitBreakers,
  drainChannelWorkQueue,
  getChannelQueueStats,
  getChannelRetentionSummary,
  requeueDeadLetterItem,
  tenantChannelQuotas,
} from "./reliability";
import {
  dispatchChannelOutbound,
  getDeliveryReceiptSummary,
  reconcileChannelDeliveryReceipt,
  type OutboundSimulationTransport,
  type WhatsAppTemplateSpec,
} from "./outboundDispatch";

export const CORE_ORCHESTRATION_CAPABILITIES = [
  "website.enquiry_intake",
  "website.booking_intake",
  "website.publish_sync",
  "website.rollback_sync",
  "frontdesk.dispatch_turn",
  "frontdesk.escalate_handoff",
  "frontdesk.run_followups",
  "channel.ingest_inbound",
  "channel.dispatch_outbound",
  "channel.reconcile_receipt",
  "channel.drain_queue",
  "channel.requeue_dead_letter",
  "channel.voice_lifecycle",
] as const;

export type CoreOrchestrationCapability = (typeof CORE_ORCHESTRATION_CAPABILITIES)[number];
export type OrchestrationCapabilityName = CoreOrchestrationCapability | (string & {});

export type OrchestrationTaskOutcome =
  | "COMPLETED"
  | "ESCALATED_TO_HUMAN"
  | "RECOVERED_DEGRADED"
  | "DUPLICATE_SUPPRESSED"
  | "DENIED"
  | "FAILED";

export type OrchestrationTaskRequest<TPayload extends Record<string, unknown> = Record<string, unknown>> = {
  capability: OrchestrationCapabilityName;
  tenantId: string;
  actorId?: string | null;
  actorRole: JataActorRole;
  sourceProduct?: JataProductSource;
  correlationId?: string;
  idempotencyKey?: string;
  highRiskAuthorized?: boolean;
  payload: TPayload;
};

export type OrchestrationTaskResult<TData = Record<string, unknown>> = {
  ok: boolean;
  statusCode: number;
  taskId: string;
  correlationId: string;
  idempotencyKey: string;
  duplicate: boolean;
  capability: string;
  sourceProduct: JataProductSource;
  targetProduct: JataProductSource;
  outcome: OrchestrationTaskOutcome;
  escalatedToHuman: boolean;
  effects: VerifiedEffect<{ summary: string }>[];
  recoveryAction: string | null;
  data?: TData;
  error?: {
    code: string;
    message: string;
  };
};

export type OrchestrationCapabilityDescriptor = {
  name: string;
  sourceProduct: JataProductSource;
  targetProduct: JataProductSource;
  requiredAction: IntegrationAction;
  description: string;
  requiresWebsiteStudioEntitlement?: boolean;
  requiresFrontDeskEntitlement?: boolean;
};

export type OrchestrationExecutionContext = {
  scope: TenantScope;
  taskId: string;
  correlationId: string;
  idempotencyKey: string;
  highRiskAuthorized: boolean;
};

export type OrchestrationCapabilityExecutionResult = {
  ok: boolean;
  statusCode?: number;
  outcome: OrchestrationTaskOutcome;
  escalatedToHuman?: boolean;
  effects: VerifiedEffect<{ summary: string }>[];
  recoveryAction?: string | null;
  subjectType?: string | null;
  subjectId?: string | null;
  data?: Record<string, unknown>;
  error?: { code: string; message: string };
};

export type OrchestrationCapabilityHandler = {
  descriptor: OrchestrationCapabilityDescriptor;
  deriveDefaultIdempotencyKey?: (tenantId: string, payload: Record<string, unknown>) => string | null;
  execute: (
    ctx: OrchestrationExecutionContext,
    payload: Record<string, unknown>,
  ) => Promise<OrchestrationCapabilityExecutionResult>;
};

const ESCALATION_SIGNAL_PATTERN =
  /\b(human|manager|owner|agent|person|staff|call me|refund|complaint|angry|urgent|emergency|fraud|dispute|broken|damaged|missing order|wrong item|overcharged|cancel my|lawyer|report|speak to someone|talk to someone|ongea na mtu|meneja)\b/i;

function createLedger(): IdempotencyLedger {
  return new IdempotencyLedger({
    maxEntries: 4000,
    defaultTtlMs: 30 * 60 * 1000,
  });
}

let orchestrationLedger = createLedger();

const capabilityRegistry = new Map<string, OrchestrationCapabilityHandler>();

export function buildVerifiedEffect(
  tenantId: string,
  resource: string,
  resourceId: string,
  summary: string,
): VerifiedEffect<{ summary: string }> {
  return {
    verified: true,
    resource,
    resourceId,
    tenantId,
    occurredAt: new Date().toISOString(),
    data: { summary },
  };
}

/** Register a capability handler on the authoritative Master Orchestrator (extensibility seam). */
export function registerOrchestrationCapability(handler: OrchestrationCapabilityHandler): void {
  if (!handler?.descriptor?.name?.trim()) {
    throw new Error("Orchestration capability descriptor requires a non-empty name.");
  }
  capabilityRegistry.set(handler.descriptor.name.trim(), handler);
}

/** Return descriptors for all registered Master Orchestration capabilities. */
export function listRegisteredCapabilities(): OrchestrationCapabilityDescriptor[] {
  return Array.from(capabilityRegistry.values()).map((entry) => ({ ...entry.descriptor }));
}

/** Reset in-memory idempotency ledger (for deterministic unit/integration tests only). */
export function resetOrchestrationLedgerForTests(): void {
  orchestrationLedger = createLedger();
}

function detectEscalationNeed(text: string): { escalate: boolean; reason: string | null } {
  const clean = text.trim();
  if (!clean) return { escalate: false, reason: null };
  const match = clean.match(ESCALATION_SIGNAL_PATTERN);
  if (match) {
    return {
      escalate: true,
      reason: `Customer message triggered escalation policy ("${match[0]}")`,
    };
  }
  return { escalate: false, reason: null };
}

async function recordOrchestrationAudit(params: {
  tenantId: string;
  actorId: string | null;
  actorRole: JataActorRole;
  sourceProduct: JataProductSource;
  targetProduct: JataProductSource;
  capability: string;
  outcome: OrchestrationTaskOutcome;
  correlationId: string;
  idempotencyKey: string;
  subjectType?: string | null;
  subjectId?: string | null;
  escalatedToHuman?: boolean;
  effects?: VerifiedEffect<{ summary: string }>[];
  recoveryAction?: string | null;
  errorCode?: string | null;
  durationMs: number;
  extra?: Record<string, unknown>;
}): Promise<void> {
  const auditOutcome =
    params.outcome === "DENIED"
      ? "DENIED"
      : params.outcome === "FAILED"
        ? "FAILURE"
        : params.outcome === "DUPLICATE_SUPPRESSED"
          ? "SKIPPED"
          : "SUCCESS";

  const metadata = redactIntegrationMetadata({
    businessId: params.tenantId,
    tenantId: params.tenantId,
    capability: params.capability,
    sourceProduct: params.sourceProduct,
    targetProduct: params.targetProduct,
    outcome: params.outcome,
    correlationId: params.correlationId,
    idempotencyKey: params.idempotencyKey,
    escalatedToHuman: Boolean(params.escalatedToHuman),
    recoveryAction: params.recoveryAction ?? null,
    errorCode: params.errorCode ?? null,
    effects: (params.effects ?? []).slice(0, 12),
    durationMs: params.durationMs,
    ...(params.extra ?? {}),
  }) as Record<string, unknown>;

  platformAudit.record({
    source: params.sourceProduct,
    action: `orchestration.${params.capability}`,
    outcome: auditOutcome,
    tenantId: params.tenantId,
    actorRole: params.actorRole,
    actorId: params.actorId,
    correlationId: params.correlationId,
    subjectType: params.subjectType ?? "Business",
    subjectId: params.subjectId ?? params.tenantId,
    durationMs: params.durationMs,
    metadata,
  });

  const durableAction =
    params.outcome === "DENIED"
      ? (AUDIT_ACTIONS?.MASTER_ORCHESTRATION_DENIED ?? "MASTER_ORCHESTRATION_DENIED")
      : params.outcome === "RECOVERED_DEGRADED"
        ? (AUDIT_ACTIONS?.MASTER_ORCHESTRATION_RECOVERED ?? "MASTER_ORCHESTRATION_RECOVERED")
        : (AUDIT_ACTIONS?.MASTER_ORCHESTRATION_EXECUTED ?? "MASTER_ORCHESTRATION_EXECUTED");

  if (typeof writeAuditEvent === "function") {
    await writeAuditEvent({
      actorId: params.actorId,
      action: durableAction,
      targetType: params.subjectType ?? "Business",
      targetId: params.subjectId ?? params.tenantId,
      metadata,
    }).catch(() => false);
  }
}

// ============================================================================
// CORE CAPABILITY 1: website.enquiry_intake (Website Studio -> AI Front Desk)
// ============================================================================
registerOrchestrationCapability({
  descriptor: {
    name: "website.enquiry_intake",
    sourceProduct: "website_studio",
    targetProduct: "ai_front_desk",
    requiredAction: "frontdesk.converse",
    description:
      "Routes a committed Website Studio / public page enquiry into tenant-isolated AI Front Desk memory, grounded triage, optional follow-up scheduling, human escalation, and durable outbox events.",
  },
  deriveDefaultIdempotencyKey: (tenantId, payload) => {
    const enquiryId = typeof payload.enquiryId === "string" ? payload.enquiryId.trim() : "";
    return enquiryId ? deriveIdempotencyKey(["orch", "website.enquiry_intake", tenantId, enquiryId]) : null;
  },
  execute: async (ctx, payload) => {
    const enquiryId = typeof payload.enquiryId === "string" ? payload.enquiryId.trim() : "";
    const customerName = typeof payload.customerName === "string" ? payload.customerName.trim().slice(0, 80) : "Website Visitor";
    const contactMethod = typeof payload.contactMethod === "string" ? payload.contactMethod.trim().slice(0, 24) : "EMAIL";
    const contactValue = typeof payload.contactValue === "string" ? payload.contactValue.trim().slice(0, 120) : "";
    const customerPhone =
      typeof payload.customerPhone === "string" && payload.customerPhone.trim()
        ? payload.customerPhone.trim().slice(0, 30)
        : contactMethod === "PHONE" || contactMethod === "WHATSAPP"
          ? contactValue.slice(0, 30)
          : null;
    const subject = typeof payload.subject === "string" && payload.subject.trim() ? payload.subject.trim().slice(0, 120) : null;
    const message = typeof payload.message === "string" ? payload.message.trim().slice(0, 1000) : "";
    const reference = typeof payload.reference === "string" ? payload.reference.trim().slice(0, 64) : enquiryId;
    const websiteSlug = typeof payload.websiteSlug === "string" ? payload.websiteSlug.trim().slice(0, 80) : null;

    if (!enquiryId || !message) {
      return {
        ok: false,
        statusCode: 422,
        outcome: "FAILED",
        effects: [],
        error: { code: "VALIDATION_FAILED", message: "enquiryId and message are required for website.enquiry_intake." },
      };
    }

    const enquiryRow = await prisma.customerEnquiry
      ?.findUnique?.({
        where: { id: enquiryId },
        select: { id: true, businessId: true, reference: true },
      })
      .catch(() => null);
    if (enquiryRow) {
      assertSameTenant(ctx.scope, enquiryRow.businessId, "CustomerEnquiry");
    }

    const effects: VerifiedEffect<{ summary: string }>[] = [];
    const threadId = `web_enq_${enquiryId.replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 48)}`;
    const combinedText = subject ? `[Website Enquiry: ${subject}] ${message}` : `[Website Enquiry] ${message}`;
    const escalationCheck = detectEscalationNeed(combinedText);

    const outbox = await producePlatformEvent({
      tenantId: ctx.scope.tenantId,
      source: "website_studio",
      type: JATA_EVENT_TYPES.enquiryCreated,
      subjectKind: "CustomerEnquiry",
      subjectId: enquiryId,
      correlationId: ctx.correlationId,
      data: {
        origin: "website_studio",
        hasPhone: Boolean(customerPhone),
        escalatedPolicySignal: escalationCheck.escalate,
      },
    }).catch(() => ({ ok: false as const, code: "OUTBOX_ERROR", message: "outbox unavailable" }));
    if (outbox.ok) {
      effects.push(
        buildVerifiedEffect(
          ctx.scope.tenantId,
          "event.emitted",
          outbox.eventId,
          `Emitted ${JATA_EVENT_TYPES.enquiryCreated} (${outbox.duplicate ? "idempotent replay" : "queued"})`,
        ),
      );
    }

    const publication = await getAIFrontDeskPublication(ctx.scope.tenantId).catch(() => ({
      entitled: false,
      publiclyOperational: false,
      state: "NOT_ENTITLED",
      reason: "AI Front Desk entitlement unavailable.",
    }));

    let conversationId: string = threadId;
    let assistantReply: string | null = null;
    let escalatedToHuman = escalationCheck.escalate;
    let escalationReason = escalationCheck.reason;
    let followUpTaskId: string | null = null;
    let recoveryAction: string | null = null;
    let mode: "AI_TRIAGED" | "HUMAN_QUEUE_UNENTITLED" | "HUMAN_ESCALATED" | "RECOVERED_HUMAN_QUEUE" = "AI_TRIAGED";

    if (publication.publiclyOperational) {
      try {
        const turn = await handleAIFrontDeskTurnWithGraph({
          businessId: ctx.scope.tenantId,
          message: combinedText,
          conversationId: threadId,
          channel: "web_chat",
          preview: false,
          customerName,
          customerPhone,
          externalMessageId: `enq_${enquiryId}`,
        });
        conversationId = turn.conversationId;
        assistantReply = turn.reply;
        if (turn.escalatedToHuman) {
          escalatedToHuman = true;
          escalationReason = escalationReason || "AI Front Desk requested human follow-up for this website enquiry.";
        }
        effects.push(
          buildVerifiedEffect(
            ctx.scope.tenantId,
            "frontdesk.conversation_triaged",
            turn.conversationId,
            `AI Front Desk processed website enquiry (${turn.responseType})`,
          ),
        );

        if (escalatedToHuman) {
          mode = "HUMAN_ESCALATED";
          await persistFrontDeskTurn({
            businessId: ctx.scope.tenantId,
            externalThreadId: threadId,
            channel: "web_chat",
            customerMessage: combinedText,
            assistantReply: turn.reply,
            responseType: "ACTION_REQUIRED",
            sourceUsed: turn.diagnostics?.sourceUsed ?? "fallback",
            confidence: turn.diagnostics?.confidence ?? "medium",
            toolsInvoked: turn.diagnostics?.toolsInvoked ?? [],
            escalatedToHuman: true,
            escalationReason: escalationReason || "Website enquiry requires human team review.",
            conversationStatus: "WAITING_FOR_HUMAN",
            customerName,
            customerPhone,
            lastIntent: "website_enquiry_escalation",
            externalMessageId: `enq_esc_${enquiryId}`,
            preview: false,
          });
          const handoffEvent = await producePlatformEvent({
            tenantId: ctx.scope.tenantId,
            source: "ai_front_desk",
            type: JATA_EVENT_TYPES.conversationHandoff,
            subjectKind: "Conversation",
            subjectId: threadId,
            correlationId: ctx.correlationId,
            data: { origin: "website_enquiry", enquiryId },
          }).catch(() => ({ ok: false as const, code: "HANDOFF_EVENT_ERR", message: "" }));
          if (handoffEvent.ok) {
            effects.push(
              buildVerifiedEffect(
                ctx.scope.tenantId,
                "frontdesk.handoff_escalated",
                threadId,
                escalationReason || "Escalated website enquiry to human queue.",
              ),
            );
          }
        }
      } catch {
        escalatedToHuman = true;
        mode = "RECOVERED_HUMAN_QUEUE";
        recoveryAction = "AI_TURN_FAILED_QUEUED_FOR_HUMAN_REVIEW";
        escalationReason = "Automated AI Front Desk triage encountered a temporary error; queued safely for human follow-up.";
        assistantReply = "Thank you for contacting us. Our team has received your enquiry and will follow up directly.";
        await Promise.resolve(
          persistFrontDeskTurn({
            businessId: ctx.scope.tenantId,
            externalThreadId: threadId,
            channel: "web_chat",
            customerMessage: combinedText,
            assistantReply,
            responseType: "ACTION_REQUIRED",
            sourceUsed: "fallback",
            confidence: "low",
            toolsInvoked: [],
            escalatedToHuman: true,
            escalationReason,
            conversationStatus: "WAITING_FOR_HUMAN",
            customerName,
            customerPhone,
            lastIntent: "website_enquiry_recovery",
            externalMessageId: `enq_rec_${enquiryId}`,
            preview: false,
          }),
        ).catch(() => null);
        effects.push(
          buildVerifiedEffect(
            ctx.scope.tenantId,
            "frontdesk.recovery_queued",
            threadId,
            "Recovered failed AI turn by preserving durable human-review thread.",
          ),
        );
      }
    } else {
      escalatedToHuman = true;
      mode = "HUMAN_QUEUE_UNENTITLED";
      escalationReason = "Website enquiry received while AI Front Desk is inactive; queued for human team response.";
      assistantReply = null;
      await Promise.resolve(
        persistFrontDeskTurn({
          businessId: ctx.scope.tenantId,
          externalThreadId: threadId,
          channel: "web_chat",
          customerMessage: combinedText,
          assistantReply: "",
          responseType: "ACTION_REQUIRED",
          sourceUsed: "fallback",
          confidence: "low",
          toolsInvoked: [],
          escalatedToHuman: true,
          escalationReason,
          conversationStatus: "WAITING_FOR_HUMAN",
          customerName,
          customerPhone,
          lastIntent: "website_enquiry_human_queue",
          externalMessageId: `enq_hq_${enquiryId}`,
          preview: false,
        }),
      ).catch(() => null);
      effects.push(
        buildVerifiedEffect(
          ctx.scope.tenantId,
          "frontdesk.human_queue_recorded",
          threadId,
          "Recorded website enquiry in human operations queue (AI Front Desk not publicly operational).",
        ),
      );
    }

    if (customerPhone && publication.publiclyOperational) {
      const customerKey = normalizeCustomerKey(customerPhone);
      const memory = customerKey ? await getCustomerMemory(ctx.scope.tenantId, customerKey) : null;
      if (!memory || memory.consentStatus !== "REVOKED") {
        const durableConv = await getDurableConversation(ctx.scope.tenantId, threadId);
        const followUp = await scheduleFollowUpTask({
          businessId: ctx.scope.tenantId,
          conversationId: durableConv?.id ?? null,
          customerName,
          customerPhone,
          channel: contactMethod === "WHATSAPP" ? "whatsapp" : contactMethod === "SMS" ? "sms" : "web_chat",
          purpose: `Website enquiry follow-up (${reference || enquiryId})`,
          messageDraft: `Hi ${customerName}, following up on your enquiry (${reference || enquiryId}) regarding ${subject || "your message"}. Let us know how we can assist further.`,
          scheduledFor: new Date(Date.now() + 2 * 60 * 60 * 1000),
          consentVerified: true,
          authorizedBy: "CUSTOMER_REQUEST",
          idempotencyKey: `enq_fu_${enquiryId.slice(0, 48)}`,
        }).catch(() => ({ ok: false as const }));
        if (followUp.ok && followUp.task) {
          followUpTaskId = followUp.task.id;
          effects.push(
            buildVerifiedEffect(
              ctx.scope.tenantId,
              "frontdesk.followup_scheduled",
              followUp.task.id,
              `Scheduled follow-up (${followUp.idempotent ? "existing" : "new"})`,
            ),
          );
        }
      }
    }

    const outcome: OrchestrationTaskOutcome = recoveryAction
      ? "RECOVERED_DEGRADED"
      : escalatedToHuman
        ? "ESCALATED_TO_HUMAN"
        : "COMPLETED";

    return {
      ok: true,
      statusCode: 200,
      outcome,
      escalatedToHuman,
      effects,
      recoveryAction,
      subjectType: "CustomerEnquiry",
      subjectId: enquiryId,
      data: {
        enquiryId,
        reference,
        websiteSlug,
        conversationId,
        mode,
        aiFrontDeskOperational: publication.publiclyOperational,
        assistantReply,
        escalatedToHuman,
        escalationReason,
        followUpTaskId,
      },
    };
  },
});

// ============================================================================
// CORE CAPABILITY 2: website.booking_intake (Website Studio -> AI Front Desk)
// ============================================================================
registerOrchestrationCapability({
  descriptor: {
    name: "website.booking_intake",
    sourceProduct: "website_studio",
    targetProduct: "ai_front_desk",
    requiredAction: "frontdesk.converse",
    description:
      "Routes a committed Website Studio / storefront booking into AI Front Desk customer memory, grounded confirmation/triage, appointment follow-up tasking, human escalation when deposit/custom review is needed, and durable outbox events.",
  },
  deriveDefaultIdempotencyKey: (tenantId, payload) => {
    const bookingId = typeof payload.bookingId === "string" ? payload.bookingId.trim() : "";
    return bookingId ? deriveIdempotencyKey(["orch", "website.booking_intake", tenantId, bookingId]) : null;
  },
  execute: async (ctx, payload) => {
    const bookingId = typeof payload.bookingId === "string" ? payload.bookingId.trim() : "";
    const serviceName = typeof payload.serviceName === "string" ? payload.serviceName.trim().slice(0, 120) : "Appointment";
    const customerName = typeof payload.customerName === "string" ? payload.customerName.trim().slice(0, 80) : "Customer";
    const customerPhone = typeof payload.customerPhone === "string" ? payload.customerPhone.trim().slice(0, 30) : null;
    const startAtIso = typeof payload.startAt === "string" ? payload.startAt : new Date().toISOString();
    const depositKES = Number(payload.depositKES ?? 0) || 0;
    const notes = typeof payload.notes === "string" ? payload.notes.trim().slice(0, 400) : "";

    if (!bookingId) {
      return {
        ok: false,
        statusCode: 422,
        outcome: "FAILED",
        effects: [],
        error: { code: "VALIDATION_FAILED", message: "bookingId is required for website.booking_intake." },
      };
    }

    const bookingRow = await prisma.booking
      ?.findUnique?.({
        where: { id: bookingId },
        select: { id: true, businessId: true, status: true },
      })
      .catch(() => null);
    if (bookingRow) {
      assertSameTenant(ctx.scope, bookingRow.businessId, "Booking");
    }

    const effects: VerifiedEffect<{ summary: string }>[] = [];
    const threadId = `web_book_${bookingId.replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 48)}`;
    const noteCheck = detectEscalationNeed(notes);
    const requiresHumanReview = noteCheck.escalate || depositKES > 0;

    const outbox = await producePlatformEvent({
      tenantId: ctx.scope.tenantId,
      source: "website_studio",
      type: JATA_EVENT_TYPES.bookingRequested,
      subjectKind: "Booking",
      subjectId: bookingId,
      correlationId: ctx.correlationId,
      data: {
        origin: "website_studio",
        depositRequired: depositKES > 0,
      },
    }).catch(() => ({ ok: false as const, code: "OUTBOX_ERROR", message: "" }));
    if (outbox.ok) {
      effects.push(
        buildVerifiedEffect(
          ctx.scope.tenantId,
          "event.emitted",
          outbox.eventId,
          `Emitted ${JATA_EVENT_TYPES.bookingRequested}`,
        ),
      );
    }

    const publication = await getAIFrontDeskPublication(ctx.scope.tenantId).catch(() => ({
      entitled: false,
      publiclyOperational: false,
      state: "NOT_ENTITLED",
    }));

    const intakeMessage = `[Website Booking] ${customerName} booked ${serviceName} for ${startAtIso}${notes ? ` — Notes: ${notes}` : ""}`;
    let assistantReply: string | null = null;
    let escalatedToHuman = requiresHumanReview || !publication.publiclyOperational;
    let escalationReason = noteCheck.reason || (depositKES > 0 ? "Booking requires deposit confirmation review." : null);
    let followUpTaskId: string | null = null;
    let recoveryAction: string | null = null;

    if (publication.publiclyOperational) {
      try {
        const turn = await handleAIFrontDeskTurnWithGraph({
          businessId: ctx.scope.tenantId,
          message: intakeMessage,
          conversationId: threadId,
          channel: "web_chat",
          preview: false,
          customerName,
          customerPhone,
          externalMessageId: `book_${bookingId}`,
        });
        assistantReply = turn.reply;
        if (turn.escalatedToHuman) {
          escalatedToHuman = true;
          escalationReason = escalationReason || "AI Front Desk flagged booking for human confirmation.";
        }
        effects.push(
          buildVerifiedEffect(
            ctx.scope.tenantId,
            "frontdesk.booking_synced",
            turn.conversationId,
            `Synced booking into AI Front Desk thread (${turn.conversationId})`,
          ),
        );
      } catch {
        escalatedToHuman = true;
        recoveryAction = "BOOKING_AI_SYNC_DEGRADED_QUEUED_FOR_HUMAN";
        escalationReason = "Booking committed; AI confirmation degraded and queued for human team.";
        await Promise.resolve(
          persistFrontDeskTurn({
            businessId: ctx.scope.tenantId,
            externalThreadId: threadId,
            channel: "web_chat",
            customerMessage: intakeMessage,
            assistantReply: "Your booking request has been recorded for our team to confirm.",
            responseType: "ACTION_REQUIRED",
            sourceUsed: "fallback",
            confidence: "low",
            toolsInvoked: [],
            escalatedToHuman: true,
            escalationReason,
            conversationStatus: "WAITING_FOR_HUMAN",
            customerName,
            customerPhone,
            lastIntent: "website_booking_recovery",
            externalMessageId: `book_rec_${bookingId}`,
            preview: false,
          }),
        ).catch(() => null);
      }
    } else {
      escalationReason = escalationReason || "AI Front Desk inactive; booking logged in human operations queue.";
      await Promise.resolve(
        persistFrontDeskTurn({
          businessId: ctx.scope.tenantId,
          externalThreadId: threadId,
          channel: "web_chat",
          customerMessage: intakeMessage,
          assistantReply: "",
          responseType: "ACTION_REQUIRED",
          sourceUsed: "fallback",
          confidence: "low",
          toolsInvoked: [],
          escalatedToHuman: true,
          escalationReason,
          conversationStatus: "WAITING_FOR_HUMAN",
          customerName,
          customerPhone,
          lastIntent: "website_booking_human_queue",
          externalMessageId: `book_hq_${bookingId}`,
          preview: false,
        }),
      ).catch(() => null);
      effects.push(
        buildVerifiedEffect(
          ctx.scope.tenantId,
          "frontdesk.human_queue_recorded",
          threadId,
          "Recorded booking in human operations queue.",
        ),
      );
    }

    if (customerPhone && publication.publiclyOperational) {
      const durableConv = await getDurableConversation(ctx.scope.tenantId, threadId);
      const startDate = new Date(startAtIso);
      const reminderAt = Number.isNaN(startDate.getTime())
        ? new Date(Date.now() + 2 * 60 * 60 * 1000)
        : new Date(Math.max(Date.now() + 15 * 60 * 1000, startDate.getTime() - 2 * 60 * 60 * 1000));
      const followUp = await scheduleFollowUpTask({
        businessId: ctx.scope.tenantId,
        conversationId: durableConv?.id ?? null,
        customerName,
        customerPhone,
        channel: "web_chat",
        purpose: `Booking reminder: ${serviceName}`,
        messageDraft: `Hi ${customerName}, reminder for your ${serviceName} booking (${bookingId}). Reply here if you need to reschedule.`,
        scheduledFor: reminderAt,
        consentVerified: true,
        authorizedBy: "CUSTOMER_REQUEST",
        idempotencyKey: `book_fu_${bookingId.slice(0, 48)}`,
      }).catch(() => ({ ok: false as const }));
      if (followUp.ok && followUp.task) {
        followUpTaskId = followUp.task.id;
        effects.push(
          buildVerifiedEffect(
            ctx.scope.tenantId,
            "frontdesk.followup_scheduled",
            followUp.task.id,
            `Scheduled booking reminder (${followUp.idempotent ? "existing" : "new"})`,
          ),
        );
      }
    }

    const outcome: OrchestrationTaskOutcome = recoveryAction
      ? "RECOVERED_DEGRADED"
      : escalatedToHuman
        ? "ESCALATED_TO_HUMAN"
        : "COMPLETED";

    return {
      ok: true,
      statusCode: 200,
      outcome,
      escalatedToHuman,
      effects,
      recoveryAction,
      subjectType: "Booking",
      subjectId: bookingId,
      data: {
        bookingId,
        serviceName,
        conversationId: threadId,
        aiFrontDeskOperational: publication.publiclyOperational,
        assistantReply,
        escalatedToHuman,
        escalationReason,
        followUpTaskId,
      },
    };
  },
});

// ============================================================================
// CORE CAPABILITY 3 & 4: website.publish_sync & website.rollback_sync
// ============================================================================
async function syncWebsitePublicationState(
  ctx: OrchestrationExecutionContext,
  payload: Record<string, unknown>,
  mode: "publish" | "rollback",
): Promise<OrchestrationCapabilityExecutionResult> {
  const websiteId = typeof payload.websiteId === "string" ? payload.websiteId.trim() : "";
  const publishedVersion = Number(payload.publishedVersion ?? 0);
  const slug = typeof payload.slug === "string" ? payload.slug.trim() : "";
  if (!websiteId) {
    return {
      ok: false,
      statusCode: 422,
      outcome: "FAILED",
      effects: [],
      error: { code: "VALIDATION_FAILED", message: "websiteId is required." },
    };
  }

  const site = await prisma.studioWebsite
    ?.findUnique?.({
      where: { id: websiteId },
      select: { id: true, businessId: true, name: true, slug: true, status: true },
    })
    .catch(() => null);
  if (site) {
    assertSameTenant(ctx.scope, site.businessId, "StudioWebsite");
  }

  const eventType = mode === "publish" ? JATA_EVENT_TYPES.websitePublished : JATA_EVENT_TYPES.websiteReverted;
  const effects: VerifiedEffect<{ summary: string }>[] = [];

  const outbox = await producePlatformEvent({
    tenantId: ctx.scope.tenantId,
    source: "website_studio",
    type: eventType,
    subjectKind: "StudioWebsite",
    subjectId: `${websiteId}:v${publishedVersion || 1}`,
    correlationId: ctx.correlationId,
    data: {
      websiteId,
      publishedVersion: publishedVersion || 1,
      mode,
    },
  }).catch(() => ({ ok: false as const, code: "OUTBOX_ERROR", message: "" }));

  if (outbox.ok) {
    effects.push(
      buildVerifiedEffect(
        ctx.scope.tenantId,
        "event.emitted",
        outbox.eventId,
        `Emitted ${eventType} for Website Studio v${publishedVersion || 1}`,
      ),
    );
  }

  const brain = await getBusinessBrain(ctx.scope.tenantId).catch(() => null);
  const syncedPages = brain?.publishedWebsite?.pages?.length ?? 0;
  effects.push(
    buildVerifiedEffect(
      ctx.scope.tenantId,
      "business_brain.website_synced",
      websiteId,
      `Business Brain website context refreshed (${syncedPages} published pages)`,
    ),
  );

  return {
    ok: true,
    statusCode: 200,
    outcome: "COMPLETED",
    escalatedToHuman: false,
    effects,
    subjectType: "StudioWebsite",
    subjectId: websiteId,
    data: {
      websiteId,
      slug: site?.slug ?? slug,
      publishedVersion,
      eventType,
      syncedPages,
      publicUrl: brain?.publishedWebsite?.publicUrl ?? null,
    },
  };
}

registerOrchestrationCapability({
  descriptor: {
    name: "website.publish_sync",
    sourceProduct: "website_studio",
    targetProduct: "ai_front_desk",
    requiredAction: "studio.publish",
    requiresWebsiteStudioEntitlement: true,
    description:
      "Emits verified website.published outbox event and refreshes shared Business Brain context for AI Front Desk after Website Studio publication.",
  },
  deriveDefaultIdempotencyKey: (tenantId, payload) => {
    const websiteId = typeof payload.websiteId === "string" ? payload.websiteId.trim() : "";
    const version = String(Number(payload.publishedVersion ?? 0));
    return websiteId ? deriveIdempotencyKey(["orch", "website.publish_sync", tenantId, websiteId, version]) : null;
  },
  execute: (ctx, payload) => syncWebsitePublicationState(ctx, payload, "publish"),
});

registerOrchestrationCapability({
  descriptor: {
    name: "website.rollback_sync",
    sourceProduct: "website_studio",
    targetProduct: "ai_front_desk",
    requiredAction: "studio.revert",
    requiresWebsiteStudioEntitlement: true,
    description:
      "Emits verified website.reverted outbox event and refreshes shared Business Brain context after Website Studio publication rollback.",
  },
  deriveDefaultIdempotencyKey: (tenantId, payload) => {
    const websiteId = typeof payload.websiteId === "string" ? payload.websiteId.trim() : "";
    const version = String(Number(payload.publishedVersion ?? 0));
    return websiteId ? deriveIdempotencyKey(["orch", "website.rollback_sync", tenantId, websiteId, version]) : null;
  },
  execute: (ctx, payload) => syncWebsitePublicationState(ctx, payload, "rollback"),
});

// ============================================================================
// CORE CAPABILITY 5: frontdesk.dispatch_turn (Omnichannel + Voice Router)
// ============================================================================
registerOrchestrationCapability({
  descriptor: {
    name: "frontdesk.dispatch_turn",
    sourceProduct: "ai_front_desk",
    targetProduct: "ai_front_desk",
    requiredAction: "frontdesk.converse",
    description:
      "Routes a customer or owner-preview turn across web_chat, whatsapp, sms, or voice through JATA's authoritative entitlement, graph, memory, and handoff controls.",
  },
  execute: async (ctx, payload) => {
    const channel = typeof payload.channel === "string" ? payload.channel.trim().toLowerCase() : "web_chat";
    const message = typeof payload.message === "string" ? payload.message.trim() : "";
    const preview = Boolean(payload.preview);
    const customerName = typeof payload.customerName === "string" ? payload.customerName.trim().slice(0, 80) : null;
    const customerPhone = typeof payload.customerPhone === "string" ? payload.customerPhone.trim().slice(0, 30) : null;
    const conversationId =
      typeof payload.conversationId === "string" && payload.conversationId.trim()
        ? payload.conversationId.trim().slice(0, 80)
        : undefined;

    if (!message) {
      return {
        ok: false,
        statusCode: 422,
        outcome: "FAILED",
        effects: [],
        error: { code: "VALIDATION_FAILED", message: "message is required for frontdesk.dispatch_turn." },
      };
    }

    if (channel === "voice") {
      const voiceRes = await processVoiceFrontDeskTurn({
        businessId: ctx.scope.tenantId,
        callId: conversationId || `call_${ctx.taskId}`,
        callerPhone: customerPhone,
        transcript: message,
        language: (payload.language === "sw" ? "sw" : "en") as VoiceLanguage,
        turnIndex: Number(payload.turnIndex ?? 0) || 0,
        allowSimulationPreview: preview,
      });
      if (!voiceRes.ok) {
        return {
          ok: false,
          statusCode: voiceRes.statusCode,
          outcome: "DENIED",
          effects: [],
          error: { code: voiceRes.code || "VOICE_DENIED", message: voiceRes.error || "Voice turn denied." },
        };
      }
      return {
        ok: true,
        statusCode: 200,
        outcome: voiceRes.transferRequired ? "ESCALATED_TO_HUMAN" : "COMPLETED",
        escalatedToHuman: Boolean(voiceRes.transferRequired),
        effects: [
          buildVerifiedEffect(
            ctx.scope.tenantId,
            "frontdesk.voice_turn_completed",
            voiceRes.conversationId || ctx.taskId,
            `Voice turn processed (${voiceRes.intent}, language=${voiceRes.language})`,
          ),
        ],
        subjectType: "FrontDeskConversation",
        subjectId: voiceRes.conversationId ?? null,
        data: voiceRes as unknown as Record<string, unknown>,
      };
    }

    if (channel === "whatsapp" || channel === "sms") {
      if (!customerPhone) {
        return {
          ok: false,
          statusCode: 422,
          outcome: "FAILED",
          effects: [],
          error: { code: "VALIDATION_FAILED", message: "customerPhone is required for whatsapp/sms channel turns." },
        };
      }
      const chRes = await processInboundMessagingTurn({
        businessId: ctx.scope.tenantId,
        channel,
        fromPhone: customerPhone,
        customerName,
        text: message,
        externalMessageId: typeof payload.externalMessageId === "string" ? payload.externalMessageId : null,
      });
      if (!chRes.ok) {
        return {
          ok: false,
          statusCode: chRes.statusCode,
          outcome: "DENIED",
          effects: [],
          error: { code: chRes.code || "CHANNEL_DENIED", message: chRes.error || "Channel turn denied." },
        };
      }
      return {
        ok: true,
        statusCode: 200,
        outcome: chRes.duplicate ? "DUPLICATE_SUPPRESSED" : chRes.escalatedToHuman ? "ESCALATED_TO_HUMAN" : "COMPLETED",
        escalatedToHuman: Boolean(chRes.escalatedToHuman),
        effects: [
          buildVerifiedEffect(
            ctx.scope.tenantId,
            `frontdesk.${channel}_turn`,
            chRes.conversationId || ctx.taskId,
            `${channel.toUpperCase()} turn processed (transport=${chRes.transportStatus})`,
          ),
        ],
        subjectType: "FrontDeskConversation",
        subjectId: chRes.conversationId ?? null,
        data: chRes as unknown as Record<string, unknown>,
      };
    }

    const auth = await authorizeAIFrontDeskOperation({
      businessId: ctx.scope.tenantId,
      preview,
    });
    if (!auth.allowed) {
      return {
        ok: false,
        statusCode: 402,
        outcome: "DENIED",
        effects: [],
        error: { code: auth.code, message: auth.reason },
      };
    }

    const turn = await handleAIFrontDeskTurnWithGraph({
      businessId: ctx.scope.tenantId,
      message,
      conversationId,
      channel: "web_chat",
      preview,
      customerName,
      customerPhone,
      externalMessageId: typeof payload.externalMessageId === "string" ? payload.externalMessageId : null,
    });

    return {
      ok: true,
      statusCode: 200,
      outcome: turn.escalatedToHuman ? "ESCALATED_TO_HUMAN" : "COMPLETED",
      escalatedToHuman: turn.escalatedToHuman,
      effects: [
        buildVerifiedEffect(
          ctx.scope.tenantId,
          "frontdesk.web_turn_completed",
          turn.conversationId,
          `Web chat turn processed (${turn.responseType})`,
        ),
      ],
      subjectType: "FrontDeskConversation",
      subjectId: turn.conversationId,
      data: {
        conversationId: turn.conversationId,
        reply: turn.reply,
        responseType: turn.responseType,
        escalatedToHuman: turn.escalatedToHuman,
        suggestedActions: turn.suggestedActions,
        diagnostics: turn.diagnostics,
        graphDiagnostics: turn.graphDiagnostics,
      },
    };
  },
});

// ============================================================================
// CORE CAPABILITY 6: frontdesk.escalate_handoff (Human Takeover & Recovery)
// ============================================================================
registerOrchestrationCapability({
  descriptor: {
    name: "frontdesk.escalate_handoff",
    sourceProduct: "ai_front_desk",
    targetProduct: "ai_front_desk",
    requiredAction: "frontdesk.handoff",
    description:
      "Executes tenant-scoped human handoff lifecycle actions (takeover, reply, resolve, return_to_ai) with durable audit trail and outbox event emission.",
  },
  execute: async (ctx, payload) => {
    const conversationId = typeof payload.conversationId === "string" ? payload.conversationId.trim() : "";
    const action = typeof payload.action === "string" ? payload.action.trim() : "";
    const validActions = new Set(["takeover", "reply", "resolve", "return_to_ai"]);
    if (!conversationId || !validActions.has(action)) {
      return {
        ok: false,
        statusCode: 422,
        outcome: "FAILED",
        effects: [],
        error: {
          code: "VALIDATION_FAILED",
          message: "conversationId and action (takeover | reply | resolve | return_to_ai) are required.",
        },
      };
    }

    if (!(["OWNER", "ADMIN", "MANAGER", "STAFF"] as const).includes(ctx.scope.actorRole as any)) {
      return {
        ok: false,
        statusCode: 403,
        outcome: "DENIED",
        effects: [],
        error: { code: "FORBIDDEN", message: "Only authorized business staff may execute handoff actions." },
      };
    }

    const res = await applyHumanHandoffAction({
      businessId: ctx.scope.tenantId,
      conversationId,
      actorId: ctx.scope.actorId || "system",
      actorRole: ctx.scope.actorRole as "OWNER" | "ADMIN" | "MANAGER" | "STAFF",
      action: action as "takeover" | "reply" | "resolve" | "return_to_ai",
      message: typeof payload.message === "string" ? payload.message : undefined,
      note: typeof payload.note === "string" ? payload.note : undefined,
    });
    if (!res.ok || !res.conversation) {
      return {
        ok: false,
        statusCode: 404,
        outcome: "FAILED",
        effects: [],
        error: { code: "NOT_FOUND", message: res.error || "Conversation not found for this tenant." },
      };
    }

    const effects: VerifiedEffect<{ summary: string }>[] = [
      buildVerifiedEffect(
        ctx.scope.tenantId,
        `frontdesk.handoff_${action}`,
        res.conversation.id,
        `Applied ${action} on conversation ${res.conversation.externalThreadId} -> ${res.conversation.status}`,
      ),
    ];

    if (action === "takeover") {
      const ev = await producePlatformEvent({
        tenantId: ctx.scope.tenantId,
        source: "ai_front_desk",
        type: JATA_EVENT_TYPES.conversationHandoff,
        subjectKind: "Conversation",
        subjectId: `${res.conversation.id}:takeover`,
        correlationId: ctx.correlationId,
      }).catch(() => ({ ok: false as const }));
      if (ev.ok) {
        effects.push(
          buildVerifiedEffect(
            ctx.scope.tenantId,
            "event.emitted",
            ev.eventId,
            `Emitted ${JATA_EVENT_TYPES.conversationHandoff}`,
          ),
        );
      }
    }

    return {
      ok: true,
      statusCode: 200,
      outcome: action === "takeover" ? "ESCALATED_TO_HUMAN" : "COMPLETED",
      escalatedToHuman: res.conversation.status === "HUMAN_OWNED" || res.conversation.status === "WAITING_FOR_HUMAN",
      effects,
      subjectType: "FrontDeskConversation",
      subjectId: res.conversation.id,
      data: {
        conversation: res.conversation,
      },
    };
  },
});

// ============================================================================
// CORE CAPABILITY 7: frontdesk.run_followups (Durable Follow-Up Drain)
// ============================================================================
registerOrchestrationCapability({
  descriptor: {
    name: "frontdesk.run_followups",
    sourceProduct: "ai_front_desk",
    targetProduct: "automation_engine",
    requiredAction: "automation.execute",
    description:
      "Drains due tenant-scoped AI Front Desk follow-up tasks with entitlement, consent, human-takeover lock, crash-lease reclaim, and retry/dead-letter handling.",
  },
  execute: async (ctx) => {
    const report = await drainFrontDeskFollowUps({
      businessId: ctx.scope.tenantId,
      workerId: `master_orch_${ctx.taskId}`,
    });
    return {
      ok: true,
      statusCode: 200,
      outcome: "COMPLETED",
      escalatedToHuman: false,
      effects: [
        buildVerifiedEffect(
          ctx.scope.tenantId,
          "frontdesk.followups_drained",
          ctx.scope.tenantId,
          `Processed ${report.processed} follow-ups (completed=${report.completed}, blocked=${report.blocked}, retried=${report.retried}, deadLettered=${report.deadLettered})`,
        ),
      ],
      subjectType: "Business",
      subjectId: ctx.scope.tenantId,
      data: report as unknown as Record<string, unknown>,
    };
  },
});

// ============================================================================
// PHASE 2 CAPABILITY 8: channel.ingest_inbound (Unified Multi-Channel Ingress)
// ============================================================================
registerOrchestrationCapability({
  descriptor: {
    name: "channel.ingest_inbound",
    sourceProduct: "ai_front_desk",
    targetProduct: "ai_front_desk",
    requiredAction: "frontdesk.converse",
    description:
      "Validates a unified ChannelInboundEventEnvelope, enforces per-tenant quota/fairness, human-takeover locks, and capability routing across web_chat, whatsapp, sms, voice, and future channel contracts.",
  },
  deriveDefaultIdempotencyKey: (tenantId, payload) => {
    const env = payload.envelope as Partial<ChannelInboundEventEnvelope> | undefined;
    if (env?.idempotencyKey && isValidIdempotencyKey(env.idempotencyKey)) {
      return env.idempotencyKey;
    }
    if (env?.eventId && env?.channel) {
      return deriveIdempotencyKey(["ch_in", tenantId, env.channel, env.eventId]);
    }
    return null;
  },
  execute: async (ctx, payload) => {
    const rawEnvelope = payload.envelope as Partial<ChannelInboundEventEnvelope> | undefined;
    const validation = validateChannelInboundEnvelope(rawEnvelope, {
      enforceReplayWindow: Boolean(payload.enforceReplayWindow),
    });
    if (validation.ok === false) {
      const statusCode =
        validation.code === "UNAUTHENTICATED_SOURCE"
          ? 401
          : validation.code === "REPLAY_WINDOW_EXCEEDED"
            ? 401
            : 400;
      return {
        ok: false,
        statusCode,
        outcome: "DENIED",
        effects: [],
        error: { code: validation.code, message: validation.message },
      };
    }

    const envelope = validation.envelope;
    // Fail-closed cross-tenant guard: envelope.tenantId must match resolved TenantScope
    assertSameTenant(ctx.scope, envelope.tenantId, "channel.ingest_inbound");

    // Check unified adapter contract (rejects unimplemented future channels like `email` with 501)
    const adapter = getChannelAdapter(envelope.channel);
    if (!adapter || !adapter.capabilities.supportsInbound) {
      return {
        ok: false,
        statusCode: 501,
        outcome: "DENIED",
        effects: [],
        error: {
          code: "CHANNEL_PROVIDER_UNIMPLEMENTED",
          message: `Inbound execution is not implemented for channel "${envelope.channel}".`,
        },
      };
    }

    // Per-tenant rate & concurrency fairness guard (prevents noisy-neighbor starvation)
    const quota = tenantChannelQuotas.acquire(
      ctx.scope.tenantId,
      envelope.channel,
      envelope.provider,
    );
    if (quota.allowed === false) {
      return {
        ok: false,
        statusCode: 429,
        outcome: "DENIED",
        effects: [],
        recoveryAction: `RETRY_AFTER_${quota.retryAfterMs}MS`,
        error: { code: quota.code, message: quota.message },
      };
    }

    try {
      // Delivery receipts arriving through the unified envelope route directly to monotonic reconciliation
      if (envelope.eventType === "delivery_receipt") {
        const providerMessageId =
          typeof envelope.payload.providerMessageId === "string"
            ? envelope.payload.providerMessageId
            : envelope.eventId;
        const status =
          typeof envelope.payload.status === "string" ? envelope.payload.status : "";
        const receipt = await reconcileChannelDeliveryReceipt({
          businessId: ctx.scope.tenantId,
          channel: envelope.channel,
          provider: envelope.provider,
          providerMessageId,
          status,
          providerTimestamp:
            typeof envelope.payload.providerTimestamp === "string"
              ? envelope.payload.providerTimestamp
              : envelope.timestamp,
          signatureVerified: envelope.authenticatedSource.verified,
          correlationId: envelope.correlationId,
          errorCode:
            typeof envelope.payload.errorCode === "string" ? envelope.payload.errorCode : null,
        });

        if (!receipt.ok) {
          return {
            ok: false,
            statusCode: receipt.statusCode,
            outcome: "FAILED",
            effects: [],
            error: { code: "RECEIPT_RECONCILIATION_FAILED", message: receipt.error || "Invalid receipt." },
          };
        }

        return {
          ok: true,
          statusCode: 200,
          outcome: receipt.duplicate ? "DUPLICATE_SUPPRESSED" : "COMPLETED",
          effects: [
            buildVerifiedEffect(
              ctx.scope.tenantId,
              `channel.${envelope.channel}.receipt`,
              receipt.providerMessageId,
              `Receipt ${receipt.currentStatus} (applied=${receipt.applied}, duplicate=${receipt.duplicate}, outOfOrder=${receipt.ignoredOutOfOrder})`,
            ),
          ],
          subjectType: "MsgMessageEvent",
          subjectId: receipt.providerMessageId,
          data: receipt as unknown as Record<string, unknown>,
        };
      }

      const text =
        typeof envelope.payload.text === "string"
          ? envelope.payload.text.trim()
          : typeof envelope.payload.message === "string"
            ? envelope.payload.message.trim()
            : "";

      if (!text) {
        return {
          ok: false,
          statusCode: 400,
          outcome: "FAILED",
          effects: [],
          error: { code: "VALIDATION_FAILED", message: "Inbound channel message text is required." },
        };
      }

      // Route WhatsApp and SMS through the unified omnichannel messaging turn processor
      if (envelope.channel === "whatsapp" || envelope.channel === "sms") {
        const fromPhone = envelope.sender.phone?.trim() || "";
        if (!fromPhone) {
          return {
            ok: false,
            statusCode: 400,
            outcome: "FAILED",
            effects: [],
            error: { code: "VALIDATION_FAILED", message: "Sender phone is required for messaging channels." },
          };
        }

        // Check hard human-takeover lock before triggering AI auto-reply
        const customerKey = normalizeCustomerKey(fromPhone);
        const stableThreadId = customerKey
          ? `${envelope.channel}_${customerKey.replace(/[^a-z0-9+]/gi, "")}`
          : null;
        if (stableThreadId) {
          const existingConv = await getDurableConversation(ctx.scope.tenantId, stableThreadId);
          if (existingConv && (existingConv.aiPausedForThread || existingConv.status === "HUMAN_OWNED")) {
            await persistFrontDeskTurn({
              businessId: ctx.scope.tenantId,
              externalThreadId: stableThreadId,
              channel: envelope.channel,
              customerMessage: text,
              assistantReply: "",
              responseType: "HUMAN_ROUTED",
              sourceUsed: "human_operator",
              confidence: "high",
              toolsInvoked: [],
              escalatedToHuman: true,
              escalationReason: "Thread is owned by a human operator; customer message queued for operator.",
              conversationStatus: "HUMAN_OWNED",
              customerName: envelope.sender.displayName ?? null,
              customerPhone: fromPhone,
              externalMessageId: envelope.eventId,
            });
            return {
              ok: true,
              statusCode: 200,
              outcome: "ESCALATED_TO_HUMAN",
              escalatedToHuman: true,
              effects: [
                buildVerifiedEffect(
                  ctx.scope.tenantId,
                  `channel.${envelope.channel}.routed_to_human`,
                  existingConv.id,
                  `Routed inbound ${envelope.channel} message directly to assigned human operator (AI paused).`,
                ),
              ],
              subjectType: "FrontDeskConversation",
              subjectId: existingConv.externalThreadId,
              data: {
                ok: true,
                statusCode: 200,
                routedTo: "HUMAN_OPERATOR",
                aiSuppressed: true,
                conversationId: existingConv.externalThreadId,
                escalatedToHuman: true,
                correlationId: envelope.correlationId,
              },
            };
          }
        }

        const res = await processInboundMessagingTurn({
          businessId: ctx.scope.tenantId,
          channel: envelope.channel,
          fromPhone,
          customerName: envelope.sender.displayName ?? null,
          text,
          externalMessageId: envelope.eventId,
        });

        if (!res.ok) {
          return {
            ok: false,
            statusCode: res.statusCode,
            outcome: "DENIED",
            effects: [],
            error: { code: res.code || "CHANNEL_DENIED", message: res.error || "Channel turn denied." },
            data: res as unknown as Record<string, unknown>,
          };
        }

        return {
          ok: true,
          statusCode: 200,
          outcome: res.duplicate ? "DUPLICATE_SUPPRESSED" : res.escalatedToHuman ? "ESCALATED_TO_HUMAN" : "COMPLETED",
          escalatedToHuman: Boolean(res.escalatedToHuman),
          effects: [
            buildVerifiedEffect(
              ctx.scope.tenantId,
              `channel.${envelope.channel}.inbound`,
              res.conversationId || ctx.taskId,
              `Processed ${envelope.channel} inbound event (${envelope.correlationId}, transport=${res.transportStatus})`,
            ),
          ],
          subjectType: "FrontDeskConversation",
          subjectId: res.conversationId ?? null,
          data: {
            ...res,
            routedTo: res.escalatedToHuman ? "HUMAN_ESCALATION" : "AI_AGENT",
            correlationId: envelope.correlationId,
            keyVersion: envelope.authenticatedSource.keyVersion ?? null,
          },
        };
      }

      if (envelope.channel === "voice") {
        const callId =
          typeof envelope.payload.callId === "string" && envelope.payload.callId.trim()
            ? envelope.payload.callId.trim()
            : envelope.eventId;
        const voiceRes = await processVoiceFrontDeskTurn({
          businessId: ctx.scope.tenantId,
          callId,
          callerPhone: envelope.sender.phone ?? null,
          transcript: text,
          language: envelope.payload.language === "sw" ? "sw" : "en",
          turnIndex: typeof envelope.payload.turnIndex === "number" ? envelope.payload.turnIndex : 0,
          interrupted: Boolean(envelope.payload.interrupted),
          allowSimulationPreview: Boolean(envelope.payload.preview),
        });
        if (!voiceRes.ok) {
          return {
            ok: false,
            statusCode: voiceRes.statusCode,
            outcome: "DENIED",
            effects: [],
            error: { code: voiceRes.code || "VOICE_DENIED", message: voiceRes.error || "Voice turn denied." },
          };
        }
        return {
          ok: true,
          statusCode: 200,
          outcome: voiceRes.transferRequired ? "ESCALATED_TO_HUMAN" : "COMPLETED",
          escalatedToHuman: Boolean(voiceRes.transferRequired),
          effects: [
            buildVerifiedEffect(
              ctx.scope.tenantId,
              "channel.voice.inbound",
              voiceRes.conversationId || callId,
              `Processed voice turn (intent=${voiceRes.intent}, bargeIn=${Boolean(voiceRes.bargeInHandled)})`,
            ),
          ],
          subjectType: "FrontDeskConversation",
          subjectId: voiceRes.conversationId ?? callId,
          data: { ...voiceRes, correlationId: envelope.correlationId },
        };
      }

      // Default: web_chat
      const preview = Boolean(envelope.payload.preview);
      const auth = await authorizeAIFrontDeskOperation({
        businessId: ctx.scope.tenantId,
        preview,
      });
      if (!auth.allowed) {
        return {
          ok: false,
          statusCode: auth.code === "SUBSCRIPTION_REQUIRED" ? 402 : auth.code === "BILLING_UNAVAILABLE" ? 503 : 404,
          outcome: "DENIED",
          effects: [],
          error: { code: auth.code, message: auth.reason },
        };
      }

      const conversationId =
        typeof envelope.payload.conversationId === "string" && envelope.payload.conversationId.trim()
          ? envelope.payload.conversationId.trim()
          : null;
      const turn = await handleAIFrontDeskTurnWithGraph({
        businessId: ctx.scope.tenantId,
        message: text,
        conversationId,
        channel: "web_chat",
        preview,
        customerName: envelope.sender.displayName ?? null,
        customerPhone: envelope.sender.phone ?? null,
        externalMessageId: envelope.eventId,
        correlationId: envelope.correlationId,
      });

      return {
        ok: true,
        statusCode: 200,
        outcome: turn.escalatedToHuman ? "ESCALATED_TO_HUMAN" : "COMPLETED",
        escalatedToHuman: turn.escalatedToHuman,
        effects: [
          buildVerifiedEffect(
            ctx.scope.tenantId,
            "channel.web_chat.inbound",
            turn.conversationId,
            `Processed web_chat turn (${turn.responseType})`,
          ),
        ],
        subjectType: "FrontDeskConversation",
        subjectId: turn.conversationId,
        data: {
          ...turn,
          routedTo: turn.escalatedToHuman ? "HUMAN_ESCALATION" : "AI_AGENT",
          correlationId: envelope.correlationId,
        },
      };
    } finally {
      quota.release();
    }
  },
});

// ============================================================================
// PHASE 2 CAPABILITY 9: channel.dispatch_outbound (Unified Outbound Dispatch)
// ============================================================================
registerOrchestrationCapability({
  descriptor: {
    name: "channel.dispatch_outbound",
    sourceProduct: "ai_front_desk",
    targetProduct: "ai_front_desk",
    requiredAction: "frontdesk.handoff",
    description:
      "Executes fail-closed outbound channel dispatch with entitlement, policy, consent, human-lock, circuit breaker, retry queue, and strict simulation-vs-live separation.",
  },
  execute: async (ctx, payload) => {
    const channelRaw = typeof payload.channel === "string" ? payload.channel.trim() : "";
    if (!isSupportedChannel(channelRaw)) {
      return {
        ok: false,
        statusCode: 400,
        outcome: "FAILED",
        effects: [],
        error: { code: "VALIDATION_FAILED", message: "A supported channel is required." },
      };
    }

    // Never permit CUSTOMER actors to trigger arbitrary outbound dispatch
    if (ctx.scope.actorRole === "CUSTOMER" || ctx.scope.actorRole === "VIEWER") {
      return {
        ok: false,
        statusCode: 403,
        outcome: "DENIED",
        effects: [],
        error: { code: "FORBIDDEN", message: "Actor role is not authorized for outbound channel dispatch." },
      };
    }

    const dispatchRes = await dispatchChannelOutbound({
      tenantId: ctx.scope.tenantId,
      channel: channelRaw,
      recipient: typeof payload.recipient === "string" ? payload.recipient : "",
      body: typeof payload.body === "string" ? payload.body : "",
      conversationId: typeof payload.conversationId === "string" ? payload.conversationId : null,
      correlationId: ctx.correlationId,
      idempotencyKey: ctx.idempotencyKey,
      actorId: ctx.scope.actorId,
      actorRole: ctx.scope.actorRole,
      initiatedByHuman: Boolean(payload.initiatedByHuman),
      proactive: Boolean(payload.proactive),
      lastCustomerMessageAt:
        typeof payload.lastCustomerMessageAt === "string" || payload.lastCustomerMessageAt instanceof Date
          ? payload.lastCustomerMessageAt
          : null,
      template: (payload.template as WhatsAppTemplateSpec | null | undefined) ?? null,
      simulationTransport:
        typeof payload.simulationTransport === "function"
          ? (payload.simulationTransport as OutboundSimulationTransport)
          : undefined,
      enqueueOnRetryableFailure: Boolean(payload.enqueueOnRetryableFailure),
    });

    if (!dispatchRes.ok) {
      return {
        ok: false,
        statusCode: dispatchRes.statusCode,
        outcome: dispatchRes.deliveryMode === "QUEUED_FOR_RETRY" ? "RECOVERED_DEGRADED" : "DENIED",
        effects: dispatchRes.queuedEventId
          ? [
              buildVerifiedEffect(
                ctx.scope.tenantId,
                "channel.outbound.queued_retry",
                dispatchRes.queuedEventId,
                `Queued retryable ${channelRaw} outbound dispatch (${dispatchRes.code})`,
              ),
            ]
          : [],
        recoveryAction: dispatchRes.queuedEventId ? "QUEUED_FOR_BOUNDED_RETRY" : null,
        error: {
          code: dispatchRes.code || "OUTBOUND_DENIED",
          message: dispatchRes.error || "Outbound dispatch denied.",
        },
        data: dispatchRes as unknown as Record<string, unknown>,
      };
    }

    return {
      ok: true,
      statusCode: 200,
      outcome: "COMPLETED",
      effects: [
        buildVerifiedEffect(
          ctx.scope.tenantId,
          `channel.${channelRaw}.outbound`,
          dispatchRes.providerMessageId || ctx.taskId,
          `Dispatched ${channelRaw} outbound (mode=${dispatchRes.deliveryMode})`,
        ),
      ],
      subjectType: "ChannelOutbound",
      subjectId: dispatchRes.providerMessageId,
      data: dispatchRes as unknown as Record<string, unknown>,
    };
  },
});

// ============================================================================
// PHASE 2 CAPABILITY 10: channel.reconcile_receipt (Delivery Receipts)
// ============================================================================
registerOrchestrationCapability({
  descriptor: {
    name: "channel.reconcile_receipt",
    sourceProduct: "ai_front_desk",
    targetProduct: "ai_front_desk",
    requiredAction: "events.consume",
    description:
      "Idempotently reconciles monotonic provider delivery receipts (QUEUED -> ACCEPTED -> SENT -> DELIVERED -> READ / FAILED) scoped strictly per tenant.",
  },
  deriveDefaultIdempotencyKey: (tenantId, payload) => {
    const mid = typeof payload.providerMessageId === "string" ? payload.providerMessageId.trim() : "";
    const st = typeof payload.status === "string" ? payload.status.trim().toLowerCase() : "";
    const ts = typeof payload.providerTimestamp === "string" ? payload.providerTimestamp.trim() : "";
    return mid && st ? deriveIdempotencyKey(["rcpt", tenantId, mid, st, ts]) : null;
  },
  execute: async (ctx, payload) => {
    const channelRaw = typeof payload.channel === "string" ? payload.channel.trim() : "";
    const channel: SupportedChannel = isSupportedChannel(channelRaw) ? channelRaw : "whatsapp";
    const receipt = await reconcileChannelDeliveryReceipt({
      businessId: ctx.scope.tenantId,
      channel,
      provider: typeof payload.provider === "string" ? payload.provider : channel,
      providerMessageId: typeof payload.providerMessageId === "string" ? payload.providerMessageId : "",
      status: typeof payload.status === "string" ? payload.status : "",
      providerTimestamp: typeof payload.providerTimestamp === "string" ? payload.providerTimestamp : null,
      signatureVerified: Boolean(payload.signatureVerified),
      correlationId: ctx.correlationId,
      errorCode: typeof payload.errorCode === "string" ? payload.errorCode : null,
    });

    if (!receipt.ok) {
      return {
        ok: false,
        statusCode: receipt.statusCode,
        outcome: "DENIED",
        effects: [],
        error: { code: "RECEIPT_REJECTED", message: receipt.error || "Delivery receipt rejected." },
      };
    }

    return {
      ok: true,
      statusCode: 200,
      outcome: receipt.duplicate ? "DUPLICATE_SUPPRESSED" : "COMPLETED",
      effects: [
        buildVerifiedEffect(
          ctx.scope.tenantId,
          `channel.${channel}.receipt_reconciled`,
          receipt.providerMessageId,
          `Status=${receipt.currentStatus} (applied=${receipt.applied}, duplicate=${receipt.duplicate}, ignoredOutOfOrder=${receipt.ignoredOutOfOrder})`,
        ),
      ],
      subjectType: "MsgMessageEvent",
      subjectId: receipt.providerMessageId,
      data: receipt as unknown as Record<string, unknown>,
    };
  },
});

// ============================================================================
// PHASE 2 CAPABILITY 11: channel.drain_queue (Durable Worker Drain)
// ============================================================================
registerOrchestrationCapability({
  descriptor: {
    name: "channel.drain_queue",
    sourceProduct: "automation_engine",
    targetProduct: "ai_front_desk",
    requiredAction: "automation.execute",
    description:
      "Drains durable tenant-scoped channel tasks with crash-recoverable atomic leases, exponential backoff + jitter, and dead-letter handling.",
  },
  execute: async (ctx, payload) => {
    const executor =
      typeof payload.executor === "function"
        ? (payload.executor as Parameters<typeof drainChannelWorkQueue>[0]["executor"])
        : async () => ({
            ok: false as const,
            code: "PROVIDER_UNCONFIGURED",
            message: "No live carrier transport bound for queued channel item.",
            retryable: false,
          });

    const report = await drainChannelWorkQueue({
      businessId: ctx.scope.tenantId,
      workerId: `orch_${ctx.taskId}`,
      limit: typeof payload.limit === "number" ? payload.limit : 20,
      executor,
    });

    return {
      ok: true,
      statusCode: 200,
      outcome: "COMPLETED",
      effects: [
        buildVerifiedEffect(
          ctx.scope.tenantId,
          "channel.queue.drained",
          ctx.scope.tenantId,
          `Claimed=${report.claimed}, delivered=${report.delivered}, retried=${report.retried}, dead=${report.deadLettered}, reclaimed=${report.reclaimedStaleLeases}`,
        ),
      ],
      subjectType: "Business",
      subjectId: ctx.scope.tenantId,
      data: report as unknown as Record<string, unknown>,
    };
  },
});

// ============================================================================
// PHASE 2 CAPABILITY 12: channel.requeue_dead_letter (Operator DLQ Recovery)
// ============================================================================
registerOrchestrationCapability({
  descriptor: {
    name: "channel.requeue_dead_letter",
    sourceProduct: "automation_engine",
    targetProduct: "ai_front_desk",
    requiredAction: "automation.enable",
    description:
      "Owner/Admin recovery action that moves a tenant-scoped DEAD channel queue item back to PENDING for safe replay.",
  },
  execute: async (ctx, payload) => {
    const eventId = typeof payload.eventId === "string" ? payload.eventId.trim() : "";
    const res = await requeueDeadLetterItem({
      businessId: ctx.scope.tenantId,
      eventId,
      actorId: ctx.scope.actorId,
      actorRole: ctx.scope.actorRole,
      correlationId: ctx.correlationId,
    });
    if (!res.ok) {
      return {
        ok: false,
        statusCode: res.statusCode,
        outcome: "DENIED",
        effects: [],
        error: { code: "DLQ_REQUEUE_FAILED", message: res.error || "Unable to requeue dead-letter item." },
      };
    }
    return {
      ok: true,
      statusCode: 200,
      outcome: "COMPLETED",
      effects: [
        buildVerifiedEffect(
          ctx.scope.tenantId,
          "channel.dlq.requeued",
          eventId,
          `Requeued DEAD channel task ${eventId} back to PENDING`,
        ),
      ],
      subjectType: "IntegrationEventRecord",
      subjectId: eventId,
      data: { eventId, status: "PENDING" },
    };
  },
});

// ============================================================================
// PHASE 2 CAPABILITY 13: channel.voice_lifecycle (Complete Voice Lifecycle Bridge)
// ============================================================================
registerOrchestrationCapability({
  descriptor: {
    name: "channel.voice_lifecycle",
    sourceProduct: "ai_front_desk",
    targetProduct: "ai_front_desk",
    requiredAction: "frontdesk.handoff",
    description:
      "Coordinates Voice receptionist turns (including barge-in interruption), call state inspection, owner-configured human transfer escalation, and durable audit records.",
  },
  execute: async (ctx, payload) => {
    const phase = typeof payload.phase === "string" ? payload.phase.trim() : "turn";
    const callId =
      typeof payload.callId === "string" && payload.callId.trim()
        ? payload.callId.trim()
        : `call_${ctx.taskId}`;

    if (phase === "turn" || phase === "barge_in") {
      const transcript = typeof payload.transcript === "string" ? payload.transcript.trim() : "";
      if (!transcript) {
        return {
          ok: false,
          statusCode: 400,
          outcome: "FAILED",
          effects: [],
          error: { code: "VALIDATION_FAILED", message: "transcript is required for voice lifecycle turns." },
        };
      }
      const voiceRes = await processVoiceFrontDeskTurn({
        businessId: ctx.scope.tenantId,
        callId,
        callerPhone: typeof payload.callerPhone === "string" ? payload.callerPhone : null,
        transcript,
        language: payload.language === "sw" ? "sw" : "en",
        turnIndex: typeof payload.turnIndex === "number" ? payload.turnIndex : 0,
        interrupted: phase === "barge_in" || Boolean(payload.interrupted),
        allowSimulationPreview: Boolean(payload.preview),
      });
      if (!voiceRes.ok) {
        return {
          ok: false,
          statusCode: voiceRes.statusCode,
          outcome: "DENIED",
          effects: [],
          error: { code: voiceRes.code || "VOICE_DENIED", message: voiceRes.error || "Voice turn denied." },
        };
      }
      return {
        ok: true,
        statusCode: 200,
        outcome: voiceRes.transferRequired ? "ESCALATED_TO_HUMAN" : "COMPLETED",
        escalatedToHuman: Boolean(voiceRes.transferRequired),
        effects: [
          buildVerifiedEffect(
            ctx.scope.tenantId,
            "voice.lifecycle.turn",
            voiceRes.conversationId || callId,
            `Voice ${phase} -> state=${voiceRes.lifecycleState}, intent=${voiceRes.intent}, bargeIn=${Boolean(voiceRes.bargeInHandled)}`,
          ),
        ],
        subjectType: "VoiceCall",
        subjectId: callId,
        data: voiceRes as unknown as Record<string, unknown>,
      };
    }

    if (phase === "inspect_calls") {
      const calls =
        (await prisma.voiceCall
          ?.findMany?.({
            where: { businessId: ctx.scope.tenantId },
            orderBy: { startedAt: "desc" },
            take: 20,
            select: {
              id: true,
              callControlId: true,
              direction: true,
              state: true,
              handoffTarget: true,
              failoverReason: true,
              startedAt: true,
              answeredAt: true,
              endedAt: true,
            },
          })
          .catch(() => [])) ?? [];
      return {
        ok: true,
        statusCode: 200,
        outcome: "COMPLETED",
        effects: [
          buildVerifiedEffect(
            ctx.scope.tenantId,
            "voice.lifecycle.inspected",
            ctx.scope.tenantId,
            `Loaded ${calls.length} tenant-scoped voice call lifecycle records`,
          ),
        ],
        subjectType: "Business",
        subjectId: ctx.scope.tenantId,
        data: { calls },
      };
    }

    return {
      ok: false,
      statusCode: 400,
      outcome: "FAILED",
      effects: [],
      error: {
        code: "VALIDATION_FAILED",
        message: "Unsupported voice lifecycle phase (expected turn | barge_in | inspect_calls).",
      },
    };
  },
});

// ============================================================================
// CENTRAL EXECUTION ENGINE: orchestrateTask
// ============================================================================
export async function orchestrateTask<
  TPayload extends Record<string, unknown> = Record<string, unknown>,
  TData = Record<string, unknown>,
>(request: OrchestrationTaskRequest<TPayload>): Promise<OrchestrationTaskResult<TData>> {
  const startedAt = Date.now();
  const taskId = newCorrelationId("orch");
  const correlationId = request.correlationId?.trim() || newCorrelationId("corr");

  let scope: TenantScope;
  try {
    scope = requireTenantScope({
      businessId: request.tenantId,
      actorId: request.actorId ?? null,
      actorRole: request.actorRole,
      operation: `orchestration.${String(request.capability || "unknown")}`,
    });
  } catch (err) {
    return {
      ok: false,
      statusCode: 401,
      taskId,
      correlationId,
      idempotencyKey: "",
      duplicate: false,
      capability: String(request.capability || ""),
      sourceProduct: request.sourceProduct ?? "automation_engine",
      targetProduct: "automation_engine",
      outcome: "DENIED",
      escalatedToHuman: false,
      effects: [],
      recoveryAction: null,
      error: {
        code: "MISSING_TENANT_SCOPE",
        message: err instanceof Error ? err.message : "A valid tenant scope is required.",
      },
    };
  }

  const handler = capabilityRegistry.get(String(request.capability || "").trim());
  if (!handler) {
    const fallbackKey = deriveIdempotencyKey(["orch", "unknown", scope.tenantId, taskId]);
    await recordOrchestrationAudit({
      tenantId: scope.tenantId,
      actorId: scope.actorId,
      actorRole: scope.actorRole,
      sourceProduct: request.sourceProduct ?? "automation_engine",
      targetProduct: "automation_engine",
      capability: String(request.capability || "unknown"),
      outcome: "DENIED",
      correlationId,
      idempotencyKey: fallbackKey,
      errorCode: "UNKNOWN_CAPABILITY",
      durationMs: Date.now() - startedAt,
    });
    return {
      ok: false,
      statusCode: 404,
      taskId,
      correlationId,
      idempotencyKey: fallbackKey,
      duplicate: false,
      capability: String(request.capability || ""),
      sourceProduct: request.sourceProduct ?? "automation_engine",
      targetProduct: "automation_engine",
      outcome: "DENIED",
      escalatedToHuman: false,
      effects: [],
      recoveryAction: null,
      error: {
        code: "UNKNOWN_CAPABILITY",
        message: `Capability "${String(request.capability || "")}" is not registered in Master Orchestration.`,
      },
    };
  }

  const sourceProduct = request.sourceProduct ?? handler.descriptor.sourceProduct;
  const targetProduct = handler.descriptor.targetProduct;

  let entitlementActive = true;
  if (handler.descriptor.requiresWebsiteStudioEntitlement) {
    const ent = await getInteractiveEntitlement(scope.tenantId).catch(() => ({ entitled: false }));
    entitlementActive = Boolean(ent.entitled);
  }
  if (handler.descriptor.requiresFrontDeskEntitlement) {
    const pub = await getAIFrontDeskPublication(scope.tenantId).catch(() => ({ entitled: false }));
    entitlementActive = entitlementActive && Boolean(pub.entitled);
  }

  const authDecision = authorizeIntegrationAction({
    scope,
    action: handler.descriptor.requiredAction,
    entitlementActive,
    highRiskAuthorized: Boolean(request.highRiskAuthorized),
    correlationId,
  });

  const derivedKey =
    (request.idempotencyKey && isValidIdempotencyKey(request.idempotencyKey) ? request.idempotencyKey : null) ??
    handler.deriveDefaultIdempotencyKey?.(scope.tenantId, request.payload) ??
    deriveIdempotencyKey(["orch", handler.descriptor.name, scope.tenantId, taskId]);

  if (authDecision.allowed === false) {
    const statusCode = statusForIntegrationError(authDecision.error);
    await recordOrchestrationAudit({
      tenantId: scope.tenantId,
      actorId: scope.actorId,
      actorRole: scope.actorRole,
      sourceProduct,
      targetProduct,
      capability: handler.descriptor.name,
      outcome: "DENIED",
      correlationId,
      idempotencyKey: derivedKey,
      errorCode: authDecision.error.code,
      durationMs: Date.now() - startedAt,
    });
    return {
      ok: false,
      statusCode,
      taskId,
      correlationId,
      idempotencyKey: derivedKey,
      duplicate: false,
      capability: handler.descriptor.name,
      sourceProduct,
      targetProduct,
      outcome: "DENIED",
      escalatedToHuman: false,
      effects: [],
      recoveryAction: null,
      error: {
        code: authDecision.error.code,
        message: authDecision.error.message,
      },
    };
  }

  const claim = orchestrationLedger.claim(derivedKey);
  if (claim.state === "duplicate") {
    const prior = claim.result as OrchestrationTaskResult<TData> | undefined;
    await recordOrchestrationAudit({
      tenantId: scope.tenantId,
      actorId: scope.actorId,
      actorRole: scope.actorRole,
      sourceProduct,
      targetProduct,
      capability: handler.descriptor.name,
      outcome: "DUPLICATE_SUPPRESSED",
      correlationId,
      idempotencyKey: derivedKey,
      durationMs: Date.now() - startedAt,
    });
    if (prior) {
      return {
        ...prior,
        duplicate: true,
        outcome: "DUPLICATE_SUPPRESSED",
      };
    }
    return {
      ok: false,
      statusCode: 409,
      taskId,
      correlationId,
      idempotencyKey: derivedKey,
      duplicate: true,
      capability: handler.descriptor.name,
      sourceProduct,
      targetProduct,
      outcome: "DUPLICATE_SUPPRESSED",
      escalatedToHuman: false,
      effects: [],
      recoveryAction: "CONCURRENT_EXECUTION_IN_PROGRESS",
      error: {
        code: "CONFLICT",
        message: "An identical orchestration task is already in progress.",
      },
    };
  }

  try {
    const execution = await handler.execute(
      {
        scope,
        taskId,
        correlationId,
        idempotencyKey: derivedKey,
        highRiskAuthorized: Boolean(request.highRiskAuthorized),
      },
      request.payload,
    );

    const result: OrchestrationTaskResult<TData> = {
      ok: execution.ok,
      statusCode: execution.statusCode ?? (execution.ok ? 200 : 500),
      taskId,
      correlationId,
      idempotencyKey: derivedKey,
      duplicate: false,
      capability: handler.descriptor.name,
      sourceProduct,
      targetProduct,
      outcome: execution.outcome,
      escalatedToHuman: Boolean(execution.escalatedToHuman),
      effects: execution.effects,
      recoveryAction: execution.recoveryAction ?? null,
      data: execution.data as TData | undefined,
      error: execution.error,
    };

    if (execution.ok) {
      orchestrationLedger.complete(derivedKey, result);
    } else {
      orchestrationLedger.release(derivedKey);
    }

    await recordOrchestrationAudit({
      tenantId: scope.tenantId,
      actorId: scope.actorId,
      actorRole: scope.actorRole,
      sourceProduct,
      targetProduct,
      capability: handler.descriptor.name,
      outcome: execution.outcome,
      correlationId,
      idempotencyKey: derivedKey,
      subjectType: execution.subjectType,
      subjectId: execution.subjectId,
      escalatedToHuman: execution.escalatedToHuman,
      effects: execution.effects,
      recoveryAction: execution.recoveryAction ?? null,
      errorCode: execution.error?.code ?? null,
      durationMs: Date.now() - startedAt,
    });

    return result;
  } catch (err) {
    orchestrationLedger.release(derivedKey);
    const errCode =
      (err as { code?: string })?.code === "CROSS_TENANT_FORBIDDEN"
        ? "CROSS_TENANT_FORBIDDEN"
        : "ORCHESTRATION_EXECUTION_FAILED";
    const statusCode = errCode === "CROSS_TENANT_FORBIDDEN" ? 403 : 500;
    const message =
      errCode === "CROSS_TENANT_FORBIDDEN"
        ? "Cross-tenant resource access denied by Master Orchestration."
        : err instanceof Error
          ? err.message
          : "Orchestration execution failed.";

    await recordOrchestrationAudit({
      tenantId: scope.tenantId,
      actorId: scope.actorId,
      actorRole: scope.actorRole,
      sourceProduct,
      targetProduct,
      capability: handler.descriptor.name,
      outcome: errCode === "CROSS_TENANT_FORBIDDEN" ? "DENIED" : "FAILED",
      correlationId,
      idempotencyKey: derivedKey,
      errorCode: errCode,
      durationMs: Date.now() - startedAt,
    });

    return {
      ok: false,
      statusCode,
      taskId,
      correlationId,
      idempotencyKey: derivedKey,
      duplicate: false,
      capability: handler.descriptor.name,
      sourceProduct,
      targetProduct,
      outcome: errCode === "CROSS_TENANT_FORBIDDEN" ? "DENIED" : "FAILED",
      escalatedToHuman: false,
      effects: [],
      recoveryAction: errCode === "CROSS_TENANT_FORBIDDEN" ? null : "RELEASED_IDEMPOTENCY_FOR_SAFE_RETRY",
      error: { code: errCode, message },
    };
  }
}

// ============================================================================
// SHARED AUTHORIZED BUSINESS CONTEXT & TENANT-SCOPED TRACEABILITY QUERIES
// ============================================================================

export type OrchestrationAuditTraceItem = {
  id: string;
  at: string;
  action: string;
  capability: string;
  sourceProduct: string;
  targetProduct: string;
  outcome: string;
  correlationId: string | null;
  subjectType: string | null;
  subjectId: string | null;
  escalatedToHuman: boolean;
  recoveryAction: string | null;
  effects: VerifiedEffect<{ summary: string }>[];
};

export async function listOrchestrationAuditRecords(
  tenantId: string,
  limit = 25,
): Promise<OrchestrationAuditTraceItem[]> {
  if (!isTenantId(tenantId)) {
    throw new Error("A valid tenantId is required to query Master Orchestration audit records.");
  }
  const safeLimit = Math.max(1, Math.min(limit, 100));

  const rows = await prisma.auditEvent
    ?.findMany?.({
      where: {
        action: {
          in: [
            AUDIT_ACTIONS.MASTER_ORCHESTRATION_EXECUTED,
            AUDIT_ACTIONS.MASTER_ORCHESTRATION_DENIED,
            AUDIT_ACTIONS.MASTER_ORCHESTRATION_RECOVERED,
          ],
        },
        metadata: {
          contains: `"tenantId":"${tenantId}"`,
        },
      },
      orderBy: { createdAt: "desc" },
      take: safeLimit,
    })
    .catch(() => []) ?? [];

  const traces: OrchestrationAuditTraceItem[] = [];
  for (const row of rows) {
    let meta: Record<string, unknown> = {};
    try {
      meta = row.metadata ? JSON.parse(row.metadata) : {};
    } catch {
      meta = {};
    }
    if (meta.tenantId !== tenantId) continue;
    traces.push({
      id: row.id,
      at: new Date(row.createdAt).toISOString(),
      action: row.action,
      capability: typeof meta.capability === "string" ? meta.capability : row.action,
      sourceProduct: typeof meta.sourceProduct === "string" ? meta.sourceProduct : "automation_engine",
      targetProduct: typeof meta.targetProduct === "string" ? meta.targetProduct : "automation_engine",
      outcome: typeof meta.outcome === "string" ? meta.outcome : "COMPLETED",
      correlationId: typeof meta.correlationId === "string" ? meta.correlationId : null,
      subjectType: row.targetType ?? null,
      subjectId: row.targetId ?? null,
      escalatedToHuman: Boolean(meta.escalatedToHuman),
      recoveryAction: typeof meta.recoveryAction === "string" ? meta.recoveryAction : null,
      effects: Array.isArray(meta.effects) ? (meta.effects as VerifiedEffect<{ summary: string }>[]) : [],
    });
  }

  return traces;
}

export async function getSharedOrchestrationContext(tenantId: string) {
  if (!isTenantId(tenantId)) {
    throw new Error("A valid tenantId is required for Master Orchestration context.");
  }

  const [
    brain,
    websiteEntitlement,
    frontDeskPublication,
    channelMatrix,
    openPageSite,
    recentConversations,
    followUps,
    recentTraces,
    recentEnquiriesCount,
    recentBookingsCount,
    queueStats,
    receiptSummary,
    retentionSummary,
  ] = await Promise.all([
    getBusinessBrain(tenantId),
    getInteractiveEntitlement(tenantId),
    getAIFrontDeskPublication(tenantId),
    getFrontDeskChannelReadiness(tenantId),
    getDefaultOpenPageSite(tenantId).catch(() => null),
    listDurableConversations(tenantId, { limit: 15 }),
    listFollowUpTasks(tenantId, "ALL"),
    listOrchestrationAuditRecords(tenantId, 20),
    prisma.customerEnquiry?.count?.({ where: { businessId: tenantId } }).catch(() => 0) ?? 0,
    prisma.booking?.count?.({ where: { businessId: tenantId } }).catch(() => 0) ?? 0,
    getChannelQueueStats(tenantId),
    getDeliveryReceiptSummary(tenantId),
    getChannelRetentionSummary(tenantId),
  ]);

  const resolvedPublicSite = openPageSite
    ? resolveOpenPagePublicConfig(openPageSite, { allowDraft: true, preferDraft: false })
    : null;

  const waitingForHumanCount = recentConversations.filter(
    (c) => c.status === "WAITING_FOR_HUMAN" || c.status === "HUMAN_OWNED",
  ).length;

  return {
    tenantId,
    business: {
      id: brain.business.id,
      name: brain.business.name,
      slug: brain.business.slug,
      category: brain.business.category,
      location: brain.business.location,
      openingHours: brain.business.openingHours,
      status: brain.business.status,
      isPublished: brain.business.isPublished,
    },
    entitlements: {
      websiteStudio: {
        entitled: websiteEntitlement.entitled,
        planLabel: websiteEntitlement.entitled ? "Website Studio (KES 999 / 30 days)" : "Public Business Page (KES 149 / 30 days)",
        reason: websiteEntitlement.reason,
      },
      aiFrontDesk: {
        entitled: frontDeskPublication.entitled,
        publiclyOperational: frontDeskPublication.publiclyOperational,
        state: frontDeskPublication.state,
        heldTierKey: channelMatrix.heldTierKey,
        heldTierPriceKES: channelMatrix.heldTierPriceKES,
      },
    },
    websiteStudio: {
      hasSite: Boolean(openPageSite),
      websiteId: openPageSite?.websiteId ?? null,
      status: openPageSite?.status ?? "NONE",
      publishedVersion: openPageSite?.publishedVersion ?? 0,
      draftVersion: openPageSite?.draftVersion ?? 0,
      hasPublishedSnapshot: Boolean(resolvedPublicSite && !resolvedPublicSite.isPreview),
      publishedWebsite: brain.publishedWebsite,
      publicUrl: `/b/${brain.business.slug}`,
      editorUrl: `/dashboard/businesses/${tenantId}/studio`,
    },
    aiFrontDesk: {
      operational: frontDeskPublication.publiclyOperational,
      knowledgeVersion: brain.knowledgeVersion,
      productsCount: brain.products.length,
      servicesCount: brain.services.length,
      faqsCount: brain.faqs.length,
      merchantPaymentConfigured: brain.paymentMethods.isConfigured,
      channels: channelMatrix.channels,
      waitingForHumanCount,
      pendingFollowUpsCount: followUps.filter((f) => f.status === "PENDING" || f.status === "LEASED").length,
      recentConversationsCount: recentConversations.length,
    },
    channelContracts: listChannelAdapterContracts(),
    reliability: {
      queue: queueStats,
      circuitBreakers: channelCircuitBreakers.getSnapshot(),
      quotas: tenantChannelQuotas.getTenantSnapshot(tenantId),
      receipts: receiptSummary,
      retention: retentionSummary,
    },
    customerIntake: {
      totalEnquiries: recentEnquiriesCount,
      totalBookings: recentBookingsCount,
    },
    capabilities: listRegisteredCapabilities(),
    recentTraces,
  };
}

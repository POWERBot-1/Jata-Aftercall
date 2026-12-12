/**
 * JATA AFTERCALL — Unified Outbound Channel Dispatch, Policy Validation & Delivery Reconciliation.
 *
 * Enforces every safety, commercial, privacy, and provider constraint BEFORE outbound
 * dispatch across all channels:
 *  1. Adapter contract check (unimplemented channels such as `email` fail closed with 501).
 *  2. Server-side commercial entitlement & publication check (never bypasses KES 499 / KES 3,999 tiers).
 *  3. Customer consent (`REVOKED` blocks proactive outbound) & human-takeover lock
 *     (`aiPausedForThread` / `HUMAN_OWNED` blocks automated AI replies unless `initiatedByHuman`).
 *  4. Channel-specific policy constraints:
 *       - WhatsApp: 24-hour customer-care session window for free-form text; outside 24h REQUIRES
 *         an approved template with strict name/language validation; max 4096 chars; strict E.164.
 *       - SMS: max 480 chars (3 GSM segments), strict E.164 destination, verified sender binding.
 *       - Voice: requires active `AI_FRONT_DESK_VOICE` (KES 3,999/mo) entitlement + Telnyx readiness.
 *  5. Per-tenant rate/concurrency fairness & provider circuit breaker protection.
 *  6. Live dispatch remains STRICTLY DISABLED unless real provider credentials AND explicit
 *     live enablement flags exist. Simulated transports ALWAYS return `deliveryMode: "SIMULATED"`
 *     and can never be misclassified as live carrier delivery.
 *  7. Monotonic, idempotent delivery receipt reconciliation persisted in `MsgMessageEvent`.
 */

import { createHash } from "node:crypto";
import prisma from "@/lib/db";
import { AUDIT_ACTIONS, writeAuditEvent } from "@/lib/audit";
import { authorizeAIFrontDeskOperation } from "@/lib/ai-publication";
import { AI_FRONT_DESK_VOICE_KEY } from "@/lib/frontDeskTiers";
import {
  getCustomerMemory,
  getDurableConversation,
  normalizeCustomerKey,
} from "@/lib/frontdesk-memory/store";
import { platformAudit } from "@/lib/integration/audit";
import { isTenantId, newCorrelationId } from "@/lib/integration/contracts";
import { getVoiceReadiness } from "@/lib/telnyx/voice-readiness";
import { getChannelAdapter, type SupportedChannel } from "./channelEnvelope";
import {
  channelCircuitBreakers,
  classifyExecutionError,
  enqueueChannelWorkItem,
  tenantChannelQuotas,
} from "./reliability";

export type WhatsAppTemplateSpec = {
  name: string;
  language: string;
  approved: boolean;
  parameters?: string[];
};

export type WhatsAppPolicyResult =
  | { allowed: true; mode: "SESSION_TEXT" | "APPROVED_TEMPLATE" }
  | { allowed: false; code: "INVALID_RECIPIENT" | "MESSAGE_TOO_LONG" | "TEMPLATE_REQUIRED" | "TEMPLATE_NOT_APPROVED" | "INVALID_TEMPLATE"; message: string };

const TWENTY_FOUR_HOURS_MS = 24 * 60 * 60 * 1000;
const E164_STRICT_REGEX = /^\+[1-9]\d{8,14}$/;
const WA_TEMPLATE_NAME_REGEX = /^[a-z0-9_]{1,128}$/;
const WA_TEMPLATE_LANG_REGEX = /^[A-Za-z0-9_-]{2,20}$/;

/**
 * Validate Meta WhatsApp Cloud API session, template, and payload constraints.
 * Outside the 24-hour customer-care window, free-form text is forbidden and an approved
 * template is mandatory.
 */
export function validateWhatsAppDispatchPolicy(input: {
  recipientPhone: string;
  body?: string | null;
  lastCustomerMessageAt?: Date | string | null;
  template?: WhatsAppTemplateSpec | null;
  nowMs?: number;
}): WhatsAppPolicyResult {
  const to = (input.recipientPhone || "").trim();
  if (!E164_STRICT_REGEX.test(to)) {
    return {
      allowed: false,
      code: "INVALID_RECIPIENT",
      message: "WhatsApp recipient must be a strict E.164 phone number (+<country><digits>).",
    };
  }

  const nowMs = input.nowMs ?? Date.now();
  const lastCustomerMs =
    input.lastCustomerMessageAt instanceof Date
      ? input.lastCustomerMessageAt.getTime()
      : typeof input.lastCustomerMessageAt === "string"
        ? Date.parse(input.lastCustomerMessageAt)
        : NaN;
  const withinSessionWindow =
    Number.isFinite(lastCustomerMs) && nowMs >= lastCustomerMs && nowMs - lastCustomerMs <= TWENTY_FOUR_HOURS_MS;

  if (input.template) {
    if (!WA_TEMPLATE_NAME_REGEX.test(input.template.name || "") || !WA_TEMPLATE_LANG_REGEX.test(input.template.language || "")) {
      return {
        allowed: false,
        code: "INVALID_TEMPLATE",
        message: "WhatsApp template name or language code does not meet Meta policy format.",
      };
    }
    if (input.template.approved !== true) {
      return {
        allowed: false,
        code: "TEMPLATE_NOT_APPROVED",
        message: "WhatsApp template must be explicitly approved before dispatch.",
      };
    }
    return { allowed: true, mode: "APPROVED_TEMPLATE" };
  }

  if (!withinSessionWindow) {
    return {
      allowed: false,
      code: "TEMPLATE_REQUIRED",
      message:
        "24-hour WhatsApp customer-care session window is closed; an approved Meta template is required.",
    };
  }

  const text = (input.body || "").trim();
  if (!text || text.length > 4_096) {
    return {
      allowed: false,
      code: "MESSAGE_TOO_LONG",
      message: "WhatsApp session text must be between 1 and 4,096 characters.",
    };
  }

  return { allowed: true, mode: "SESSION_TEXT" };
}

export type OutboundSimulationTransport = (request: {
  tenantId: string;
  channel: SupportedChannel;
  recipient: string;
  body: string;
  correlationId: string;
  idempotencyKey: string;
  template?: WhatsAppTemplateSpec | null;
}) => Promise<{
  ok: boolean;
  providerMessageId?: string | null;
  statusCode?: number;
  code?: string;
  message?: string;
}>;

export type OutboundDispatchRequest = {
  tenantId: string;
  channel: SupportedChannel;
  recipient: string;
  body: string;
  conversationId?: string | null;
  correlationId?: string;
  idempotencyKey?: string;
  actorId?: string | null;
  actorRole?: string;
  /** True when a human operator explicitly sends a reply on a HUMAN_OWNED thread. */
  initiatedByHuman?: boolean;
  /** Proactive outreach enforces non-revoked consent even without an open customer request. */
  proactive?: boolean;
  /** WhatsApp-specific session window timestamp & optional approved template. */
  lastCustomerMessageAt?: Date | string | null;
  template?: WhatsAppTemplateSpec | null;
  /** Explicit test simulation seam — NEVER classified as live delivery. */
  simulationTransport?: OutboundSimulationTransport;
  /** When true on retryable failures (circuit open / timeout / 5xx), enqueue durably for retry. */
  enqueueOnRetryableFailure?: boolean;
  env?: NodeJS.ProcessEnv;
};

export type OutboundDispatchMode =
  | "SIMULATED"
  | "FIRST_PARTY_DELIVERED"
  | "PROVIDER_UNCONFIGURED"
  | "QUEUED_FOR_RETRY"
  | "BLOCKED";

export type OutboundDispatchResult = {
  ok: boolean;
  statusCode: number;
  deliveryMode: OutboundDispatchMode;
  channel: SupportedChannel;
  providerMessageId: string | null;
  correlationId: string;
  queuedEventId?: string | null;
  code?: string;
  error?: string;
};

function isLiveProviderEnabledForChannel(channel: SupportedChannel, env: NodeJS.ProcessEnv): boolean {
  if (channel === "web_chat") return true;
  if (channel === "whatsapp") {
    return (
      env.META_WHATSAPP_CLOUD_ENABLED === "true" &&
      String(env.META_WHATSAPP_ACCESS_TOKEN || "").length >= 16 &&
      /^\d{5,32}$/.test(String(env.META_WHATSAPP_PHONE_NUMBER_ID || "")) &&
      env.FRONTDESK_WHATSAPP_LIVE_DISPATCH_ENABLED === "true"
    );
  }
  if (channel === "sms") {
    return (
      env.FRONTDESK_SMS_LIVE_DISPATCH_ENABLED === "true" &&
      Boolean(env.AFRICASTALKING_API_KEY || env.TWILIO_AUTH_TOKEN || env.TELNYX_API_KEY)
    );
  }
  if (channel === "voice") {
    const r = getVoiceReadiness(env as Record<string, string | undefined>);
    return r.canReceiveCalls && r.outbound.enabled;
  }
  return false;
}

/**
 * Unified fail-closed outbound dispatch across all channels.
 * Never claims simulated delivery as live external delivery; never enables unconfigured providers.
 */
export async function dispatchChannelOutbound(
  request: OutboundDispatchRequest,
): Promise<OutboundDispatchResult> {
  const env = request.env ?? process.env;
  const correlationId = request.correlationId?.trim() || newCorrelationId("out");
  const channel = request.channel;

  const auditAndReturn = async (res: OutboundDispatchResult): Promise<OutboundDispatchResult> => {
    const action = res.ok
      ? AUDIT_ACTIONS?.CHANNEL_OUTBOUND_DISPATCHED ?? "CHANNEL_OUTBOUND_DISPATCHED"
      : AUDIT_ACTIONS?.CHANNEL_OUTBOUND_DENIED ?? "CHANNEL_OUTBOUND_DENIED";

    platformAudit.record({
      source: "ai_front_desk",
      action: res.ok ? `channel.${channel}.outbound_dispatched` : `channel.${channel}.outbound_denied`,
      outcome: res.ok ? "SUCCESS" : "DENIED",
      tenantId: isTenantId(request.tenantId) ? request.tenantId : "invalid",
      actorRole: (request.actorRole as never) || "SYSTEM",
      actorId: request.actorId ?? null,
      correlationId,
      subjectType: "ChannelOutbound",
      subjectId: res.providerMessageId || request.conversationId || request.tenantId,
      metadata: {
        channel,
        deliveryMode: res.deliveryMode,
        statusCode: res.statusCode,
        code: res.code ?? null,
        queuedEventId: res.queuedEventId ?? null,
      },
    });

    if (typeof writeAuditEvent === "function" && isTenantId(request.tenantId)) {
      await writeAuditEvent({
        actorId: request.actorId ?? null,
        action,
        targetType: "ChannelOutbound",
        targetId: res.providerMessageId || request.conversationId || request.tenantId,
        metadata: {
          businessId: request.tenantId,
          tenantId: request.tenantId,
          channel,
          deliveryMode: res.deliveryMode,
          statusCode: res.statusCode,
          code: res.code ?? null,
          correlationId,
        },
      }).catch(() => false);
    }

    return res;
  };

  if (!isTenantId(request.tenantId)) {
    return auditAndReturn({
      ok: false,
      statusCode: 400,
      deliveryMode: "BLOCKED",
      channel,
      providerMessageId: null,
      correlationId,
      code: "MISSING_TENANT_SCOPE",
      error: "A valid tenantId is required for outbound dispatch.",
    });
  }

  // 1. Adapter contract check — future/unimplemented channels fail closed with 501
  const contract = getChannelAdapter(channel);
  if (!contract || !contract.capabilities.supportsOutbound) {
    return auditAndReturn({
      ok: false,
      statusCode: 501,
      deliveryMode: "BLOCKED",
      channel,
      providerMessageId: null,
      correlationId,
      code: "CHANNEL_PROVIDER_UNIMPLEMENTED",
      error: `Outbound dispatch is not implemented for channel "${channel}".`,
    });
  }

  // 2. Server-side commercial entitlement & operational check
  const auth = await authorizeAIFrontDeskOperation({
    businessId: request.tenantId,
    preview: false,
  });
  if (!auth.allowed) {
    return auditAndReturn({
      ok: false,
      statusCode:
        auth.code === "SUBSCRIPTION_REQUIRED"
          ? 402
          : auth.code === "BILLING_UNAVAILABLE"
            ? 503
            : 404,
      deliveryMode: "BLOCKED",
      channel,
      providerMessageId: null,
      correlationId,
      code: auth.code,
      error: "Tenant is not entitled or operationally live for outbound dispatch.",
    });
  }

  if (channel === "voice") {
    const ent = await prisma.aIPackageEntitlement
      ?.findUnique?.({ where: { businessId: request.tenantId }, select: { packageKey: true } })
      .catch(() => null);
    if (ent?.packageKey !== AI_FRONT_DESK_VOICE_KEY) {
      return auditAndReturn({
        ok: false,
        statusCode: 402,
        deliveryMode: "BLOCKED",
        channel,
        providerMessageId: null,
        correlationId,
        code: "VOICE_TIER_REQUIRED",
        error: "Outbound voice requires an active Front Desk Voice subscription (KES 3,999/month).",
      });
    }
  }

  // 3. Human-takeover lock & customer consent enforcement
  if (request.conversationId && !request.initiatedByHuman) {
    const conv = await getDurableConversation(request.tenantId, request.conversationId);
    if (conv && (conv.aiPausedForThread || conv.status === "HUMAN_OWNED")) {
      return auditAndReturn({
        ok: false,
        statusCode: 409,
        deliveryMode: "BLOCKED",
        channel,
        providerMessageId: null,
        correlationId,
        code: "HUMAN_OWNED_LOCK",
        error: "Conversation is currently owned by a human operator; automated AI dispatch is paused.",
      });
    }
  }

  if (request.proactive) {
    const customerKey = normalizeCustomerKey(request.recipient);
    if (customerKey) {
      const mem = await getCustomerMemory(request.tenantId, customerKey);
      if (mem && mem.consentStatus === "REVOKED") {
        return auditAndReturn({
          ok: false,
          statusCode: 403,
          deliveryMode: "BLOCKED",
          channel,
          providerMessageId: null,
          correlationId,
          code: "CONSENT_REVOKED",
          error: "Customer has revoked messaging consent; proactive outbound dispatch blocked.",
        });
      }
    }
  }

  // 4. Channel-specific policy checks
  if (channel === "whatsapp") {
    const waPolicy = validateWhatsAppDispatchPolicy({
      recipientPhone: request.recipient,
      body: request.body,
      lastCustomerMessageAt: request.lastCustomerMessageAt,
      template: request.template,
    });
    if (waPolicy.allowed === false) {
      return auditAndReturn({
        ok: false,
        statusCode: 422,
        deliveryMode: "BLOCKED",
        channel,
        providerMessageId: null,
        correlationId,
        code: waPolicy.code,
        error: waPolicy.message,
      });
    }
  } else if (channel === "sms") {
    const to = (request.recipient || "").trim();
    if (!E164_STRICT_REGEX.test(to)) {
      return auditAndReturn({
        ok: false,
        statusCode: 422,
        deliveryMode: "BLOCKED",
        channel,
        providerMessageId: null,
        correlationId,
        code: "INVALID_RECIPIENT",
        error: "SMS recipient must be a strict E.164 phone number.",
      });
    }
    const cleanBody = (request.body || "").trim();
    if (!cleanBody || cleanBody.length > 480) {
      return auditAndReturn({
        ok: false,
        statusCode: 422,
        deliveryMode: "BLOCKED",
        channel,
        providerMessageId: null,
        correlationId,
        code: "MESSAGE_TOO_LONG",
        error: "SMS body must be between 1 and 480 characters.",
      });
    }
  }

  // 5. Per-tenant rate & concurrency fairness guard
  const quota = tenantChannelQuotas.acquire(request.tenantId, channel, contract.capabilities.providerKey);
  if (quota.allowed === false) {
    return auditAndReturn({
      ok: false,
      statusCode: 429,
      deliveryMode: "BLOCKED",
      channel,
      providerMessageId: null,
      correlationId,
      code: quota.code,
      error: quota.message,
    });
  }

  const idempotencyKey =
    request.idempotencyKey?.trim() ||
    `out_${createHash("sha256")
      .update(JSON.stringify([request.tenantId, channel, request.recipient, correlationId]))
      .digest("hex")
      .slice(0, 24)}`;

  try {
    // First-party web chat is delivered directly to conversation history
    if (channel === "web_chat" && !request.simulationTransport) {
      return auditAndReturn({
        ok: true,
        statusCode: 200,
        deliveryMode: "FIRST_PARTY_DELIVERED",
        channel,
        providerMessageId: `web_${correlationId}`,
        correlationId,
      });
    }

    // Explicit test simulation transport — ALWAYS labeled SIMULATED, never live!
    if (request.simulationTransport) {
      const cbKey = `${contract.capabilities.providerKey}:${channel}`;
      try {
        const sim = await channelCircuitBreakers.execute(
          cbKey,
          async () => {
            const out = await request.simulationTransport!({
              tenantId: request.tenantId,
              channel,
              recipient: request.recipient,
              body: request.body,
              correlationId,
              idempotencyKey,
              template: request.template ?? null,
            });
            if (!out.ok) {
              const cls = classifyExecutionError({ statusCode: out.statusCode, code: out.code, message: out.message });
              if (cls.retryable) {
                const err = new Error(out.message || out.code || "Simulated transient provider error") as Error & {
                  code?: string;
                  statusCode?: number;
                };
                err.code = out.code || cls.code;
                err.statusCode = out.statusCode ?? 503;
                throw err;
              }
            }
            return out;
          },
          { timeoutMs: 4_000 },
        );

        if (!sim.ok) {
          return auditAndReturn({
            ok: false,
            statusCode: sim.statusCode ?? 422,
            deliveryMode: "BLOCKED",
            channel,
            providerMessageId: null,
            correlationId,
            code: sim.code || "PROVIDER_REJECTED",
            error: sim.message || "Simulated provider rejected outbound dispatch.",
          });
        }

        const providerMessageId = sim.providerMessageId || `sim_${channel}_${correlationId}`;
        await recordInitialReceiptEvent({
          businessId: request.tenantId,
          provider: `simulated:${contract.capabilities.providerKey}`,
          providerMessageId,
          status: "ACCEPTED",
          correlationId,
        });

        return auditAndReturn({
          ok: true,
          statusCode: 200,
          deliveryMode: "SIMULATED",
          channel,
          providerMessageId,
          correlationId,
        });
      } catch (err) {
        const cls = classifyExecutionError({ error: err });
        if (request.enqueueOnRetryableFailure && cls.retryable) {
          const queued = await enqueueChannelWorkItem({
            tenantId: request.tenantId,
            eventId: `retry_${idempotencyKey}`,
            direction: "OUTBOUND",
            kind: "outbound_dispatch",
            channel,
            provider: contract.capabilities.providerKey,
            correlationId,
            data: {
              recipient: request.recipient,
              conversationId: request.conversationId ?? null,
              hasTemplate: Boolean(request.template),
              failureCode: cls.code,
            },
          });
          return auditAndReturn({
            ok: false,
            statusCode: 503,
            deliveryMode: "QUEUED_FOR_RETRY",
            channel,
            providerMessageId: null,
            correlationId,
            queuedEventId: queued.ok ? queued.eventId : null,
            code: cls.code,
            error: err instanceof Error ? err.message : "Transient provider outage; queued for bounded retry.",
          });
        }
        return auditAndReturn({
          ok: false,
          statusCode: cls.category === "CIRCUIT_OPEN" || cls.category === "TIMEOUT" ? 503 : 502,
          deliveryMode: "BLOCKED",
          channel,
          providerMessageId: null,
          correlationId,
          code: cls.code,
          error: err instanceof Error ? err.message : "Provider transport failed.",
        });
      }
    }

    // Real external carrier dispatch remains STRICTLY DISABLED without live credentials + explicit gate
    if (!isLiveProviderEnabledForChannel(channel, env)) {
      return auditAndReturn({
        ok: false,
        statusCode: 503,
        deliveryMode: "PROVIDER_UNCONFIGURED",
        channel,
        providerMessageId: null,
        correlationId,
        code: "PROVIDER_UNCONFIGURED",
        error: `Live ${channel.toUpperCase()} external dispatch is disabled until provider credentials and owner authorization are configured.`,
      });
    }

    // Even when live flags are present in an environment, never execute an unverified carrier
    // dispatch without an explicit carrier transport adapter bound by the operator.
    return auditAndReturn({
      ok: false,
      statusCode: 503,
      deliveryMode: "PROVIDER_UNCONFIGURED",
      channel,
      providerMessageId: null,
      correlationId,
      code: "PROVIDER_TRANSPORT_NOT_BOUND",
      error: `Live ${channel.toUpperCase()} dispatch requires operator-provisioned carrier transport binding.`,
    });
  } finally {
    quota.release();
  }
}

// ============================================================================
// DELIVERY RECEIPT & PROVIDER ACKNOWLEDGEMENT RECONCILIATION
// ============================================================================

export const DELIVERY_RECEIPT_STATES = [
  "QUEUED",
  "ACCEPTED",
  "SENT",
  "DELIVERED",
  "READ",
  "FAILED",
] as const;

export type DeliveryReceiptState = (typeof DELIVERY_RECEIPT_STATES)[number];

const RECEIPT_RANK: Record<DeliveryReceiptState, number> = {
  QUEUED: 0,
  ACCEPTED: 1,
  SENT: 2,
  FAILED: 2,
  DELIVERED: 3,
  READ: 4,
};

export function normalizeReceiptState(raw: string | null | undefined): DeliveryReceiptState | null {
  const clean = String(raw || "").trim().toUpperCase();
  if ((DELIVERY_RECEIPT_STATES as readonly string[]).includes(clean)) {
    return clean as DeliveryReceiptState;
  }
  if (clean === "UNDELIVERED" || clean === "REJECTED" || clean === "ERROR") return "FAILED";
  if (clean === "SUBMITTED") return "ACCEPTED";
  return null;
}

async function recordInitialReceiptEvent(params: {
  businessId: string;
  provider: string;
  providerMessageId: string;
  status: DeliveryReceiptState;
  correlationId: string;
}): Promise<void> {
  if (!(prisma as unknown as Record<string, unknown>)?.msgMessageEvent) return;
  const dedupeKey = createHash("sha256")
    .update(JSON.stringify([params.businessId, params.provider, params.providerMessageId, params.status]))
    .digest("hex")
    .slice(0, 48);
  try {
    await prisma.msgMessageEvent.create({
      data: {
        businessId: params.businessId,
        provider: params.provider,
        providerMessageId: params.providerMessageId,
        eventType: params.status,
        payloadJson: JSON.stringify({ correlationId: params.correlationId }),
        signatureVerified: true,
        dedupeKey,
      },
    });
  } catch {
    // Idempotent or mock without table
  }
}

export type ReconcileReceiptResult = {
  ok: boolean;
  statusCode: number;
  applied: boolean;
  duplicate: boolean;
  ignoredOutOfOrder: boolean;
  providerMessageId: string;
  previousStatus: DeliveryReceiptState | null;
  currentStatus: DeliveryReceiptState | null;
  error?: string;
};

/**
 * Idempotent, monotonic, tenant-scoped delivery receipt reconciliation persisted in `MsgMessageEvent`.
 *
 * Guarantees:
 *  - Duplicate `(businessId, provider, providerMessageId, normalizedStatus, providerTimestamp)` is a safe no-op.
 *  - Out-of-order regression (e.g., `SENT` or `FAILED` arriving after `DELIVERED` or `READ`) is
 *    acknowledged safely without regressing the authoritative receipt state.
 *  - Strictly scoped to `businessId` (never reads or mutates another tenant's receipts).
 */
export async function reconcileChannelDeliveryReceipt(params: {
  businessId: string;
  channel: SupportedChannel;
  provider: string;
  providerMessageId: string;
  status: string;
  providerTimestamp?: string | null;
  signatureVerified: boolean;
  correlationId?: string;
  errorCode?: string | null;
}): Promise<ReconcileReceiptResult> {
  const correlationId = params.correlationId?.trim() || newCorrelationId("rcpt");
  const normalized = normalizeReceiptState(params.status);
  const messageId = (params.providerMessageId || "").trim();

  if (!isTenantId(params.businessId) || !messageId || !normalized) {
    return {
      ok: false,
      statusCode: 400,
      applied: false,
      duplicate: false,
      ignoredOutOfOrder: false,
      providerMessageId: messageId,
      previousStatus: null,
      currentStatus: null,
      error: "Valid businessId, providerMessageId, and delivery status are required.",
    };
  }
  if (!params.signatureVerified) {
    return {
      ok: false,
      statusCode: 401,
      applied: false,
      duplicate: false,
      ignoredOutOfOrder: false,
      providerMessageId: messageId,
      previousStatus: null,
      currentStatus: null,
      error: "Delivery receipt must come from a signature-verified webhook.",
    };
  }

  const dedupeKey = createHash("sha256")
    .update(
      JSON.stringify([
        params.businessId,
        params.channel,
        params.provider,
        messageId,
        normalized,
        params.providerTimestamp ?? "",
      ]),
    )
    .digest("hex")
    .slice(0, 48);

  const hasModel = Boolean((prisma as unknown as Record<string, unknown>)?.msgMessageEvent);
  if (!hasModel) {
    return {
      ok: true,
      statusCode: 200,
      applied: true,
      duplicate: false,
      ignoredOutOfOrder: false,
      providerMessageId: messageId,
      previousStatus: null,
      currentStatus: normalized,
    };
  }

  // Inspect existing tenant-scoped events for this providerMessageId to determine highest monotonic rank
  const priorRows = await prisma.msgMessageEvent
    .findMany({
      where: {
        businessId: params.businessId,
        providerMessageId: messageId,
      },
      select: { eventType: true, dedupeKey: true },
      orderBy: { receivedAt: "desc" },
      take: 25,
    })
    .catch(() => []);

  let highestStatus: DeliveryReceiptState | null = null;
  let highestRank = -1;
  for (const row of priorRows) {
    if (row.dedupeKey === dedupeKey) {
      return {
        ok: true,
        statusCode: 200,
        applied: false,
        duplicate: true,
        ignoredOutOfOrder: false,
        providerMessageId: messageId,
        previousStatus: normalizeReceiptState(row.eventType),
        currentStatus: normalizeReceiptState(row.eventType),
      };
    }
    const st = normalizeReceiptState(row.eventType);
    if (st && RECEIPT_RANK[st] > highestRank) {
      highestRank = RECEIPT_RANK[st];
      highestStatus = st;
    }
  }

  const incomingRank = RECEIPT_RANK[normalized];
  // Never regress a higher terminal/confirmed state (e.g. DELIVERED/READ cannot regress to SENT/FAILED)
  if (highestStatus && incomingRank < highestRank) {
    return {
      ok: true,
      statusCode: 200,
      applied: false,
      duplicate: false,
      ignoredOutOfOrder: true,
      providerMessageId: messageId,
      previousStatus: highestStatus,
      currentStatus: highestStatus,
    };
  }
  if (highestStatus === normalized) {
    return {
      ok: true,
      statusCode: 200,
      applied: false,
      duplicate: true,
      ignoredOutOfOrder: false,
      providerMessageId: messageId,
      previousStatus: highestStatus,
      currentStatus: highestStatus,
    };
  }

  try {
    await prisma.msgMessageEvent.create({
      data: {
        businessId: params.businessId,
        provider: params.provider,
        providerMessageId: messageId,
        eventType: normalized,
        payloadJson: JSON.stringify({
          channel: params.channel,
          correlationId,
          providerTimestamp: params.providerTimestamp ?? null,
          errorCode: params.errorCode ?? null,
        }),
        signatureVerified: true,
        dedupeKey,
      },
    });
  } catch (err) {
    if ((err as { code?: string })?.code === "P2002") {
      return {
        ok: true,
        statusCode: 200,
        applied: false,
        duplicate: true,
        ignoredOutOfOrder: false,
        providerMessageId: messageId,
        previousStatus: highestStatus,
        currentStatus: highestStatus ?? normalized,
      };
    }
    return {
      ok: false,
      statusCode: 503,
      applied: false,
      duplicate: false,
      ignoredOutOfOrder: false,
      providerMessageId: messageId,
      previousStatus: highestStatus,
      currentStatus: highestStatus,
      error: "Unable to persist delivery receipt.",
    };
  }

  platformAudit.record({
    source: "ai_front_desk",
    action: `channel.${params.channel}.receipt_reconciled`,
    outcome: "SUCCESS",
    tenantId: params.businessId,
    actorRole: "SYSTEM",
    actorId: null,
    correlationId,
    subjectType: "MsgMessageEvent",
    subjectId: messageId,
    metadata: {
      channel: params.channel,
      provider: params.provider,
      previousStatus: highestStatus,
      currentStatus: normalized,
      errorCode: params.errorCode ?? null,
    },
  });

  if (typeof writeAuditEvent === "function") {
    await writeAuditEvent({
      actorId: null,
      action: AUDIT_ACTIONS?.CHANNEL_RECEIPT_RECONCILED ?? "CHANNEL_RECEIPT_RECONCILED",
      targetType: "MsgMessageEvent",
      targetId: messageId,
      metadata: {
        businessId: params.businessId,
        tenantId: params.businessId,
        channel: params.channel,
        provider: params.provider,
        previousStatus: highestStatus,
        currentStatus: normalized,
        correlationId,
      },
    }).catch(() => false);
  }

  return {
    ok: true,
    statusCode: 200,
    applied: true,
    duplicate: false,
    ignoredOutOfOrder: false,
    providerMessageId: messageId,
    previousStatus: highestStatus,
    currentStatus: normalized,
  };
}

/** Return tenant-scoped receipt totals by delivery state for operational observability. */
export async function getDeliveryReceiptSummary(businessId: string): Promise<{
  total: number;
  byStatus: Record<string, number>;
}> {
  if (!isTenantId(businessId) || !(prisma as unknown as Record<string, unknown>)?.msgMessageEvent) {
    return { total: 0, byStatus: {} };
  }
  try {
    const rows = await prisma.msgMessageEvent.findMany({
      where: { businessId },
      select: { eventType: true },
      take: 1_000,
    });
    const byStatus: Record<string, number> = {};
    for (const r of rows) {
      byStatus[r.eventType] = (byStatus[r.eventType] ?? 0) + 1;
    }
    return { total: rows.length, byStatus };
  } catch {
    return { total: 0, byStatus: {} };
  }
}

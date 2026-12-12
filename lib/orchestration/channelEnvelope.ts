/**
 * JATA AFTERCALL — Unified Multi-Channel Event Envelope & Adapter Contract Registry.
 *
 * Defines ONE canonical envelope and ONE reusable adapter contract across all supported
 * and future channels (`web_chat`, `whatsapp`, `sms`, `voice`, and future `email`) so no
 * channel can ever bypass tenant resolution, replay protection, authorization, quota
 * governance, idempotency, or durable audit boundaries.
 *
 * Honesty invariant:
 *  - Declaring a channel adapter contract (e.g. `email`) NEVER implies a live provider
 *    integration exists. Every adapter declares `adapterImplemented`,
 *    `providerIntegrationImplemented`, and `liveDispatchGate` explicitly.
 */

import {
  deriveIdempotencyKey,
  isTenantId,
  newCorrelationId,
  type JataActorRole,
} from "@/lib/integration/contracts";
import type { FrontDeskTierKey } from "@/lib/frontDeskTiers";

export const SUPPORTED_CHANNELS = [
  "web_chat",
  "whatsapp",
  "sms",
  "voice",
  "email",
] as const;

export type SupportedChannel = (typeof SUPPORTED_CHANNELS)[number];

export function isSupportedChannel(value: unknown): value is SupportedChannel {
  return typeof value === "string" && (SUPPORTED_CHANNELS as readonly string[]).includes(value);
}

export type ChannelEventType =
  | "inbound_message"
  | "delivery_receipt"
  | "call_event"
  | "handoff_signal";

export type ChannelAuthMethod =
  | "hmac_sha256"
  | "ed25519"
  | "session"
  | "public_storefront"
  | "system_internal";

export type ChannelAuthenticatedSource = {
  method: ChannelAuthMethod;
  verified: boolean;
  actorRole: JataActorRole;
  actorId: string | null;
  /** Identifies which rotation key verified the webhook ("primary" | "previous"). */
  keyVersion?: "primary" | "previous" | null;
  /** Exact channel resolution mechanism used before business processing. */
  resolvedVia?: string | null;
};

export type ChannelInboundEventEnvelope = {
  /** Deterministic or provider-assigned event identifier (used for idempotency). */
  eventId: string;
  /** Authoritative tenant (Business.id) — resolved fail-closed BEFORE execution. */
  tenantId: string;
  channel: SupportedChannel;
  /** Provider key (e.g. "meta_whatsapp_cloud", "sms_gateway", "telnyx_voice", "jata_web", "unimplemented"). */
  provider: string;
  eventType: ChannelEventType;
  direction: "INBOUND" | "OUTBOUND";
  /** ISO-8601 UTC timestamp of event emission. */
  timestamp: string;
  /** End-to-end correlation identifier propagated across logs, audit, queue, and outbox. */
  correlationId: string;
  /** Deterministic idempotency key for duplicate suppression. */
  idempotencyKey: string;
  authenticatedSource: ChannelAuthenticatedSource;
  sender: {
    externalId?: string | null;
    phone?: string | null;
    email?: string | null;
    displayName?: string | null;
  };
  recipient: {
    phoneNumberId?: string | null;
    channelAddress?: string | null;
    shortCode?: string | null;
    senderId?: string | null;
  };
  payload: Record<string, unknown>;
};

export type EnvelopeValidationResult =
  | { ok: true; envelope: ChannelInboundEventEnvelope }
  | { ok: false; code: "INVALID_ENVELOPE" | "MISSING_TENANT_SCOPE" | "UNAUTHENTICATED_SOURCE" | "REPLAY_WINDOW_EXCEEDED"; message: string };

const DEFAULT_REPLAY_WINDOW_SEC = 300;
const MAX_FUTURE_SKEW_SEC = 60;

/**
 * Validate an optional webhook timestamp header (Unix seconds, Unix ms, or ISO-8601)
 * against a strict replay window. Rejects stale or excessively future timestamps.
 */
export function validateWebhookTimestampWindow(
  rawHeader: string | null | undefined,
  options: { nowMs?: number; maxAgeSec?: number; maxFutureSkewSec?: number; required?: boolean } = {},
): { ok: true; timestampIso: string } | { ok: false; code: "INVALID_TIMESTAMP" | "REPLAY_WINDOW_EXCEEDED"; message: string } {
  const nowMs = options.nowMs ?? Date.now();
  const maxAgeSec = options.maxAgeSec ?? DEFAULT_REPLAY_WINDOW_SEC;
  const maxFutureSkewSec = options.maxFutureSkewSec ?? MAX_FUTURE_SKEW_SEC;

  if (!rawHeader || !rawHeader.trim()) {
    if (options.required) {
      return { ok: false, code: "INVALID_TIMESTAMP", message: "Webhook timestamp header is required." };
    }
    return { ok: true, timestampIso: new Date(nowMs).toISOString() };
  }

  const trimmed = rawHeader.trim();
  let parsedMs: number;
  if (/^\d{10}$/.test(trimmed)) {
    parsedMs = Number(trimmed) * 1000;
  } else if (/^\d{13}$/.test(trimmed)) {
    parsedMs = Number(trimmed);
  } else {
    parsedMs = Date.parse(trimmed);
  }

  if (!Number.isFinite(parsedMs) || parsedMs <= 0) {
    return { ok: false, code: "INVALID_TIMESTAMP", message: "Webhook timestamp header is malformed." };
  }

  const ageSec = (nowMs - parsedMs) / 1000;
  if (ageSec > maxAgeSec) {
    return {
      ok: false,
      code: "REPLAY_WINDOW_EXCEEDED",
      message: `Webhook timestamp exceeded maximum replay window (${maxAgeSec}s).`,
    };
  }
  if (ageSec < -maxFutureSkewSec) {
    return {
      ok: false,
      code: "REPLAY_WINDOW_EXCEEDED",
      message: `Webhook timestamp is too far in the future (>${maxFutureSkewSec}s skew).`,
    };
  }

  return { ok: true, timestampIso: new Date(parsedMs).toISOString() };
}

/** Construct a normalized, correlation-tagged inbound channel envelope. */
export function buildChannelInboundEnvelope(input: {
  eventId?: string | null;
  tenantId: string;
  channel: SupportedChannel;
  provider: string;
  eventType: ChannelEventType;
  direction?: "INBOUND" | "OUTBOUND";
  timestamp?: string | null;
  correlationId?: string | null;
  idempotencyKey?: string | null;
  authenticatedSource: ChannelAuthenticatedSource;
  sender?: ChannelInboundEventEnvelope["sender"];
  recipient?: ChannelInboundEventEnvelope["recipient"];
  payload: Record<string, unknown>;
}): ChannelInboundEventEnvelope {
  const correlationId = input.correlationId?.trim() || newCorrelationId("ch");
  const timestamp = input.timestamp?.trim() || new Date().toISOString();
  const eventId =
    input.eventId?.trim() ||
    deriveIdempotencyKey([
      "chev",
      input.tenantId,
      input.channel,
      input.provider,
      input.eventType,
      correlationId,
    ]);
  const idempotencyKey =
    input.idempotencyKey?.trim() ||
    deriveIdempotencyKey([
      "chidem",
      input.tenantId,
      input.channel,
      input.eventType,
      eventId,
    ]);

  return {
    eventId,
    tenantId: input.tenantId.trim(),
    channel: input.channel,
    provider: input.provider.trim(),
    eventType: input.eventType,
    direction: input.direction ?? "INBOUND",
    timestamp,
    correlationId,
    idempotencyKey,
    authenticatedSource: input.authenticatedSource,
    sender: input.sender ?? {},
    recipient: input.recipient ?? {},
    payload: input.payload ?? {},
  };
}

/** Fail-closed validator for unified channel event envelopes. */
export function validateChannelInboundEnvelope(
  envelope: Partial<ChannelInboundEventEnvelope> | null | undefined,
  options: { nowMs?: number; enforceReplayWindow?: boolean; maxAgeSec?: number } = {},
): EnvelopeValidationResult {
  if (!envelope || typeof envelope !== "object") {
    return { ok: false, code: "INVALID_ENVELOPE", message: "Channel event envelope is required." };
  }
  if (!isTenantId(envelope.tenantId)) {
    return { ok: false, code: "MISSING_TENANT_SCOPE", message: "Envelope requires a resolved tenantId before business processing." };
  }
  if (!isSupportedChannel(envelope.channel)) {
    return { ok: false, code: "INVALID_ENVELOPE", message: "Unsupported channel in event envelope." };
  }
  if (!envelope.provider || typeof envelope.provider !== "string" || !envelope.provider.trim()) {
    return { ok: false, code: "INVALID_ENVELOPE", message: "Envelope provider is required." };
  }
  if (!envelope.eventId || typeof envelope.eventId !== "string" || !envelope.eventId.trim()) {
    return { ok: false, code: "INVALID_ENVELOPE", message: "Envelope eventId is required." };
  }
  if (!envelope.correlationId || typeof envelope.correlationId !== "string" || !envelope.correlationId.trim()) {
    return { ok: false, code: "INVALID_ENVELOPE", message: "Envelope correlationId is required." };
  }
  if (!envelope.idempotencyKey || typeof envelope.idempotencyKey !== "string" || !envelope.idempotencyKey.trim()) {
    return { ok: false, code: "INVALID_ENVELOPE", message: "Envelope idempotencyKey is required." };
  }
  if (!envelope.authenticatedSource || envelope.authenticatedSource.verified !== true) {
    return {
      ok: false,
      code: "UNAUTHENTICATED_SOURCE",
      message: "Envelope authenticatedSource must be verified before business processing.",
    };
  }
  if (options.enforceReplayWindow) {
    const tsCheck = validateWebhookTimestampWindow(envelope.timestamp, {
      nowMs: options.nowMs,
      maxAgeSec: options.maxAgeSec,
      required: true,
    });
    if (tsCheck.ok === false) {
      return {
        ok: false,
        code: tsCheck.code === "REPLAY_WINDOW_EXCEEDED" ? "REPLAY_WINDOW_EXCEEDED" : "INVALID_ENVELOPE",
        message: tsCheck.message,
      };
    }
  }
  if (!envelope.payload || typeof envelope.payload !== "object" || Array.isArray(envelope.payload)) {
    return { ok: false, code: "INVALID_ENVELOPE", message: "Envelope payload must be a JSON object." };
  }

  return { ok: true, envelope: envelope as ChannelInboundEventEnvelope };
}

// ============================================================================
// REUSABLE CHANNEL ADAPTER CONTRACT & CAPABILITY DECLARATIONS
// ============================================================================

export type ChannelLiveDispatchGate =
  | "FIRST_PARTY_ACTIVE"
  | "CREDENTIALS_AND_APPROVAL_REQUIRED"
  | "VOICE_TIER_AND_TELNYX_KYC_REQUIRED"
  | "PROVIDER_UNIMPLEMENTED";

export type ChannelCapabilityDeclaration = {
  channel: SupportedChannel;
  displayName: string;
  providerKey: string;
  /** True when the JATA adapter contract, auth boundary, and routing layer are implemented. */
  adapterImplemented: boolean;
  /** True only when a real external provider transport is implemented in code (never implies configured). */
  providerIntegrationImplemented: boolean;
  minimumTierKey: FrontDeskTierKey;
  includedInStarterKES499: boolean;
  requiresPerTenantBinding: boolean;
  supportsInbound: boolean;
  supportsOutbound: boolean;
  supportsDeliveryReceipts: boolean;
  supportsMedia: boolean;
  supportsHumanTransfer: boolean;
  supportsTemplates: boolean;
  supportsSecretRotation: boolean;
  maxPayloadBytes: number;
  maxMessageChars: number;
  liveDispatchGate: ChannelLiveDispatchGate;
  honestLimitationNote: string;
};

export type ChannelTenantBindingCheck =
  | { ok: true; businessId: string; resolvedVia: string }
  | { ok: false; statusCode: 400 | 403 | 404 | 409 | 501 | 503; code: string; error: string };

export type ChannelAdapterContract = {
  capabilities: ChannelCapabilityDeclaration;
  resolveTenantBinding?: (input: Record<string, unknown>) => Promise<ChannelTenantBindingCheck>;
};

const adapterRegistry = new Map<SupportedChannel, ChannelAdapterContract>();

export function registerChannelAdapter(contract: ChannelAdapterContract): void {
  if (!contract?.capabilities || !isSupportedChannel(contract.capabilities.channel)) {
    throw new Error("Invalid channel adapter contract.");
  }
  adapterRegistry.set(contract.capabilities.channel, contract);
}

export function getChannelAdapter(channel: SupportedChannel): ChannelAdapterContract | null {
  return adapterRegistry.get(channel) ?? null;
}

export function listChannelAdapterContracts(): ChannelCapabilityDeclaration[] {
  return SUPPORTED_CHANNELS.map((ch) => adapterRegistry.get(ch)?.capabilities).filter(
    (item): item is ChannelCapabilityDeclaration => Boolean(item),
  );
}

/**
 * Default adapter capability declarations registered at module initialization.
 * `lib/frontdesk-channels/adapters.ts` enriches `whatsapp` and `sms` with their
 * live Prisma binding resolvers while preserving these strict capability boundaries.
 */
const DEFAULT_CHANNEL_CONTRACTS: ChannelCapabilityDeclaration[] = [
  {
    channel: "web_chat",
    displayName: "Website Chat & Internal Conversations",
    providerKey: "jata_web_chat",
    adapterImplemented: true,
    providerIntegrationImplemented: true,
    minimumTierKey: "AI_BUSINESS_FRONT_DESK",
    includedInStarterKES499: true,
    requiresPerTenantBinding: true,
    supportsInbound: true,
    supportsOutbound: true,
    supportsDeliveryReceipts: false,
    supportsMedia: false,
    supportsHumanTransfer: true,
    supportsTemplates: false,
    supportsSecretRotation: false,
    maxPayloadBytes: 32_768,
    maxMessageChars: 2_000,
    liveDispatchGate: "FIRST_PARTY_ACTIVE",
    honestLimitationNote: "First-party web conversation channel governed by Business entitlement and publication state.",
  },
  {
    channel: "whatsapp",
    displayName: "WhatsApp Business Cloud",
    providerKey: "meta_whatsapp_cloud",
    adapterImplemented: true,
    providerIntegrationImplemented: true,
    minimumTierKey: "AI_BUSINESS_FRONT_DESK",
    includedInStarterKES499: true,
    requiresPerTenantBinding: true,
    supportsInbound: true,
    supportsOutbound: true,
    supportsDeliveryReceipts: true,
    supportsMedia: false,
    supportsHumanTransfer: true,
    supportsTemplates: true,
    supportsSecretRotation: true,
    maxPayloadBytes: 65_536,
    maxMessageChars: 4_096,
    liveDispatchGate: "CREDENTIALS_AND_APPROVAL_REQUIRED",
    honestLimitationNote: "Live Meta Cloud dispatch stays disabled until credentials, approved templates, and owner authorization are provisioned.",
  },
  {
    channel: "sms",
    displayName: "Two-Way SMS Continuity",
    providerKey: "sms_gateway",
    adapterImplemented: true,
    providerIntegrationImplemented: false,
    minimumTierKey: "AI_BUSINESS_FRONT_DESK",
    includedInStarterKES499: true,
    requiresPerTenantBinding: true,
    supportsInbound: true,
    supportsOutbound: true,
    supportsDeliveryReceipts: true,
    supportsMedia: false,
    supportsHumanTransfer: true,
    supportsTemplates: false,
    supportsSecretRotation: true,
    maxPayloadBytes: 32_768,
    maxMessageChars: 480,
    liveDispatchGate: "CREDENTIALS_AND_APPROVAL_REQUIRED",
    honestLimitationNote: "Per-tenant MsgChannelConnection/MsgSenderId binding enforced; live carrier dispatch disabled until SMS provider credentials are provisioned.",
  },
  {
    channel: "voice",
    displayName: "AI Telephone Receptionist (Telnyx)",
    providerKey: "telnyx_voice",
    adapterImplemented: true,
    providerIntegrationImplemented: true,
    minimumTierKey: "AI_FRONT_DESK_VOICE",
    includedInStarterKES499: false,
    requiresPerTenantBinding: true,
    supportsInbound: true,
    supportsOutbound: true,
    supportsDeliveryReceipts: true,
    supportsMedia: true,
    supportsHumanTransfer: true,
    supportsTemplates: false,
    supportsSecretRotation: false,
    maxPayloadBytes: 65_536,
    maxMessageChars: 2_000,
    liveDispatchGate: "VOICE_TIER_AND_TELNYX_KYC_REQUIRED",
    honestLimitationNote: "Requires KES 3,999/mo Voice tier + verified Kenya DID/KYC + Telnyx credentials; real PSTN/SIP calls remain untested without provider credentials.",
  },
  {
    channel: "email",
    displayName: "Email Channel (Contract Only — Provider Unimplemented)",
    providerKey: "email_unimplemented",
    adapterImplemented: true,
    providerIntegrationImplemented: false,
    minimumTierKey: "AI_BUSINESS_FRONT_DESK",
    includedInStarterKES499: true,
    requiresPerTenantBinding: true,
    supportsInbound: false,
    supportsOutbound: false,
    supportsDeliveryReceipts: false,
    supportsMedia: false,
    supportsHumanTransfer: true,
    supportsTemplates: false,
    supportsSecretRotation: true,
    maxPayloadBytes: 131_072,
    maxMessageChars: 10_000,
    liveDispatchGate: "PROVIDER_UNIMPLEMENTED",
    honestLimitationNote: "Reusable adapter contract registered under identical tenant/auth/quota boundaries; no SMTP/inbound email provider integration is implemented or enabled.",
  },
];

for (const capabilities of DEFAULT_CHANNEL_CONTRACTS) {
  registerChannelAdapter({
    capabilities,
    ...(capabilities.channel === "email"
      ? {
          resolveTenantBinding: async () => ({
            ok: false,
            statusCode: 501,
            code: "CHANNEL_PROVIDER_UNIMPLEMENTED",
            error: "Email provider integration is not implemented yet.",
          }),
        }
      : {}),
  });
}

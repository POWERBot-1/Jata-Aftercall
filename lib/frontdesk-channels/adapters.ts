/**
 * JATA AFTERCALL — Omnichannel AI Business Front Desk Adapters & Commercial Tier Readiness Matrix.
 *
 * Bridges Website Chat, WhatsApp Business Cloud, SMS, and Telephone Voice into the single
 * tenant-isolated, server-entitled AI Business Front Desk runtime with:
 *  - Cross-channel customer identity & consent-aware memory continuity by normalized phone
 *  - Fail-closed webhook signature verification (HMAC-SHA256)
 *  - Provider message-id deduplication (`externalMessageId`) preventing replay duplication
 *  - Strict server-side subscription & tier enforcement (never silently upgrading KES 499 to Voice)
 *  - Honest provider readiness reporting (never advertising unconfigured external transports as active)
 */

import { createHmac, timingSafeEqual } from "node:crypto";
import prisma from "@/lib/db";
import { AUDIT_ACTIONS, writeAuditEvent } from "@/lib/audit";
import { normalizeKePhone } from "@/lib/phone";
import { authorizeAIFrontDeskOperation, getAIFrontDeskPublication } from "@/lib/ai-publication";
import {
  AI_FRONT_DESK_PRO_KEY,
  AI_FRONT_DESK_STANDARD_KEY,
  AI_FRONT_DESK_STARTER_KEY,
  AI_FRONT_DESK_VOICE_KEY,
  FRONT_DESK_TIER_PRICING,
  type FrontDeskTierKey,
} from "@/lib/frontDeskTiers";
import { handleAIFrontDeskTurnWithGraph } from "@/lib/frontdesk-graph/orchestratedTurn";
import {
  findDuplicateExternalMessage,
  getCustomerMemory,
  normalizeCustomerKey,
} from "@/lib/frontdesk-memory/store";
import { getVoiceReadiness } from "@/lib/telnyx/voice-readiness";
import { runAssistantTurn } from "@/lib/voice/assistant";
import type { VoiceLanguage } from "@/lib/voice/types";
import { platformAudit } from "@/lib/integration/audit";
import { getChannelAdapter, registerChannelAdapter } from "@/lib/orchestration/channelEnvelope";

export type ChannelReadinessItem = {
  channel: "web_chat" | "whatsapp" | "sms" | "voice";
  label: string;
  includedInStarterKES499: boolean;
  minimumTierKey: FrontDeskTierKey;
  minimumTierLabel: string;
  adapterImplemented: boolean;
  providerStatus: "ACTIVE" | "READY" | "PROVIDER_UNCONFIGURED" | "TIER_UPGRADE_REQUIRED" | "NOT_ENTITLED";
  customerVisibleSummary: string;
  requirements: string[];
};

export type FrontDeskTierAndChannelMatrix = {
  heldTierKey: FrontDeskTierKey | null;
  heldTierPriceKES: number;
  publicationState: string;
  entitled: boolean;
  tiers: Array<{
    key: FrontDeskTierKey;
    name: string;
    priceKES: number;
    durationDays: number;
    highlights: string[];
    current: boolean;
  }>;
  channels: ChannelReadinessItem[];
};

/**
 * Evaluate exact commercial tier boundaries and real provider readiness for a tenant.
 * Never claims an unavailable provider is active; preserves KES 499 Starter semantics.
 */
export async function getFrontDeskChannelReadiness(
  businessId: string,
  env: NodeJS.ProcessEnv = process.env,
): Promise<FrontDeskTierAndChannelMatrix> {
  const [publication, entitlement, business] = await Promise.all([
    getAIFrontDeskPublication(businessId),
    prisma.aIPackageEntitlement
      .findUnique({ where: { businessId }, select: { packageKey: true } })
      .catch(() => null),
    prisma.business
      .findUnique({ where: { id: businessId }, select: { whatsapp: true, phone: true } })
      .catch(() => null),
  ]);

  const rawKey = entitlement?.packageKey;
  const heldTierKey: FrontDeskTierKey | null =
    publication.entitled &&
    rawKey &&
    rawKey in FRONT_DESK_TIER_PRICING
      ? (rawKey as FrontDeskTierKey)
      : publication.entitled
        ? AI_FRONT_DESK_STARTER_KEY
        : null;

  const heldTierPriceKES = heldTierKey
    ? FRONT_DESK_TIER_PRICING[heldTierKey].priceKES
    : FRONT_DESK_TIER_PRICING[AI_FRONT_DESK_STARTER_KEY].priceKES;

  const metaWebhookConfigured =
    String(env.META_WHATSAPP_APP_SECRET || "").length >= 16 &&
    String(env.META_WHATSAPP_VERIFY_TOKEN || "").length >= 16;
  const metaOutboundConfigured =
    metaWebhookConfigured &&
    String(env.META_WHATSAPP_ACCESS_TOKEN || "").length >= 16 &&
    /^\d{5,32}$/.test(String(env.META_WHATSAPP_PHONE_NUMBER_ID || ""));

  const smsWebhookConfigured = String(env.FRONTDESK_SMS_WEBHOOK_SECRET || env.MESSAGING_WEBHOOK_SECRET || "").length >= 16;
  const smsProviderConfigured = Boolean(
    env.AFRICASTALKING_API_KEY || env.TWILIO_AUTH_TOKEN || env.TELNYX_API_KEY,
  );

  const voiceReadiness = getVoiceReadiness(env as Record<string, string | undefined>);
  const hasVoiceTier = heldTierKey === AI_FRONT_DESK_VOICE_KEY;

  const channels: ChannelReadinessItem[] = [
    {
      channel: "web_chat",
      label: "Website Chat & Shareable Link",
      includedInStarterKES499: true,
      minimumTierKey: AI_FRONT_DESK_STARTER_KEY,
      minimumTierLabel: "Front Desk Starter (KES 499/mo)",
      adapterImplemented: true,
      providerStatus: publication.publiclyOperational ? "ACTIVE" : publication.entitled ? "READY" : "NOT_ENTITLED",
      customerVisibleSummary: publication.publiclyOperational
        ? "Live for customers on your business AI page and QR link."
        : publication.entitled
          ? "Ready — publish and switch LIVE to serve customers."
          : "Included in KES 499/month Starter once subscription is verified and published.",
      requirements: ["Published business page", "Verified KES 499+ Front Desk subscription"],
    },
    {
      channel: "whatsapp",
      label: "WhatsApp Business Cloud",
      includedInStarterKES499: true,
      minimumTierKey: AI_FRONT_DESK_STARTER_KEY,
      minimumTierLabel: "Front Desk Starter (KES 499/mo) + Meta Cloud credentials",
      adapterImplemented: true,
      providerStatus: !publication.entitled
        ? "NOT_ENTITLED"
        : metaOutboundConfigured && Boolean(business?.whatsapp)
          ? publication.publiclyOperational
            ? "ACTIVE"
            : "READY"
          : "PROVIDER_UNCONFIGURED",
      customerVisibleSummary:
        metaOutboundConfigured && Boolean(business?.whatsapp)
          ? "Meta WhatsApp webhook & outbound transport configured."
          : "Webhook adapter integrated; live WhatsApp delivery requires Meta Business Cloud credentials and business WhatsApp number provisioning.",
      requirements: [
        "Business WhatsApp number configured",
        "META_WHATSAPP_APP_SECRET + META_WHATSAPP_VERIFY_TOKEN + META_WHATSAPP_ACCESS_TOKEN",
      ],
    },
    {
      channel: "sms",
      label: "Two-Way SMS Continuity",
      includedInStarterKES499: true,
      minimumTierKey: AI_FRONT_DESK_STARTER_KEY,
      minimumTierLabel: "Front Desk Starter (KES 499/mo) + SMS provider",
      adapterImplemented: true,
      providerStatus: !publication.entitled
        ? "NOT_ENTITLED"
        : smsWebhookConfigured && smsProviderConfigured
          ? publication.publiclyOperational
            ? "ACTIVE"
            : "READY"
          : "PROVIDER_UNCONFIGURED",
      customerVisibleSummary:
        smsWebhookConfigured && smsProviderConfigured
          ? "SMS inbound adapter & transport configured with cross-channel phone memory."
          : "Inbound SMS adapter integrated; live outbound SMS requires separately provisioned SMS carrier credentials.",
      requirements: ["FRONTDESK_SMS_WEBHOOK_SECRET", "Configured SMS provider API key & Sender ID"],
    },
    {
      channel: "voice",
      label: "AI Telephone Receptionist",
      includedInStarterKES499: false,
      minimumTierKey: AI_FRONT_DESK_VOICE_KEY,
      minimumTierLabel: "Front Desk Voice (KES 3,999/mo) + Telnyx Kenya DID/KYC",
      adapterImplemented: true,
      providerStatus: !hasVoiceTier
        ? "TIER_UPGRADE_REQUIRED"
        : voiceReadiness.state === "READY"
          ? "ACTIVE"
          : "PROVIDER_UNCONFIGURED",
      customerVisibleSummary: !hasVoiceTier
        ? "Separate tier — requires Front Desk Voice (KES 3,999/month) plus verified Kenya DID & Telnyx KYC."
        : voiceReadiness.state === "READY"
          ? "Telnyx voice reception verified and ready."
          : `Voice tier active; provider state is ${voiceReadiness.state} (${voiceReadiness.operatorMessage}).`,
      requirements: [
        "Front Desk Voice subscription (KES 3,999/month)",
        "Telnyx Kenya DID + KYC verification + Speech STT/TTS credentials",
      ],
    },
  ];

  const tiers = [
    {
      ...FRONT_DESK_TIER_PRICING[AI_FRONT_DESK_STARTER_KEY],
      highlights: [
        "AI Business Brain (products, prices, stock, hours, FAQs, policies)",
        "Website Chat & QR Front Desk + WhatsApp/SMS adapter readiness",
        "Quotations, bookings, leads, follow-ups & human handoff inbox",
        "Consent-aware customer memory & autonomous improvement loop",
      ],
      current: heldTierKey === AI_FRONT_DESK_STARTER_KEY,
    },
    {
      ...FRONT_DESK_TIER_PRICING[AI_FRONT_DESK_STANDARD_KEY],
      highlights: ["Higher monthly conversation volume", "Expanded catalogue & knowledge capacity"],
      current: heldTierKey === AI_FRONT_DESK_STANDARD_KEY,
    },
    {
      ...FRONT_DESK_TIER_PRICING[AI_FRONT_DESK_PRO_KEY],
      highlights: ["High-volume multi-channel operations", "Advanced automation & team seats"],
      current: heldTierKey === AI_FRONT_DESK_PRO_KEY,
    },
    {
      ...FRONT_DESK_TIER_PRICING[AI_FRONT_DESK_VOICE_KEY],
      highlights: [
        "AI Telephone Receptionist (Kiswahili + English STT/TTS)",
        "Requires verified Kenya DID & Telnyx provider readiness",
      ],
      current: heldTierKey === AI_FRONT_DESK_VOICE_KEY,
    },
  ];

  return {
    heldTierKey,
    heldTierPriceKES,
    publicationState: publication.state,
    entitled: publication.entitled,
    tiers,
    channels,
  };
}

/** Verify HMAC-SHA256 webhook signature (`sha256=<hex>` or raw `<hex>`). Fail-closed. */
export function verifyChannelWebhookHmac(rawBody: Buffer | string, signatureHeader: string | null, secret: string): boolean {
  if (!secret || secret.length < 16 || !signatureHeader) return false;
  const cleaned = signatureHeader.trim().replace(/^sha256=/i, "");
  if (!/^[a-f0-9]{64}$/i.test(cleaned)) return false;
  const expected = createHmac("sha256", secret).update(rawBody).digest("hex");
  const a = Buffer.from(cleaned.toLowerCase(), "utf8");
  const b = Buffer.from(expected.toLowerCase(), "utf8");
  return a.length === b.length && timingSafeEqual(a, b);
}

/**
 * Dual-secret zero-downtime HMAC-SHA256 verification for webhook key rotation.
 * Always requires a valid primary secret (>= 16 chars). If verification against primary fails
 * and a valid `previous` secret (>= 16 chars) is configured during rotation, checks `previous`
 * in constant time and reports `keyVersion: "previous"`.
 */
export function verifyChannelWebhookHmacWithRotation(
  rawBody: Buffer | string,
  signatureHeader: string | null,
  secrets: { primary: string; previous?: string | null },
): { valid: boolean; keyVersion: "primary" | "previous" | null } {
  if (!secrets.primary || secrets.primary.length < 16 || !signatureHeader) {
    return { valid: false, keyVersion: null };
  }
  if (verifyChannelWebhookHmac(rawBody, signatureHeader, secrets.primary)) {
    return { valid: true, keyVersion: "primary" };
  }
  const previous = secrets.previous?.trim() || "";
  if (previous.length >= 16 && verifyChannelWebhookHmac(rawBody, signatureHeader, previous)) {
    return { valid: true, keyVersion: "previous" };
  }
  return { valid: false, keyVersion: null };
}

/**
 * Normalize an SMS sender/short-code/number identifier into a canonical lookup token:
 *  - Numeric short codes (3..8 digits, e.g. "22445" or "40123") -> `shortcode:22445`
 *  - Alphanumeric Sender IDs (3..15 chars `[A-Z0-9_-]`, e.g. "SAVANNAH") -> `sender:SAVANNAH`
 *  - Full phone numbers (Kenyan or international E.164) -> `phone:+254...`
 *  - Malformed / unsafe strings -> `null`
 */
export function normalizeSmsIdentifier(input: string | null | undefined): string | null {
  if (!input || typeof input !== "string") return null;
  const trimmed = input.trim();
  if (!trimmed || trimmed.length > 32) return null;

  if (/^\d{3,8}$/.test(trimmed)) {
    return `shortcode:${trimmed}`;
  }

  const e164 = normalizeChannelE164(trimmed);
  if (e164) {
    return `phone:${e164}`;
  }

  const upper = trimmed.toUpperCase();
  if (/^[A-Z0-9][A-Z0-9_-]{2,14}$/.test(upper)) {
    return `sender:${upper}`;
  }

  return null;
}

export type SmsTenantBindingResult =
  | {
      ok: true;
      businessId: string;
      resolvedVia: "msg_channel_connection" | "msg_sender_id";
      matchedIdentifier: string;
    }
  | {
      ok: false;
      statusCode: 400 | 403 | 404 | 409 | 503;
      code:
        | "INVALID_CHANNEL_RECIPIENT"
        | "AMBIGUOUS_CHANNEL_TENANT_MAPPING"
        | "CHANNEL_TENANT_MISMATCH"
        | "CHANNEL_TENANT_UNBOUND"
        | "CHANNEL_LOOKUP_UNAVAILABLE";
      error: string;
    };

function extractSmsConnectionIdentifiers(configJson: string): Set<string> {
  const tokens = new Set<string>();
  try {
    const cfg = JSON.parse(configJson || "{}") as Record<string, unknown>;
    const fields = [
      cfg.shortCode,
      cfg.shortcode,
      cfg.senderId,
      cfg.sender_id,
      cfg.inboundNumber,
      cfg.virtualNumber,
      cfg.phoneNumber,
      cfg.toNumber,
      cfg.msisdn,
    ];
    for (const val of fields) {
      if (typeof val === "string") {
        const norm = normalizeSmsIdentifier(val);
        if (norm) tokens.add(norm);
      }
    }
    if (Array.isArray(cfg.boundSenders)) {
      for (const entry of cfg.boundSenders) {
        if (typeof entry === "string") {
          const norm = normalizeSmsIdentifier(entry);
          if (norm) tokens.add(norm);
        }
      }
    }
  } catch {
    // Malformed configJson yields no valid bindings (fail-closed)
  }
  return tokens;
}

/**
 * Fail-closed per-tenant SMS sender/short-code/number resolver (P2-01).
 *
 * Security invariants:
 *  1. NEVER accepts a bare caller-supplied `businessId` without a verified bound SMS sender,
 *     short-code, or virtual number in `MsgChannelConnection` (`channel: "SMS"`) or active
 *     `MsgSenderId` (`channel: "SMS"`, `status` in `["APPROVED", "ACTIVE"]`).
 *  2. Rejects malformed recipient identifiers with `400 INVALID_CHANNEL_RECIPIENT`.
 *  3. Rejects ambiguous mappings (>1 tenant holding the same short-code/sender/number, or
 *     conflicting `shortCode` vs `toNumber`) with `409 AMBIGUOUS_CHANNEL_TENANT_MAPPING`.
 *  4. Rejects cross-tenant mismatch when explicit `businessId` disagrees with the bound SMS
 *     tenant with `403 CHANNEL_TENANT_MISMATCH`.
 *  5. Rejects unbound senders/numbers with `404 CHANNEL_TENANT_UNBOUND`.
 *  6. Emits PII-free audit evidence on every denied binding attempt.
 */
export async function resolveSmsTenantBinding(params: {
  explicitBusinessId?: string | null;
  toNumber?: string | null;
  shortCode?: string | null;
  senderId?: string | null;
}): Promise<SmsTenantBindingResult> {
  const explicitBusinessId = params.explicitBusinessId?.trim() || "";
  const rawCandidates = [
    { label: "shortCode", value: params.shortCode?.trim() || "" },
    { label: "toNumber", value: params.toNumber?.trim() || "" },
    { label: "senderId", value: params.senderId?.trim() || "" },
  ].filter((c) => c.value.length > 0);

  const auditDenial = async (code: string, reason: string, extra: Record<string, unknown> = {}) => {
    platformAudit.record({
      source: "ai_front_desk",
      action: "channel.sms.tenant_binding_denied",
      outcome: "DENIED",
      tenantId: explicitBusinessId || "unassigned",
      actorRole: "SYSTEM",
      actorId: null,
      correlationId: `sms_bind_${Date.now()}`,
      subjectType: "MsgChannelConnection",
      subjectId: "sms_channel",
      metadata: { code, reason, ...extra },
    });
    if (typeof writeAuditEvent === "function") {
      await writeAuditEvent({
        actorId: null,
        action: AUDIT_ACTIONS?.SMS_TENANT_BINDING_DENIED ?? "SMS_TENANT_BINDING_DENIED",
        targetType: "MsgChannelConnection",
        targetId: explicitBusinessId || "sms_channel",
        metadata: {
          businessId: explicitBusinessId || null,
          code,
          reason,
          ...extra,
        },
      }).catch(() => false);
    }
  };

  if (rawCandidates.length === 0) {
    await auditDenial("CHANNEL_TENANT_UNBOUND", "missing_sms_recipient_binding");
    return {
      ok: false,
      statusCode: 404,
      code: "CHANNEL_TENANT_UNBOUND",
      error: "Inbound SMS requires a bound recipient short-code, senderId, or virtual number.",
    };
  }

  const normalizedTargets: string[] = [];
  for (const item of rawCandidates) {
    const norm = normalizeSmsIdentifier(item.value);
    if (!norm) {
      await auditDenial("INVALID_CHANNEL_RECIPIENT", `malformed_${item.label}`);
      return {
        ok: false,
        statusCode: 400,
        code: "INVALID_CHANNEL_RECIPIENT",
        error: `SMS ${item.label} is not a valid E.164 number, short-code, or Sender ID.`,
      };
    }
    if (!normalizedTargets.includes(norm)) {
      normalizedTargets.push(norm);
    }
  }

  // 1. Resolve against active SMS MsgChannelConnection records
  const connMatchesByToken = new Map<string, Set<string>>();
  if (prisma.msgChannelConnection?.findMany) {
    let connections: Array<{ businessId: string; status: string; configJson: string }>;
    try {
      connections = await prisma.msgChannelConnection.findMany({
        where: {
          channel: "SMS",
          status: { notIn: ["NOT_CONNECTED", "DISABLED", "REVOKED"] },
        },
        select: { businessId: true, status: true, configJson: true },
      });
    } catch (err) {
      console.error("[frontdesk/sms] Failed to query MsgChannelConnection SMS bindings:", err);
      return {
        ok: false,
        statusCode: 503,
        code: "CHANNEL_LOOKUP_UNAVAILABLE",
        error: "SMS channel binding lookup is temporarily unavailable.",
      };
    }

    for (const conn of connections) {
      const boundTokens = extractSmsConnectionIdentifiers(conn.configJson);
      for (const target of normalizedTargets) {
        if (boundTokens.has(target)) {
          const set = connMatchesByToken.get(target) ?? new Set<string>();
          set.add(conn.businessId);
          connMatchesByToken.set(target, set);
        }
      }
    }
  }

  // 2. Also resolve against active/approved MsgSenderId records for SMS
  const senderIdMatchesByToken = new Map<string, Set<string>>();
  if ((prisma as unknown as Record<string, unknown>)?.msgSenderId && prisma.msgSenderId?.findMany) {
    let senderRows: Array<{ businessId: string; requestedId: string; status: string }>;
    try {
      senderRows = await prisma.msgSenderId.findMany({
        where: {
          channel: "SMS",
          status: { in: ["APPROVED", "ACTIVE"] },
        },
        select: { businessId: true, requestedId: true, status: true },
      });
    } catch (err) {
      console.error("[frontdesk/sms] Failed to query MsgSenderId SMS bindings:", err);
      return {
        ok: false,
        statusCode: 503,
        code: "CHANNEL_LOOKUP_UNAVAILABLE",
        error: "SMS sender ID lookup is temporarily unavailable.",
      };
    }

    for (const row of senderRows) {
      const norm = normalizeSmsIdentifier(row.requestedId);
      if (norm && normalizedTargets.includes(norm)) {
        const set = senderIdMatchesByToken.get(norm) ?? new Set<string>();
        set.add(row.businessId);
        senderIdMatchesByToken.set(norm, set);
      }
    }
  }

  // Aggregate unique tenants across all matched targets
  const matchedTenants = new Set<string>();
  let resolvedVia: "msg_channel_connection" | "msg_sender_id" | null = null;
  let matchedIdentifier: string | null = null;

  for (const target of normalizedTargets) {
    const connSet = connMatchesByToken.get(target);
    const senderSet = senderIdMatchesByToken.get(target);

    if (connSet && connSet.size > 1) {
      await auditDenial("AMBIGUOUS_CHANNEL_TENANT_MAPPING", "multiple_connections_share_sms_target", {
        matchCount: connSet.size,
      });
      return {
        ok: false,
        statusCode: 409,
        code: "AMBIGUOUS_CHANNEL_TENANT_MAPPING",
        error: "Multiple businesses share this SMS channel identifier; message rejected fail-closed.",
      };
    }
    if (senderSet && senderSet.size > 1) {
      await auditDenial("AMBIGUOUS_CHANNEL_TENANT_MAPPING", "multiple_tenants_share_sender_id", {
        matchCount: senderSet.size,
      });
      return {
        ok: false,
        statusCode: 409,
        code: "AMBIGUOUS_CHANNEL_TENANT_MAPPING",
        error: "Multiple businesses share this SMS Sender ID; message rejected fail-closed.",
      };
    }

    if (connSet && connSet.size === 1) {
      const bid = Array.from(connSet)[0];
      matchedTenants.add(bid);
      if (!resolvedVia) {
        resolvedVia = "msg_channel_connection";
        matchedIdentifier = target;
      }
    }
    if (senderSet && senderSet.size === 1) {
      const bid = Array.from(senderSet)[0];
      matchedTenants.add(bid);
      if (!resolvedVia) {
        resolvedVia = "msg_sender_id";
        matchedIdentifier = target;
      }
    }
  }

  if (matchedTenants.size > 1) {
    await auditDenial("AMBIGUOUS_CHANNEL_TENANT_MAPPING", "conflicting_sms_identifiers", {
      matchCount: matchedTenants.size,
    });
    return {
      ok: false,
      statusCode: 409,
      code: "AMBIGUOUS_CHANNEL_TENANT_MAPPING",
      error: "Inbound SMS identifiers resolve to different tenants; message rejected fail-closed.",
    };
  }

  if (matchedTenants.size === 0) {
    await auditDenial("CHANNEL_TENANT_UNBOUND", "no_matching_sms_binding");
    return {
      ok: false,
      statusCode: 404,
      code: "CHANNEL_TENANT_UNBOUND",
      error: "Unable to resolve a uniquely bound business tenant for this inbound SMS sender/number.",
    };
  }

  const boundBusinessId = Array.from(matchedTenants)[0];
  if (explicitBusinessId && explicitBusinessId !== boundBusinessId) {
    await auditDenial("CHANNEL_TENANT_MISMATCH", "explicit_business_id_conflict");
    return {
      ok: false,
      statusCode: 403,
      code: "CHANNEL_TENANT_MISMATCH",
      error: "Requested businessId does not match the uniquely bound SMS sender/short-code.",
    };
  }

  return {
    ok: true,
    businessId: boundBusinessId,
    resolvedVia: resolvedVia ?? "msg_channel_connection",
    matchedIdentifier: matchedIdentifier ?? normalizedTargets[0],
  };
}

/**
 * Normalize a WhatsApp/SMS channel number into an exact canonical E.164 string (`+<digits>`).
 * Never falls back to trailing-digit substring matching:
 *  - Kenyan numbers normalize via `normalizeKePhone` (`07...` / `7...` / `+2547...` -> `+2547...`).
 *  - Non-Kenyan numbers require a full international E.164 digit sequence (10..15 digits,
 *    cannot start with `0`).
 *  - Malformed or partial numbers return `null`.
 */
export function normalizeChannelE164(input: string | null | undefined): string | null {
  if (!input || typeof input !== "string") return null;
  const trimmed = input.trim();
  if (!trimmed) return null;

  const ke = normalizeKePhone(trimmed);
  if (ke) return `+${ke}`;

  const digits = trimmed.replace(/\D/g, "");
  if (digits.length < 10 || digits.length > 15 || digits.startsWith("0")) {
    return null;
  }
  // Reject partial/invalid 254 numbers that failed strict Kenyan normalization
  if (digits.startsWith("254") && digits.length !== 12) {
    return null;
  }
  return `+${digits}`;
}

export type WhatsAppTenantBindingResult =
  | {
      ok: true;
      businessId: string;
      resolvedVia: "phone_number_id" | "exact_whatsapp_e164" | "explicit_verified";
    }
  | {
      ok: false;
      statusCode: 400 | 403 | 404 | 409 | 503;
      code:
        | "INVALID_CHANNEL_RECIPIENT"
        | "AMBIGUOUS_CHANNEL_TENANT_MAPPING"
        | "CHANNEL_TENANT_MISMATCH"
        | "CHANNEL_TENANT_UNBOUND"
        | "CHANNEL_LOOKUP_UNAVAILABLE";
      error: string;
    };

/**
 * Fail-closed, exact, uniquely bound tenant resolver for inbound WhatsApp webhooks (R-04).
 *
 * Security invariants:
 *  1. NEVER uses trailing-digit substring queries (`contains: digits.slice(-9)`) or `findFirst`.
 *  2. Resolves `phoneNumberId` against exact verified `MsgChannelConnection` WHATSAPP config bindings.
 *  3. Resolves `recipientPhone` against exact canonical E.164 matches across `Business.whatsapp`.
 *  4. Rejects any ambiguous mapping (>1 matching tenant, or conflicting `phoneNumberId` vs
 *     `recipientPhone`) with `409 AMBIGUOUS_CHANNEL_TENANT_MAPPING`.
 *  5. Rejects cross-tenant mismatch when explicit `businessId` conflicts with bound channel
 *     metadata with `403 CHANNEL_TENANT_MISMATCH`.
 *  6. Rejects unbound recipients or unknown businesses with `404 CHANNEL_TENANT_UNBOUND`.
 */
export async function resolveWhatsAppTenantBinding(params: {
  explicitBusinessId?: string | null;
  phoneNumberId?: string | null;
  recipientPhone?: string | null;
}): Promise<WhatsAppTenantBindingResult> {
  const explicitBusinessId = params.explicitBusinessId?.trim() || "";
  const phoneNumberId = params.phoneNumberId?.trim() || "";
  const rawRecipient = params.recipientPhone?.trim() || "";

  let canonicalRecipient: string | null = null;
  if (rawRecipient) {
    canonicalRecipient = normalizeChannelE164(rawRecipient);
    if (!canonicalRecipient) {
      return {
        ok: false,
        statusCode: 400,
        code: "INVALID_CHANNEL_RECIPIENT",
        error: "Recipient WhatsApp number is not a valid E.164 channel identifier.",
      };
    }
  }

  let resolvedByPhoneNumberId: string | null = null;
  if (phoneNumberId && prisma.msgChannelConnection?.findMany) {
    let connections: Array<{ businessId: string; status: string; configJson: string }>;
    try {
      connections = await prisma.msgChannelConnection.findMany({
        where: {
          channel: "WHATSAPP",
          status: { notIn: ["NOT_CONNECTED", "DISABLED", "REVOKED"] },
        },
        select: { businessId: true, status: true, configJson: true },
      });
    } catch (err) {
      console.error("[frontdesk/whatsapp] Failed to query MsgChannelConnection bindings:", err);
      return {
        ok: false,
        statusCode: 503,
        code: "CHANNEL_LOOKUP_UNAVAILABLE",
        error: "WhatsApp channel binding lookup is temporarily unavailable.",
      };
    }

    const matchedBusinessIds = new Set<string>();
    for (const conn of connections) {
      try {
        const cfg = JSON.parse(conn.configJson || "{}") as Record<string, unknown>;
        const boundId =
          typeof cfg.phoneNumberId === "string"
            ? cfg.phoneNumberId.trim()
            : typeof cfg.whatsappPhoneNumberId === "string"
              ? cfg.whatsappPhoneNumberId.trim()
              : "";
        if (boundId && boundId === phoneNumberId) {
          matchedBusinessIds.add(conn.businessId);
        }
      } catch {
        // Ignore malformed connection config; fail closed if no exact unique binding exists
      }
    }

    if (matchedBusinessIds.size > 1) {
      platformAudit.record({
        source: "ai_front_desk",
        action: "channel.whatsapp.tenant_binding_denied",
        outcome: "DENIED",
        tenantId: explicitBusinessId || "unassigned",
        actorRole: "SYSTEM",
        actorId: null,
        correlationId: `wa_bind_${Date.now()}`,
        subjectType: "MsgChannelConnection",
        subjectId: phoneNumberId,
        metadata: { code: "AMBIGUOUS_CHANNEL_TENANT_MAPPING", matchCount: matchedBusinessIds.size },
      });
      return {
        ok: false,
        statusCode: 409,
        code: "AMBIGUOUS_CHANNEL_TENANT_MAPPING",
        error: "WhatsApp channel identifier maps to multiple businesses; message rejected fail-closed.",
      };
    }
    if (matchedBusinessIds.size === 1) {
      resolvedByPhoneNumberId = Array.from(matchedBusinessIds)[0];
    }
  }

  let resolvedByPhone: string | null = null;
  if (canonicalRecipient && prisma.business?.findMany) {
    let candidates: Array<{ id: string; whatsapp: string | null }>;
    try {
      candidates = await prisma.business.findMany({
        where: { whatsapp: { not: null } },
        select: { id: true, whatsapp: true },
      });
    } catch (err) {
      console.error("[frontdesk/whatsapp] Failed to query Business WhatsApp bindings:", err);
      return {
        ok: false,
        statusCode: 503,
        code: "CHANNEL_LOOKUP_UNAVAILABLE",
        error: "WhatsApp channel binding lookup is temporarily unavailable.",
      };
    }

    const exactMatches = candidates
      .filter((b) => normalizeChannelE164(b.whatsapp) === canonicalRecipient)
      .map((b) => b.id);
    const uniqueMatches = Array.from(new Set(exactMatches));

    if (uniqueMatches.length > 1) {
      platformAudit.record({
        source: "ai_front_desk",
        action: "channel.whatsapp.tenant_binding_denied",
        outcome: "DENIED",
        tenantId: explicitBusinessId || "unassigned",
        actorRole: "SYSTEM",
        actorId: null,
        correlationId: `wa_bind_${Date.now()}`,
        subjectType: "Business",
        subjectId: "whatsapp_channel",
        metadata: { code: "AMBIGUOUS_CHANNEL_TENANT_MAPPING", matchCount: uniqueMatches.length },
      });
      return {
        ok: false,
        statusCode: 409,
        code: "AMBIGUOUS_CHANNEL_TENANT_MAPPING",
        error: "Multiple businesses share this WhatsApp number; ambiguous channel mapping rejected.",
      };
    }
    if (uniqueMatches.length === 1) {
      resolvedByPhone = uniqueMatches[0];
    }
  }

  if (resolvedByPhoneNumberId && resolvedByPhone && resolvedByPhoneNumberId !== resolvedByPhone) {
    platformAudit.record({
      source: "ai_front_desk",
      action: "channel.whatsapp.tenant_binding_denied",
      outcome: "DENIED",
      tenantId: explicitBusinessId || resolvedByPhoneNumberId,
      actorRole: "SYSTEM",
      actorId: null,
      correlationId: `wa_bind_${Date.now()}`,
      subjectType: "Business",
      subjectId: phoneNumberId,
      metadata: { code: "AMBIGUOUS_CHANNEL_TENANT_MAPPING", reason: "phone_number_id_vs_display_phone_conflict" },
    });
    return {
      ok: false,
      statusCode: 409,
      code: "AMBIGUOUS_CHANNEL_TENANT_MAPPING",
      error: "WhatsApp phone_number_id and display number resolve to different tenants; message rejected.",
    };
  }

  const boundTenant = resolvedByPhoneNumberId || resolvedByPhone;

  if (explicitBusinessId) {
    if (boundTenant && boundTenant !== explicitBusinessId) {
      platformAudit.record({
        source: "ai_front_desk",
        action: "channel.whatsapp.tenant_binding_denied",
        outcome: "DENIED",
        tenantId: explicitBusinessId,
        actorRole: "SYSTEM",
        actorId: null,
        correlationId: `wa_bind_${Date.now()}`,
        subjectType: "Business",
        subjectId: explicitBusinessId,
        metadata: { code: "CHANNEL_TENANT_MISMATCH" },
      });
      return {
        ok: false,
        statusCode: 403,
        code: "CHANNEL_TENANT_MISMATCH",
        error: "Requested businessId does not match the uniquely bound WhatsApp channel.",
      };
    }

    if (prisma.business?.findUnique) {
      let business: { id: string; whatsapp: string | null } | null = null;
      try {
        business = await prisma.business.findUnique({
          where: { id: explicitBusinessId },
          select: { id: true, whatsapp: true },
        });
      } catch (err) {
        console.error("[frontdesk/whatsapp] Failed to verify explicit businessId:", err);
        return {
          ok: false,
          statusCode: 503,
          code: "CHANNEL_LOOKUP_UNAVAILABLE",
          error: "WhatsApp channel binding lookup is temporarily unavailable.",
        };
      }
      if (!business) {
        return {
          ok: false,
          statusCode: 404,
          code: "CHANNEL_TENANT_UNBOUND",
          error: "Unable to resolve a bound business tenant for this WhatsApp channel.",
        };
      }
      if (canonicalRecipient) {
        const businessCanonical = normalizeChannelE164(business.whatsapp);
        if (!businessCanonical || businessCanonical !== canonicalRecipient) {
          platformAudit.record({
            source: "ai_front_desk",
            action: "channel.whatsapp.tenant_binding_denied",
            outcome: "DENIED",
            tenantId: explicitBusinessId,
            actorRole: "SYSTEM",
            actorId: null,
            correlationId: `wa_bind_${Date.now()}`,
            subjectType: "Business",
            subjectId: explicitBusinessId,
            metadata: { code: "CHANNEL_TENANT_MISMATCH", reason: "recipient_phone_unbound_for_tenant" },
          });
          return {
            ok: false,
            statusCode: 403,
            code: "CHANNEL_TENANT_MISMATCH",
            error: "Recipient WhatsApp number is not uniquely bound to the requested business.",
          };
        }
      }
    }

    return {
      ok: true,
      businessId: explicitBusinessId,
      resolvedVia: resolvedByPhoneNumberId
        ? "phone_number_id"
        : resolvedByPhone
          ? "exact_whatsapp_e164"
          : "explicit_verified",
    };
  }

  if (resolvedByPhoneNumberId) {
    return { ok: true, businessId: resolvedByPhoneNumberId, resolvedVia: "phone_number_id" };
  }
  if (resolvedByPhone) {
    return { ok: true, businessId: resolvedByPhone, resolvedVia: "exact_whatsapp_e164" };
  }

  return {
    ok: false,
    statusCode: 404,
    code: "CHANNEL_TENANT_UNBOUND",
    error: "Unable to resolve a uniquely bound business tenant for this inbound WhatsApp message.",
  };
}

/**
 * Shared omnichannel turn processor for WhatsApp & SMS inbound customer messages.
 *
 * Enforces:
 *  - Server-side `authorizeAIFrontDeskOperation` (fail-closed on unpaid/unpublished/paused/suspended)
 *  - `externalMessageId` replay protection (returns `duplicate: true` without side effects)
 *  - Cross-channel customer memory lookup by normalized phone number
 *  - Single orchestrated graph + Mastra grounded turn
 *  - Honest outbound transport status (never claims live external delivery without credentials)
 */
export async function processInboundMessagingTurn(params: {
  businessId: string;
  channel: "whatsapp" | "sms";
  fromPhone: string;
  customerName?: string | null;
  text: string;
  externalMessageId?: string | null;
  env?: NodeJS.ProcessEnv;
}): Promise<{
  ok: boolean;
  statusCode: number;
  duplicate?: boolean;
  blocked?: boolean;
  code?: string;
  conversationId?: string;
  reply?: string;
  escalatedToHuman?: boolean;
  memoryLoaded?: boolean;
  channelsSeen?: string[];
  transportStatus?: "READY_FOR_DISPATCH" | "PROVIDER_UNCONFIGURED" | "BLOCKED";
  error?: string;
}> {
  const env = params.env ?? process.env;
  const customerKey = normalizeCustomerKey(params.fromPhone);
  if (!params.businessId || !customerKey || !params.text.trim()) {
    return {
      ok: false,
      statusCode: 400,
      error: "businessId, valid sender phone, and message text are required.",
    };
  }

  // 1. Fail-closed server-side authorization (entitlement + publication + operational status)
  const auth = await authorizeAIFrontDeskOperation({
    businessId: params.businessId,
    preview: false,
  });
  if (!auth.allowed) {
    return {
      ok: false,
      statusCode:
        auth.code === "SUBSCRIPTION_REQUIRED"
          ? 402
          : auth.code === "BILLING_UNAVAILABLE"
            ? 503
            : 404,
      blocked: true,
      code: auth.code,
      transportStatus: "BLOCKED",
      error: "This AI Front Desk is currently unavailable. Please contact the business directly.",
    };
  }

  // 2. Idempotent webhook replay protection
  if (params.externalMessageId) {
    const dup = await findDuplicateExternalMessage(params.businessId, params.externalMessageId);
    if (dup.duplicate) {
      return {
        ok: true,
        statusCode: 200,
        duplicate: true,
        conversationId: dup.conversationId,
        transportStatus: "READY_FOR_DISPATCH",
      };
    }
  }

  // 3. Cross-channel customer identity & consent-aware memory continuity
  const priorMemory = await getCustomerMemory(params.businessId, customerKey);
  const stableThreadId = `${params.channel}_${customerKey.replace(/[^a-z0-9+]/gi, "")}`;

  // 4. Execute orchestrated single turn
  const result = await handleAIFrontDeskTurnWithGraph({
    businessId: params.businessId,
    message: params.text.trim(),
    conversationId: stableThreadId,
    channel: params.channel,
    preview: false,
    customerName: params.customerName ?? priorMemory?.customerName ?? null,
    customerPhone: params.fromPhone,
    externalMessageId: params.externalMessageId ?? null,
  });

  // Format SMS concisely (max 480 chars) while keeping full authoritative facts
  const formattedReply =
    params.channel === "sms" && result.reply.length > 480
      ? `${result.reply.slice(0, 477).trimEnd()}...`
      : result.reply;

  const updatedMemory = await getCustomerMemory(params.businessId, customerKey);
  const providerConfigured =
    params.channel === "whatsapp"
      ? String(env.META_WHATSAPP_ACCESS_TOKEN || "").length >= 16 &&
        /^\d{5,32}$/.test(String(env.META_WHATSAPP_PHONE_NUMBER_ID || ""))
      : Boolean(env.AFRICASTALKING_API_KEY || env.TWILIO_AUTH_TOKEN || env.TELNYX_API_KEY);

  platformAudit.record({
    source: "ai_front_desk",
    action: `channel.${params.channel}.inbound`,
    outcome: "SUCCESS",
    tenantId: params.businessId,
    actorRole: "CUSTOMER",
    actorId: null,
    correlationId: result.graphDiagnostics.correlationId,
    subjectType: "FrontDeskConversation",
    subjectId: result.conversationId,
    metadata: {
      channel: params.channel,
      memoryLoaded: Boolean(priorMemory),
      escalatedToHuman: result.escalatedToHuman,
      transportStatus: providerConfigured ? "READY_FOR_DISPATCH" : "PROVIDER_UNCONFIGURED",
    },
  });

  return {
    ok: true,
    statusCode: 200,
    duplicate: false,
    conversationId: result.conversationId,
    reply: formattedReply,
    escalatedToHuman: result.escalatedToHuman,
    memoryLoaded: Boolean(priorMemory),
    channelsSeen: updatedMemory?.channelsSeen ?? [params.channel],
    transportStatus: providerConfigured ? "READY_FOR_DISPATCH" : "PROVIDER_UNCONFIGURED",
  };
}

/**
 * Voice Front Desk Receptionist Bridge.
 *
 * Strictly enforces:
 *  - Active `AI_FRONT_DESK_VOICE` (KES 3,999/mo) entitlement (never silently granted to KES 499 Starter)
 *  - Telnyx voice readiness check (`getVoiceReadiness`) reported truthfully
 *  - Business Brain grounding via `handleAIFrontDeskTurnWithGraph` + `runAssistantTurn`
 *    for Kiswahili/English switching, interruption handling, and `request_human` call transfer
 */
export async function processVoiceFrontDeskTurn(params: {
  businessId: string;
  callId: string;
  callerPhone?: string | null;
  transcript: string;
  language?: VoiceLanguage;
  turnIndex?: number;
  interrupted?: boolean;
  allowSimulationPreview?: boolean;
  env?: NodeJS.ProcessEnv;
}): Promise<{
  ok: boolean;
  statusCode: number;
  code?: string;
  reply?: string;
  language?: VoiceLanguage;
  languageSwitched?: boolean;
  intent?: "ANSWER" | "HANDOFF" | "GOODBYE";
  transferRequired?: boolean;
  bargeInHandled?: boolean;
  lifecycleState?: "IN_CALL" | "HANDING_OFF" | "COMPLETED";
  providerReadiness?: ReturnType<typeof getVoiceReadiness>;
  conversationId?: string;
  error?: string;
}> {
  const env = params.env ?? process.env;
  const providerReadiness = getVoiceReadiness(env as Record<string, string | undefined>);

  const [publication, entitlement, business] = await Promise.all([
    getAIFrontDeskPublication(params.businessId, { preview: Boolean(params.allowSimulationPreview) }),
    prisma.aIPackageEntitlement
      .findUnique({ where: { businessId: params.businessId }, select: { packageKey: true } })
      .catch(() => null),
    prisma.business
      .findUnique({ where: { id: params.businessId }, select: { name: true } })
      .catch(() => null),
  ]);

  if (!business) {
    return { ok: false, statusCode: 404, code: "BUSINESS_NOT_FOUND", error: "Business not found." };
  }

  // Enforce Voice tier boundary for live calls (KES 499 Starter cannot impersonate Voice tier!)
  const hasVoiceTier = entitlement?.packageKey === AI_FRONT_DESK_VOICE_KEY && publication.entitled;
  if (!params.allowSimulationPreview && (!publication.publiclyOperational || !hasVoiceTier)) {
    return {
      ok: false,
      statusCode: 402,
      code: "VOICE_TIER_REQUIRED",
      providerReadiness,
      error: "AI Telephone Receptionist requires an active Front Desk Voice subscription (KES 3,999/month).",
    };
  }

  const language: VoiceLanguage = params.language === "sw" ? "sw" : "en";
  const threadId = `voice_${params.callId.replace(/[^a-z0-9_-]/gi, "").slice(0, 60)}`;
  const bargeInHandled = Boolean(params.interrupted);
  const cleanTranscript = params.transcript.trim();

  // Run voice assistant turn with grounded Front Desk engine backing the LLM/fact port.
  // When caller barge-in (`interrupted: true`) occurs, drop prior spoken output and answer
  // the new interruption directly and concisely.
  const voiceTurn = await runAssistantTurn({
    transcript: cleanTranscript,
    language,
    businessName: business.name,
    turnIndex: bargeInHandled ? Math.max(1, params.turnIndex ?? 1) : (params.turnIndex ?? 0),
    llm: async ({ prompt }) => {
      const grounded = await handleAIFrontDeskTurnWithGraph({
        businessId: params.businessId,
        message: bargeInHandled ? `[Caller interrupted] ${prompt}` : prompt,
        conversationId: threadId,
        channel: "voice",
        preview: Boolean(params.allowSimulationPreview),
        customerPhone: params.callerPhone ?? null,
      });
      return grounded.reply;
    },
  });

  // If caller asked for a human directly on the voice turn, record durable handoff too
  if (voiceTurn.intent === "HANDOFF") {
    await handleAIFrontDeskTurnWithGraph({
      businessId: params.businessId,
      message: `I want to speak to a human: ${cleanTranscript}`,
      conversationId: threadId,
      channel: "voice",
      preview: Boolean(params.allowSimulationPreview),
      customerPhone: params.callerPhone ?? null,
    });
  }

  const lifecycleState: "IN_CALL" | "HANDING_OFF" | "COMPLETED" =
    voiceTurn.intent === "HANDOFF"
      ? "HANDING_OFF"
      : voiceTurn.intent === "GOODBYE"
        ? "COMPLETED"
        : "IN_CALL";

  return {
    ok: true,
    statusCode: 200,
    reply: voiceTurn.reply,
    language: voiceTurn.language,
    languageSwitched: voiceTurn.languageSwitched,
    intent: voiceTurn.intent,
    transferRequired: voiceTurn.intent === "HANDOFF",
    bargeInHandled,
    lifecycleState,
    providerReadiness,
    conversationId: threadId,
  };
}

// Register concrete tenant-binding resolvers on the unified ChannelAdapterRegistry
const waContract = getChannelAdapter("whatsapp");
if (waContract) {
  registerChannelAdapter({
    capabilities: waContract.capabilities,
    resolveTenantBinding: (input) =>
      resolveWhatsAppTenantBinding({
        explicitBusinessId: typeof input.explicitBusinessId === "string" ? input.explicitBusinessId : null,
        phoneNumberId: typeof input.phoneNumberId === "string" ? input.phoneNumberId : null,
        recipientPhone: typeof input.recipientPhone === "string" ? input.recipientPhone : null,
      }),
  });
}

const smsContract = getChannelAdapter("sms");
if (smsContract) {
  registerChannelAdapter({
    capabilities: smsContract.capabilities,
    resolveTenantBinding: (input) =>
      resolveSmsTenantBinding({
        explicitBusinessId: typeof input.explicitBusinessId === "string" ? input.explicitBusinessId : null,
        toNumber: typeof input.toNumber === "string" ? input.toNumber : null,
        shortCode: typeof input.shortCode === "string" ? input.shortCode : null,
        senderId: typeof input.senderId === "string" ? input.senderId : null,
      }),
  });
}

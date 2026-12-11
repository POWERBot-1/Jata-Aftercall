/**
 * JATA AFTERCALL — platform event producers.
 *
 * A producer turns a *committed* JATA business fact into an event the automation engine can
 * consume. The rule that makes this safe:
 *
 *   Producers are called AFTER the authoritative transaction has committed, and they only
 *   ever emit identifiers. They never emit customer names, phone numbers, message bodies,
 *   payment details or credentials.
 *
 * Failure policy: a producer must never fail the business operation that triggered it. A
 * customer enquiry that committed is not rolled back because an automation event could not
 * be queued. The event is recorded as failed in the audit trail and the business fact stands.
 */

import prisma from "../db";
import { JATA_EVENT_TYPES, validateEventEnvelope, type JataEventEnvelope } from "../integration/events";
import {
  deriveIdempotencyKey,
  EVENT_ENVELOPE_VERSION,
  isTenantId,
  newCorrelationId,
  type JataProductSource,
} from "../integration/contracts";
import { platformAudit } from "../integration/audit";
import { eventTypeMatches } from "../integration/contracts";

export type ProduceEventParams = {
  tenantId: string;
  source: JataProductSource;
  type: string;
  /** Stable identity of the business fact. Used to derive the event id, so a retry is a no-op. */
  subjectKind: string;
  subjectId: string;
  correlationId?: string;
  causationId?: string | null;
  data?: Record<string, unknown>;
};

export type ProduceEventResult =
  | { ok: true; eventId: string; duplicate: boolean; envelope: JataEventEnvelope }
  | { ok: false; code: string; message: string };

/**
 * Deterministic event id from the business fact. Two attempts to announce the same fact
 * produce the same id, so the unique (eventId, direction) constraint absorbs the duplicate.
 */
export function eventIdFor(tenantId: string, type: string, subjectKind: string, subjectId: string): string {
  return deriveIdempotencyKey(["event", tenantId, type, subjectKind, subjectId]).replace("idem_", "evt_");
}

export async function producePlatformEvent(params: ProduceEventParams): Promise<ProduceEventResult> {
  if (!isTenantId(params.tenantId)) {
    return { ok: false, code: "MISSING_TENANT_SCOPE", message: "An event requires a tenant id." };
  }
  const eventId = eventIdFor(params.tenantId, params.type, params.subjectKind, params.subjectId);
  const correlationId = params.correlationId ?? newCorrelationId("evt");
  const envelope: JataEventEnvelope = {
    id: eventId,
    type: params.type,
    version: EVENT_ENVELOPE_VERSION,
    tenantId: params.tenantId,
    source: params.source,
    occurredAt: new Date().toISOString(),
    correlationId,
    causationId: params.causationId ?? null,
    data: { subjectKind: params.subjectKind, subjectId: params.subjectId, ...(params.data ?? {}) },
  };

  const validated = validateEventEnvelope(envelope);
  if (validated.ok === false) {
    platformAudit.record({
      source: params.source,
      action: "event.produce",
      outcome: "FAILURE",
      tenantId: params.tenantId,
      correlationId,
      subjectType: params.subjectKind,
      subjectId: params.subjectId,
      metadata: { code: validated.code, message: validated.message, type: params.type },
    });
    return { ok: false, code: validated.code, message: validated.message };
  }

  try {
    await prisma.integrationEventRecord.create({
      data: {
        businessId: params.tenantId,
        eventId,
        eventType: params.type,
        direction: "OUTBOUND",
        status: "PENDING",
        correlationId,
        payloadJson: JSON.stringify(validated.envelope),
      },
    });
    platformAudit.record({
      source: params.source,
      action: "event.produce",
      outcome: "SUCCESS",
      tenantId: params.tenantId,
      correlationId,
      subjectType: params.subjectKind,
      subjectId: params.subjectId,
      metadata: { eventId, type: params.type },
    });
    return { ok: true, eventId, duplicate: false, envelope: validated.envelope };
  } catch (error) {
    if ((error as { code?: string })?.code === "P2002") {
      // The same fact was already announced. Idempotent success.
      return { ok: true, eventId, duplicate: true, envelope: validated.envelope };
    }
    platformAudit.record({
      source: params.source,
      action: "event.produce",
      outcome: "FAILURE",
      tenantId: params.tenantId,
      correlationId,
      subjectType: params.subjectKind,
      subjectId: params.subjectId,
      metadata: { code: "STORAGE_FAILED", type: params.type },
    });
    return { ok: false, code: "DEPENDENCY_UNAVAILABLE", message: "The event could not be queued." };
  }
}

/** Convenience producers for the platform facts the engine consumes today. */
export const platformEvents = {
  websitePublished(params: { tenantId: string; websiteId: string; version: number; correlationId?: string }) {
    return producePlatformEvent({
      tenantId: params.tenantId,
      source: "website_studio",
      type: JATA_EVENT_TYPES.websitePublished,
      subjectKind: "StudioWebsite",
      subjectId: params.websiteId,
      correlationId: params.correlationId,
      data: { version: params.version },
    });
  },
  websiteReverted(params: { tenantId: string; websiteId: string; version: number; correlationId?: string }) {
    return producePlatformEvent({
      tenantId: params.tenantId,
      source: "website_studio",
      type: JATA_EVENT_TYPES.websiteReverted,
      subjectKind: "StudioWebsite",
      subjectId: params.websiteId,
      correlationId: params.correlationId,
      data: { version: params.version },
    });
  },
  enquiryCreated(params: { tenantId: string; enquiryId: string; correlationId?: string }) {
    return producePlatformEvent({
      tenantId: params.tenantId,
      source: "business_page",
      type: JATA_EVENT_TYPES.enquiryCreated,
      subjectKind: "CustomerEnquiry",
      subjectId: params.enquiryId,
      correlationId: params.correlationId,
    });
  },
  orderCreated(params: { tenantId: string; orderId: string; correlationId?: string }) {
    return producePlatformEvent({
      tenantId: params.tenantId,
      source: "business_page",
      type: JATA_EVENT_TYPES.orderCreated,
      subjectKind: "Order",
      subjectId: params.orderId,
      correlationId: params.correlationId,
    });
  },
  bookingRequested(params: { tenantId: string; bookingId: string; correlationId?: string }) {
    return producePlatformEvent({
      tenantId: params.tenantId,
      source: "business_page",
      type: JATA_EVENT_TYPES.bookingRequested,
      subjectKind: "Booking",
      subjectId: params.bookingId,
      correlationId: params.correlationId,
    });
  },
  paymentVerified(params: { tenantId: string; paymentId: string; correlationId?: string }) {
    return producePlatformEvent({
      tenantId: params.tenantId,
      source: "business_page",
      type: JATA_EVENT_TYPES.paymentVerified,
      subjectKind: "Payment",
      subjectId: params.paymentId,
      correlationId: params.correlationId,
    });
  },
  conversationHandoff(params: { tenantId: string; conversationId: string; correlationId?: string }) {
    return producePlatformEvent({
      tenantId: params.tenantId,
      source: "ai_front_desk",
      type: JATA_EVENT_TYPES.conversationHandoff,
      subjectKind: "Conversation",
      subjectId: params.conversationId,
      correlationId: params.correlationId,
    });
  },
};

/** Re-exported from the pure contracts module (see lib/integration/contracts.ts). */
export { eventTypeMatches } from "../integration/contracts";

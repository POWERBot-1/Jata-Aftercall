/**
 * JATA AFTERCALL — shared event envelope.
 *
 * Every product that needs to tell another product that something *verified* happened emits
 * this envelope. It is deliberately narrow:
 *
 *   - `tenantId` is mandatory. An event without a tenant cannot be routed, attributed or
 *     authorized, so it is rejected rather than delivered to "everyone".
 *   - `data` must be a plain object and is capped in size. Producers send identifiers, not
 *     records; a consumer that needs detail calls the authoritative service with its own
 *     authorization.
 *   - `version` is explicit so a consumer can refuse an envelope it does not understand
 *     instead of guessing.
 *
 * The envelope is transport-agnostic: the automation engine's durable outbox uses it, the
 * graph runtime uses it for interrupts, and Website Studio uses it for publication events.
 */

import {
  EVENT_ENVELOPE_VERSION,
  isCorrelationId,
  isJataProductSource,
  isTenantId,
  type JataProductSource,
} from "./contracts";

export type JataEventEnvelope = {
  id: string;
  type: string;
  version: string;
  tenantId: string;
  source: JataProductSource;
  occurredAt: string;
  correlationId: string;
  /** Optional causation pointer: the event (or command) that produced this one. */
  causationId: string | null;
  /** Verified payload. Identifiers and small scalars only. */
  data: Record<string, unknown>;
};

const EVENT_TYPE_PATTERN = /^[a-z][a-z0-9_]*(?:\.[a-z][a-z0-9_]*){1,3}$/;
const MAX_PAYLOAD_BYTES = 8 * 1024;

export type EnvelopeValidation =
  | { ok: true; envelope: JataEventEnvelope }
  | { ok: false; code: string; message: string };

function byteLength(value: string): number {
  return Buffer.byteLength(value, "utf8");
}

export function validateEventEnvelope(input: unknown): EnvelopeValidation {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return { ok: false, code: "VALIDATION_FAILED", message: "Envelope must be an object." };
  }
  const raw = input as Record<string, unknown>;

  if (typeof raw.id !== "string" || !/^[A-Za-z0-9_-]{8,128}$/.test(raw.id)) {
    return { ok: false, code: "VALIDATION_FAILED", message: "Envelope id is invalid." };
  }
  if (typeof raw.type !== "string" || !EVENT_TYPE_PATTERN.test(raw.type)) {
    return { ok: false, code: "VALIDATION_FAILED", message: "Envelope type must be dotted lower-case, e.g. website.published." };
  }
  if (raw.version !== EVENT_ENVELOPE_VERSION) {
    return { ok: false, code: "VALIDATION_FAILED", message: `Unsupported envelope version; expected ${EVENT_ENVELOPE_VERSION}.` };
  }
  if (!isTenantId(raw.tenantId)) {
    return { ok: false, code: "MISSING_TENANT_SCOPE", message: "Envelope requires a tenant id." };
  }
  if (!isJataProductSource(raw.source)) {
    return { ok: false, code: "VALIDATION_FAILED", message: "Envelope source is not a known JATA product." };
  }
  if (typeof raw.occurredAt !== "string" || !Number.isFinite(Date.parse(raw.occurredAt))) {
    return { ok: false, code: "VALIDATION_FAILED", message: "Envelope occurredAt must be an ISO timestamp." };
  }
  if (!isCorrelationId(raw.correlationId)) {
    return { ok: false, code: "VALIDATION_FAILED", message: "Envelope correlationId is invalid." };
  }
  if (raw.causationId !== null && raw.causationId !== undefined && typeof raw.causationId !== "string") {
    return { ok: false, code: "VALIDATION_FAILED", message: "Envelope causationId must be a string or null." };
  }
  if (!raw.data || typeof raw.data !== "object" || Array.isArray(raw.data)) {
    return { ok: false, code: "VALIDATION_FAILED", message: "Envelope data must be an object." };
  }
  if (byteLength(JSON.stringify(raw.data)) > MAX_PAYLOAD_BYTES) {
    return { ok: false, code: "VALIDATION_FAILED", message: "Envelope payload exceeds the 8 KiB budget." };
  }

  return {
    ok: true,
    envelope: {
      id: raw.id,
      type: raw.type,
      version: raw.version,
      tenantId: raw.tenantId,
      source: raw.source,
      occurredAt: raw.occurredAt,
      correlationId: raw.correlationId,
      causationId: (raw.causationId as string | null | undefined) ?? null,
      data: raw.data as Record<string, unknown>,
    },
  };
}

/** Canonical event types consumed by the automation engine and the graph runtime. */
export const JATA_EVENT_TYPES = {
  websitePublished: "website.published",
  websiteReverted: "website.reverted",
  enquiryCreated: "enquiry.created",
  conversationHandoff: "conversation.handoff",
  conversationResolved: "conversation.resolved",
  orderCreated: "order.created",
  bookingRequested: "booking.requested",
  paymentVerified: "payment.verified",
  subscriptionActivated: "subscription.activated",
  workflowCompleted: "workflow.completed",
  workflowFailed: "workflow.failed",
} as const;

export type JataEventType = (typeof JATA_EVENT_TYPES)[keyof typeof JATA_EVENT_TYPES];

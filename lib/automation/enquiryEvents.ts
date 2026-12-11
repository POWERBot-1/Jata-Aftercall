/**
 * JATA AFTERCALL — the enquiry → automation event bridge.
 *
 * A thin, deliberately boring module. It exists so that `lib/business-hub/enquiries.ts` can
 * import one function with a stable signature without taking a direct dependency on the
 * producer's Prisma client at module load. The enquiry service is used by public routes and by
 * unit tests that must stay database-free; a top-level `import { platformEvents }` there would
 * pull `lib/db` into every one of those tests.
 *
 * The producer is therefore loaded lazily, only on the path that actually has a committed
 * enquiry to announce.
 */

import { emitPlatformEventSafely, type EmitOutcome } from "./emit";

export async function emitEnquiryCreated(params: {
  businessId: string;
  enquiryId: string;
}): Promise<EmitOutcome> {
  if (!params.businessId || !params.enquiryId) {
    return { emitted: false, reason: "FAILED", detail: "missing tenant or enquiry id" };
  }
  return emitPlatformEventSafely({
    tenantId: params.businessId,
    eventType: "enquiry.created",
    kind: "enquiry",
    subjectId: params.enquiryId,
    emit: async ({ tenantId, subjectId }) => {
      const { platformEvents } = await import("./producers");
      return platformEvents.enquiryCreated({ tenantId, enquiryId: subjectId });
    },
  });
}

export async function emitOrderCreated(params: {
  businessId: string;
  orderId: string;
}): Promise<EmitOutcome> {
  if (!params.businessId || !params.orderId) {
    return { emitted: false, reason: "FAILED", detail: "missing tenant or order id" };
  }
  return emitPlatformEventSafely({
    tenantId: params.businessId,
    eventType: "order.created",
    kind: "order",
    subjectId: params.orderId,
    emit: async ({ tenantId, subjectId }) => {
      const { platformEvents } = await import("./producers");
      return platformEvents.orderCreated({ tenantId, orderId: subjectId });
    },
  });
}

export async function emitBookingRequested(params: {
  businessId: string;
  bookingId: string;
}): Promise<EmitOutcome> {
  if (!params.businessId || !params.bookingId) {
    return { emitted: false, reason: "FAILED", detail: "missing tenant or booking id" };
  }
  return emitPlatformEventSafely({
    tenantId: params.businessId,
    eventType: "booking.requested",
    kind: "booking",
    subjectId: params.bookingId,
    emit: async ({ tenantId, subjectId }) => {
      const { platformEvents } = await import("./producers");
      return platformEvents.bookingRequested({ tenantId, bookingId: subjectId });
    },
  });
}

/**
 * Payment verified → automation event.
 *
 * Payments are the highest-consequence producer in this file, so the event carries nothing a
 * workflow could act on destructively: no amount the customer could be re-charged against, no
 * reference a downstream system might replay. A workflow learns *that* a payment was verified
 * for a given subject and must ask JATA for the authoritative figures through an authorized
 * tool. If the producer emitted the amount, a malformed workflow could quote a number JATA
 * never confirmed.
 */
export async function emitPaymentVerified(params: {
  businessId: string;
  paymentId: string;
}): Promise<EmitOutcome> {
  if (!params.businessId || !params.paymentId) {
    return { emitted: false, reason: "FAILED", detail: "missing tenant or payment id" };
  }
  return emitPlatformEventSafely({
    tenantId: params.businessId,
    eventType: "payment.verified",
    kind: "payment",
    subjectId: params.paymentId,
    emit: async ({ tenantId, subjectId }) => {
      const { platformEvents } = await import("./producers");
      return platformEvents.paymentVerified({ tenantId, paymentId: subjectId });
    },
  });
}

/**
 * Studio publication → automation event.
 *
 * This is the cross-platform link the programme exists to create: an owner publishes a page in
 * the Website Studio and a workflow reacts — re-announcing the site, updating a directory, or
 * telling the owner their changes are live. The event carries the version, not the page content:
 * a workflow that needs the content must read it through an authorized tool, so a published
 * site's HTML never travels through the automation engine.
 */
export async function emitWebsitePublished(params: {
  businessId: string;
  websiteId: string;
  version: number;
}): Promise<EmitOutcome> {
  if (!params.businessId || !params.websiteId) {
    return { emitted: false, reason: "FAILED", detail: "missing tenant or website id" };
  }
  return emitPlatformEventSafely({
    tenantId: params.businessId,
    eventType: "website.published",
    kind: "website",
    subjectId: params.websiteId,
    emit: async ({ tenantId, subjectId }) => {
      const { platformEvents } = await import("./producers");
      return platformEvents.websitePublished({ tenantId, websiteId: subjectId, version: params.version });
    },
  });
}

/** Studio rollback → automation event, so a workflow can react to a site going back a version. */
export async function emitWebsiteReverted(params: {
  businessId: string;
  websiteId: string;
  version: number;
}): Promise<EmitOutcome> {
  if (!params.businessId || !params.websiteId) {
    return { emitted: false, reason: "FAILED", detail: "missing tenant or website id" };
  }
  return emitPlatformEventSafely({
    tenantId: params.businessId,
    eventType: "website.reverted",
    kind: "website",
    subjectId: params.websiteId,
    emit: async ({ tenantId, subjectId }) => {
      const { platformEvents } = await import("./producers");
      return platformEvents.websiteReverted({ tenantId, websiteId: subjectId, version: params.version });
    },
  });
}

/**
 * AI Front Desk human handoff → automation event.
 *
 * A conversation escalating to a person is the single most useful Front Desk signal for an
 * owner's automation: it is the moment their attention is actually required. The event names the
 * conversation only — no transcript, no customer contact details — so a workflow cannot leak a
 * conversation into a third-party endpoint.
 */
export async function emitConversationHandoff(params: {
  businessId: string;
  conversationId: string;
}): Promise<EmitOutcome> {
  if (!params.businessId || !params.conversationId) {
    return { emitted: false, reason: "FAILED", detail: "missing tenant or conversation id" };
  }
  return emitPlatformEventSafely({
    tenantId: params.businessId,
    eventType: "conversation.handoff",
    kind: "conversation",
    subjectId: params.conversationId,
    emit: async ({ tenantId, subjectId }) => {
      const { platformEvents } = await import("./producers");
      return platformEvents.conversationHandoff({ tenantId, conversationId: subjectId });
    },
  });
}

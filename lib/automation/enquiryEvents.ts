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

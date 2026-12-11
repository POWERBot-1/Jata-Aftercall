/**
 * JATA AFTERCALL — fire-and-forget event emission for existing business paths.
 *
 * Existing business code (an enquiry, an order, a booking) should call this, not the producer
 * directly. It exists to make one guarantee impossible to get wrong at a call site:
 *
 *   Emitting an event can never fail the business operation that emitted it.
 *
 * `createEnquiry` returning an error because the automation event table had a bad minute would
 * be a catastrophic regression: the customer's enquiry is the product, the notification about
 * it is a convenience. So this helper catches everything, never throws, and returns a result
 * the caller may log but must not branch on.
 *
 * It is also where a deployment turns emission off wholesale: if `AUTOMATION_EVENTS_DISABLED`
 * is set, every call is a no-op. That is the Level 1 rollback lever for event flow, and it does
 * not require a code deploy.
 */

import { platformAudit } from "../integration/audit";

export type EmitOutcome =
  | { emitted: true; duplicate: boolean; eventId: string }
  | { emitted: false; reason: "DISABLED" | "FAILED"; detail?: string };

/** True when event emission is switched off for this process. */
export function eventsDisabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return String(env.AUTOMATION_EVENTS_DISABLED ?? "").toLowerCase() === "true";
}

/**
 * Emit one platform event, swallowing every failure.
 *
 * `emit` is injected so this stays testable and so the caller does not pull the producer (and
 * therefore Prisma) into a module that might otherwise be import-safe.
 */
export async function emitPlatformEventSafely(params: {
  tenantId: string;
  eventType: string;
  kind: "enquiry" | "order" | "booking" | "conversation" | "website" | "payment";
  subjectId: string;
  emit: (input: { tenantId: string; subjectId: string }) => Promise<
    { ok: true; duplicate?: boolean; eventId?: string } | { ok: false; code?: string; message?: string }
  >;
  env?: NodeJS.ProcessEnv;
  correlationId?: string;
}): Promise<EmitOutcome> {
  if (eventsDisabled(params.env)) return { emitted: false, reason: "DISABLED" };

  try {
    const result = await params.emit({ tenantId: params.tenantId, subjectId: params.subjectId });
    if (result.ok === true) {
      return {
        emitted: true,
        duplicate: Boolean(result.duplicate),
        eventId: result.eventId ?? "",
      };
    }
    // A producer that refuses (bad tenant, validation) is a defect to see, not to hide.
    platformAudit.record({
      source: "automation_engine",
      action: "event.emit_refused",
      outcome: "FAILURE",
      tenantId: params.tenantId,
      correlationId: params.correlationId,
      subjectType: params.kind,
      subjectId: params.subjectId,
      metadata: { eventType: params.eventType, code: result.code ?? null },
    });
    return { emitted: false, reason: "FAILED", detail: result.message ?? result.code ?? "refused" };
  } catch (error) {
    // Never rethrow. The business fact stands; the event can be replayed from the fact.
    platformAudit.record({
      source: "automation_engine",
      action: "event.emit_failed",
      outcome: "FAILURE",
      tenantId: params.tenantId,
      correlationId: params.correlationId,
      subjectType: params.kind,
      subjectId: params.subjectId,
      metadata: {
        eventType: params.eventType,
        reason: error instanceof Error ? error.message.slice(0, 200) : "unknown",
      },
    });
    return { emitted: false, reason: "FAILED", detail: "producer threw" };
  }
}

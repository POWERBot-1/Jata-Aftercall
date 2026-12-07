/**
 * Automation event emission — the fail-safe guarantee.
 *
 * The property under test is a negative one, which is why it needs a test at all: emitting an
 * event must be *incapable* of breaking the business operation that emitted it. A thrown
 * producer, a refusing producer, a disabled deployment and a duplicate delivery all have to
 * end the same way — the enquiry stands.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { emitPlatformEventSafely, eventsDisabled } from "@/lib/automation/emit";
import { platformAudit } from "@/lib/integration/audit";

const TENANT = "cmtenantA0000000000000000";

function env(overrides: Record<string, string> = {}): NodeJS.ProcessEnv {
  return { ...overrides } as unknown as NodeJS.ProcessEnv;
}

beforeEach(() => platformAudit.clear());

describe("eventsDisabled", () => {
  it("is off unless explicitly set to true", () => {
    expect(eventsDisabled(env())).toBe(false);
    expect(eventsDisabled(env({ AUTOMATION_EVENTS_DISABLED: "false" }))).toBe(false);
    expect(eventsDisabled(env({ AUTOMATION_EVENTS_DISABLED: "1" }))).toBe(false);
  });

  it("is on for the documented values, case-insensitively", () => {
    expect(eventsDisabled(env({ AUTOMATION_EVENTS_DISABLED: "true" }))).toBe(true);
    expect(eventsDisabled(env({ AUTOMATION_EVENTS_DISABLED: "TRUE" }))).toBe(true);
  });
});

describe("emitPlatformEventSafely", () => {
  it("reports a successful emission with its event id", async () => {
    const emit = vi.fn(async () => ({ ok: true as const, eventId: "evt_1", duplicate: false }));
    const result = await emitPlatformEventSafely({
      tenantId: TENANT,
      eventType: "enquiry.created",
      kind: "enquiry",
      subjectId: "enq_1",
      emit,
    });
    expect(result).toEqual({ emitted: true, duplicate: false, eventId: "evt_1" });
    expect(emit).toHaveBeenCalledWith({ tenantId: TENANT, subjectId: "enq_1" });
  });

  it("reports a duplicate as an emitted non-event rather than an error", async () => {
    const result = await emitPlatformEventSafely({
      tenantId: TENANT,
      eventType: "enquiry.created",
      kind: "enquiry",
      subjectId: "enq_1",
      emit: async () => ({ ok: true, eventId: "evt_1", duplicate: true }),
    });
    expect(result).toEqual({ emitted: true, duplicate: true, eventId: "evt_1" });
  });

  it("never throws when the producer throws, and audits the failure", async () => {
    const result = await emitPlatformEventSafely({
      tenantId: TENANT,
      eventType: "enquiry.created",
      kind: "enquiry",
      subjectId: "enq_1",
      emit: async () => {
        throw new Error("database is down");
      },
    });
    expect(result).toEqual({ emitted: false, reason: "FAILED", detail: "producer threw" });
    const records = platformAudit.forTenant(TENANT, { action: "event.emit_failed" });
    expect(records.length).toBe(1);
  });

  it("never throws when the producer refuses, and audits the refusal", async () => {
    const result = await emitPlatformEventSafely({
      tenantId: TENANT,
      eventType: "enquiry.created",
      kind: "enquiry",
      subjectId: "enq_1",
      emit: async () => ({ ok: false, code: "MISSING_TENANT_SCOPE", message: "no tenant" }),
    });
    expect(result).toEqual({ emitted: false, reason: "FAILED", detail: "no tenant" });
    expect(platformAudit.forTenant(TENANT, { action: "event.emit_refused" }).length).toBe(1);
  });

  it("does not call the producer at all when emission is disabled", async () => {
    const emit = vi.fn();
    const result = await emitPlatformEventSafely({
      tenantId: TENANT,
      eventType: "enquiry.created",
      kind: "enquiry",
      subjectId: "enq_1",
      emit,
      env: env({ AUTOMATION_EVENTS_DISABLED: "true" }),
    });
    expect(result).toEqual({ emitted: false, reason: "DISABLED" });
    expect(emit).not.toHaveBeenCalled();
  });

  it("swallows a synchronous throw as well as a rejection", async () => {
    // A producer built from a non-async helper can throw before returning a promise.
    const result = await emitPlatformEventSafely({
      tenantId: TENANT,
      eventType: "order.created",
      kind: "order",
      subjectId: "ord_1",
      emit: (() => {
        throw new Error("sync boom");
      }) as never,
    });
    expect(result.emitted).toBe(false);
  });
});

describe("enquiry bridge", () => {
  it("refuses to emit without both identifiers, without touching the producer", async () => {
    const { emitEnquiryCreated } = await import("@/lib/automation/enquiryEvents");
    expect(await emitEnquiryCreated({ businessId: "", enquiryId: "enq_1" })).toMatchObject({ emitted: false });
    expect(await emitEnquiryCreated({ businessId: TENANT, enquiryId: "" })).toMatchObject({ emitted: false });
  });
});

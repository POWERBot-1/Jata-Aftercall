/**
 * Caller-ID authorization and outbound destination safety tests.
 * Ensures businesses can only dial with their own authorized Telnyx DID, never spoof
 * another tenant's number, never dial emergency shortcodes, and obey prefix allowlists.
 */
import { describe, expect, it } from "vitest";
import {
  authorizeOutboundCallerId,
  isEmergencyNumber,
  normalizeStrictE164,
  parseAllowedCallerIds,
  parseAllowedPrefixes,
  validateOutboundDestination,
} from "@/lib/voice/caller-id";
import type { InboundNumberRow } from "@/lib/voice/call-events";

function storeWithNumbers(rows: InboundNumberRow[]) {
  return {
    async findActiveInboundNumbers(): Promise<InboundNumberRow[]> {
      return rows;
    },
  };
}

describe("Voice caller-ID normalization & authorization", () => {
  it("normalizes strict E.164 and Kenyan local numbers while rejecting malformed/SIP strings", () => {
    expect(normalizeStrictE164("+254724317010")).toBe("+254724317010");
    expect(normalizeStrictE164("0724317010")).toBe("+254724317010");
    expect(normalizeStrictE164("254724317010")).toBe("+254724317010");
    expect(normalizeStrictE164("+254 20 555 1234")).toBe("+254205551234");
    expect(normalizeStrictE164("sip:spoof@attacker.example")).toBeNull();
    expect(normalizeStrictE164("999")).toBeNull();
    expect(normalizeStrictE164("+0123456789")).toBeNull();
    expect(normalizeStrictE164("")).toBeNull();
  });

  it("identifies Kenyan and international emergency numbers", () => {
    expect(isEmergencyNumber("999")).toBe(true);
    expect(isEmergencyNumber("112")).toBe(true);
    expect(isEmergencyNumber("911")).toBe(true);
    expect(isEmergencyNumber("+254999")).toBe(true);
    expect(isEmergencyNumber("+254724317010")).toBe(false);
  });

  it("authorizes a tenant's own active DID (explicit or default)", async () => {
    const store = storeWithNumbers([
      { businessId: "biz_a", e164: "+254207900100" },
      { businessId: "biz_b", e164: "+254207900200" },
    ]);

    const explicit = await authorizeOutboundCallerId({
      store,
      businessId: "biz_a",
      requestedFrom: "+254207900100",
      env: {},
    });
    expect(explicit).toEqual({ authorized: true, callerId: "+254207900100", businessId: "biz_a" });

    const resolvedDefault = await authorizeOutboundCallerId({
      store,
      businessId: "biz_a",
      env: {},
    });
    expect(resolvedDefault).toEqual({ authorized: true, callerId: "+254207900100", businessId: "biz_a" });
  });

  it("rejects cross-tenant caller-ID spoofing outright", async () => {
    const store = storeWithNumbers([
      { businessId: "biz_a", e164: "+254207900100" },
      { businessId: "biz_b", e164: "+254207900200" },
    ]);

    const spoof = await authorizeOutboundCallerId({
      store,
      businessId: "biz_a",
      requestedFrom: "+254207900200",
      env: {},
    });
    expect(spoof).toMatchObject({
      authorized: false,
      reason: "CROSS_TENANT_CALLER_ID",
      requestedCallerId: "+254207900200",
    });
  });

  it("rejects unowned numbers and businesses with no assigned DID", async () => {
    const store = storeWithNumbers([{ businessId: "biz_a", e164: "+254207900100" }]);

    const unowned = await authorizeOutboundCallerId({
      store,
      businessId: "biz_a",
      requestedFrom: "+254700000999",
      env: {},
    });
    expect(unowned).toMatchObject({ authorized: false, reason: "CALLER_ID_NOT_OWNED" });

    const noneAssigned = await authorizeOutboundCallerId({
      store,
      businessId: "biz_c",
      env: {},
    });
    expect(noneAssigned).toMatchObject({ authorized: false, reason: "NO_AUTHORIZED_CALLER_ID" });
  });

  it("fails closed when a number is ambiguously assigned to multiple tenants", async () => {
    const store = storeWithNumbers([
      { businessId: "biz_a", e164: "+254207900100" },
      { businessId: "biz_b", e164: "254207900100" },
    ]);

    const result = await authorizeOutboundCallerId({
      store,
      businessId: "biz_a",
      requestedFrom: "+254207900100",
      env: {},
    });
    expect(result).toMatchObject({ authorized: false, reason: "CROSS_TENANT_CALLER_ID" });
  });

  it("enforces optional platform TELNYX_ALLOWED_CALLER_IDS allowlist as defense in depth", async () => {
    const store = storeWithNumbers([{ businessId: "biz_a", e164: "+254207900100" }]);

    const blocked = await authorizeOutboundCallerId({
      store,
      businessId: "biz_a",
      requestedFrom: "+254207900100",
      env: { TELNYX_ALLOWED_CALLER_IDS: "+254207900999" },
    });
    expect(blocked).toMatchObject({ authorized: false, reason: "CALLER_ID_NOT_ALLOWLISTED" });

    const allowed = await authorizeOutboundCallerId({
      store,
      businessId: "biz_a",
      requestedFrom: "+254207900100",
      env: { TELNYX_ALLOWED_CALLER_IDS: "+254207900999,+254207900100" },
    });
    expect(allowed).toEqual({ authorized: true, callerId: "+254207900100", businessId: "biz_a" });
  });

  it("validates outbound destinations against emergency numbers, self-dialing and prefix allowlists", () => {
    expect(parseAllowedCallerIds("+254207900100, invalid, 0724317010")).toEqual(
      new Set(["+254207900100", "+254724317010"]),
    );
    expect(parseAllowedPrefixes("+254, +255, bad")).toEqual(["+254", "+255"]);

    expect(
      validateOutboundDestination({ to: "999", from: "+254207900100", env: {} }),
    ).toMatchObject({ valid: false, reason: "EMERGENCY_NUMBER_PROHIBITED" });

    expect(
      validateOutboundDestination({ to: "+254207900100", from: "+254207900100", env: {} }),
    ).toMatchObject({ valid: false, reason: "SELF_DIAL_PROHIBITED" });

    expect(
      validateOutboundDestination({
        to: "+442079460958",
        from: "+254207900100",
        env: { VOICE_OUTBOUND_ALLOWED_PREFIXES: "+254" },
      }),
    ).toMatchObject({ valid: false, reason: "DESTINATION_PREFIX_NOT_ALLOWED" });

    expect(
      validateOutboundDestination({
        to: "0724317010",
        from: "+254207900100",
        env: { VOICE_OUTBOUND_ALLOWED_PREFIXES: "+254" },
      }),
    ).toEqual({ valid: true, destination: "+254724317010" });
  });
});

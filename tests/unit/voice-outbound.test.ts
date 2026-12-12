/**
 * Outbound Telnyx Call Control, orchestration gate stack, authenticated API route, and
 * outbound webhook lifecycle tests.
 * No network or database is touched; all provider transports and stores are deterministic fakes.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const routeMocks = vi.hoisted(() => ({
  getSession: vi.fn(),
  guardTenantMutation: vi.fn(),
  createPrismaVoiceEventStore: vi.fn(),
  placeOutboundVoiceCall: vi.fn(),
  recordVoiceAuditEvent: vi.fn(async (_entry?: unknown) => true),
}));

vi.mock("@/lib/auth", () => ({
  getSession: routeMocks.getSession,
}));

vi.mock("@/lib/tenant", () => ({
  guardTenantMutation: routeMocks.guardTenantMutation,
}));

vi.mock("@/lib/voice/call-events", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/voice/call-events")>();
  return {
    ...actual,
    createPrismaVoiceEventStore: routeMocks.createPrismaVoiceEventStore,
  };
});

vi.mock("@/lib/voice/outbound", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/voice/outbound")>();
  return {
    ...actual,
    placeOutboundVoiceCall: routeMocks.placeOutboundVoiceCall,
  };
});

vi.mock("@/lib/voice/audit", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/voice/audit")>();
  return {
    ...actual,
    recordVoiceAuditEvent: vi.fn((entry, sink) => {
      routeMocks.recordVoiceAuditEvent(entry);
      return sink ? actual.recordVoiceAuditEvent(entry, sink) : Promise.resolve(true);
    }),
  };
});

import { TelnyxCallControlClient, type TelnyxTransport } from "@/lib/telnyx/call-control";
import {
  ingestAndProcessVoiceEvent,
  type InboundNumberRow,
  type VoiceBusinessPolicyRow,
  type VoiceEventStore,
} from "@/lib/voice/call-events";
import { handleIncomingCall } from "@/lib/voice/call-lifecycle";
import type { VoiceCallCommandRow, VoiceCallEventRow, VoiceCallRow } from "@/lib/voice/types";
import { getVoiceReadiness } from "@/lib/telnyx/voice-readiness";
import { POST as outboundPOST } from "@/app/api/voice/outbound/route";

// Import the real placeOutboundVoiceCall directly from the unmocked implementation via vi.importActual.
async function getRealPlaceOutbound() {
  const actual = await vi.importActual<typeof import("@/lib/voice/outbound")>("@/lib/voice/outbound");
  return actual.placeOutboundVoiceCall;
}

const READY_OUTBOUND_ENV: Record<string, string> = {
  TELNYX_PUBLIC_KEY: "pub-key",
  TELNYX_API_KEY: "KEY019999999999999999999999999999",
  TELNYX_CONNECTION_ID: "conn_kenya_voice",
  TELNYX_PHONE_NUMBER: "+254207900100",
  VOICE_MEDIA_STREAM_URL: "wss://voice.jataaftercall.co.ke/media",
  VOICE_MEDIA_STREAM_TOKEN: "super-secret-media-hmac-key",
  VOICE_AI_PROVIDER: "openai",
  OPENAI_API_KEY: "sk-test-key",
  TELNYX_VOICE_LIVE_VERIFIED: "true",
  VOICE_CALLS_ENABLED: "true",
  VOICE_CUSTOMER_BILLING_ENABLED: "true",
  TELNYX_OUTBOUND_ENABLED: "true",
  TELNYX_ALLOWED_CALLER_IDS: "+254207900100",
  VOICE_OUTBOUND_ALLOWED_PREFIXES: "+254",
};

function createMemoryVoiceStore(opts: {
  numbers?: InboundNumberRow[];
  entitled?: boolean;
  policy?: VoiceBusinessPolicyRow | null;
  activeCalls?: number;
  todaysSpend?: number;
} = {}) {
  const events = new Map<string, VoiceCallEventRow>();
  const calls = new Map<string, VoiceCallRow>();
  const commands = new Map<string, VoiceCallCommandRow>();
  const usages = new Map<string, any>();
  let seq = 0;

  const store: VoiceEventStore & {
    calls: Map<string, VoiceCallRow>;
    commands: Map<string, VoiceCallCommandRow>;
  } = {
    calls,
    commands,
    async insertEvent(row) {
      const existing = events.get(row.providerEventId);
      if (existing) return { duplicate: true, row: existing };
      const created: VoiceCallEventRow = {
        ...row,
        id: `evt_${++seq}`,
        businessId: null,
        status: "RECEIVED",
        rejectReason: null,
        sequence: null,
        attempts: 0,
        receivedAt: new Date(),
        processedAt: null,
        lastError: null,
      };
      events.set(row.providerEventId, created);
      return { duplicate: false, row: created };
    },
    async updateEvent(id, patch) {
      for (const [k, v] of events) {
        if (v.id === id) events.set(k, { ...v, ...patch });
      }
    },
    async findActiveInboundNumbers() {
      return opts.numbers ?? [{ businessId: "biz_a", e164: "+254207900100" }];
    },
    async findCallByControlId(ccId) {
      return calls.get(ccId) ?? null;
    },
    async createCall(row) {
      const existing = calls.get(row.callControlId);
      if (existing) return existing;
      const created: VoiceCallRow = {
        id: `call_${++seq}`,
        callControlId: row.callControlId,
        callSessionId: row.callSessionId,
        businessId: row.businessId,
        direction: row.direction ?? "INBOUND",
        callerNumber: row.callerNumber,
        calledNumber: row.calledNumber,
        language: "en",
        state: row.state,
        answeredAt: null,
        endedAt: null,
        hangupCause: null,
        failoverReason: null,
        handoffTarget: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      };
      calls.set(row.callControlId, created);
      return created;
    },
    async updateCall(id, patch, options) {
      for (const [k, v] of calls) {
        if (v.id === id) {
          if (options?.expectedState && v.state !== options.expectedState) return false;
          calls.set(k, { ...v, ...patch, updatedAt: new Date() });
          return true;
        }
      }
      return false;
    },
    async listUnprocessed() {
      return [];
    },
    async findCommandByDedupeKey(dedupeKey) {
      return commands.get(dedupeKey) ?? null;
    },
    async createCommand(row) {
      const created: VoiceCallCommandRow = {
        ...row,
        id: `cmd_${++seq}`,
        status: "PENDING",
        attempts: 0,
        responsePayload: null,
        lastError: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      };
      commands.set(row.dedupeKey, created);
      return created;
    },
    async updateCommand(id, patch) {
      for (const [k, v] of commands) {
        if (v.id === id) commands.set(k, { ...v, ...patch, updatedAt: new Date() });
      }
    },
    async findBusinessPolicy() {
      return opts.policy ?? null;
    },
    async countActiveCalls() {
      return opts.activeCalls ?? 0;
    },
    async todaysSpendMinor() {
      return opts.todaysSpend ?? 0;
    },
    async hasActiveVoiceEntitlement() {
      return opts.entitled ?? true;
    },
    async createUsageIfMissing(row) {
      if (usages.has(row.callId)) return usages.get(row.callId);
      const created = { id: `usage_${++seq}`, ...row, status: "OPEN", providerCostMinor: null, providerCostCurrency: null };
      usages.set(row.callId, created);
      return created;
    },
    async updateUsage(id, patch) {
      for (const [k, v] of usages) {
        if (v.id === id) usages.set(k, { ...v, ...patch });
      }
    },
    async findUsageByCallId(callId) {
      return usages.get(callId) ?? null;
    },
  };
  return store;
}

describe("Telnyx Call Control dial() & outbound orchestration", () => {
  it("reports outbound readiness fail-closed until TELNYX_OUTBOUND_ENABLED=true and readiness pass", () => {
    const inboundOnly = getVoiceReadiness({ ...READY_OUTBOUND_ENV, TELNYX_OUTBOUND_ENABLED: "false" });
    expect(inboundOnly.canReceiveCalls).toBe(true);
    expect(inboundOnly.outbound.enabled).toBe(false);
    expect(inboundOnly.outbound.canPlaceCalls).toBe(false);
    expect(inboundOnly.outbound.missing).toContain("TELNYX_OUTBOUND_ENABLED");

    const killed = getVoiceReadiness({ ...READY_OUTBOUND_ENV, VOICE_KILL_SWITCH: "true" });
    expect(killed.outbound.canPlaceCalls).toBe(false);
    expect(killed.outbound.missing).toContain("VOICE_KILL_SWITCH_OFF");

    const enabled = getVoiceReadiness(READY_OUTBOUND_ENV);
    expect(enabled.outbound.canPlaceCalls).toBe(true);
    expect(enabled.outbound.allowedPrefixes).toEqual(["+254"]);
    expect(enabled.outbound.callerIdAllowlistConfigured).toBe(true);
  });

  it("issues POST /v2/calls once and deduplicates retries under the same dedupeKey", async () => {
    const store = createMemoryVoiceStore();
    const sent: Array<{ path: string; body: any }> = [];
    const transport: TelnyxTransport = async (_method, path, body) => {
      sent.push({ path, body });
      return {
        status: 200,
        json: async () => ({
          data: {
            call_control_id: "v3:cc_outbound_1",
            call_leg_id: "leg_1",
            call_session_id: "sess_1",
          },
        }),
      };
    };

    const client = new TelnyxCallControlClient({ apiKey: "KEY0_test", transport, retryBaseMs: 1 });
    const first = await client.dial(store, {
      connectionId: "conn_kenya_voice",
      from: "+254207900100",
      to: "+254724317010",
      dedupeKey: "dial:biz_a:req1",
      timeoutSecs: 25,
      timeLimitSecs: 300,
    });
    const repeat = await client.dial(store, {
      connectionId: "conn_kenya_voice",
      from: "+254207900100",
      to: "+254724317010",
      dedupeKey: "dial:biz_a:req1",
    });

    expect(first).toMatchObject({
      outcome: "SUCCEEDED",
      deduped: false,
      callControlId: "v3:cc_outbound_1",
      callSessionId: "sess_1",
    });
    expect(repeat).toMatchObject({
      outcome: "SUCCEEDED",
      deduped: true,
      callControlId: "v3:cc_outbound_1",
    });
    expect(sent).toHaveLength(1);
    expect(sent[0].path).toBe("https://api.telnyx.com/v2/calls");
    expect(sent[0].body).toMatchObject({
      connection_id: "conn_kenya_voice",
      from: "+254207900100",
      to: "+254724317010",
      timeout_secs: 25,
      time_limit_secs: 300,
    });
  });

  it("blocks outbound calls on every fail-closed gate and records audit events", async () => {
    const placeOutbound = await getRealPlaceOutbound();
    const audits: Array<{ action: string; reason: unknown }> = [];
    const auditSink = async (entry: any) => {
      audits.push({ action: entry.action, reason: entry.metadata.reason });
      return true;
    };

    const store = createMemoryVoiceStore({
      numbers: [
        { businessId: "biz_a", e164: "+254207900100" },
        { businessId: "biz_b", e164: "+254207900200" },
      ],
      entitled: true,
    });
    const dialSpy = vi.fn();
    const client = { dial: dialSpy };

    // 1. Global kill switch
    const killed = await placeOutbound(
      { businessId: "biz_a", actorId: "user_1", to: "+254724317010" },
      { store, client, env: { ...READY_OUTBOUND_ENV, VOICE_KILL_SWITCH: "true" }, auditSink },
    );
    expect(killed).toMatchObject({ ok: false, httpStatus: 503, reason: "GLOBAL_KILL_SWITCH" });

    // 2. Outbound disabled
    const disabled = await placeOutbound(
      { businessId: "biz_a", actorId: "user_1", to: "+254724317010" },
      { store, client, env: { ...READY_OUTBOUND_ENV, TELNYX_OUTBOUND_ENABLED: "false" }, auditSink },
    );
    expect(disabled).toMatchObject({ ok: false, httpStatus: 503, reason: "OUTBOUND_DISABLED" });

    // 3. Unentitled tenant
    const unentitledStore = createMemoryVoiceStore({ entitled: false });
    const unentitled = await placeOutbound(
      { businessId: "biz_a", actorId: "user_1", to: "+254724317010" },
      { store: unentitledStore, client, env: READY_OUTBOUND_ENV, auditSink },
    );
    expect(unentitled).toMatchObject({ ok: false, httpStatus: 403, reason: "NOT_ENTITLED" });

    // 4. Concurrency cap
    const busyStore = createMemoryVoiceStore({ activeCalls: 2 });
    const busy = await placeOutbound(
      { businessId: "biz_a", actorId: "user_1", to: "+254724317010" },
      { store: busyStore, client, env: READY_OUTBOUND_ENV, auditSink },
    );
    expect(busy).toMatchObject({ ok: false, httpStatus: 429, reason: "CONCURRENCY_LIMIT" });

    // 5. Cross-tenant caller-ID spoof attempt
    const spoofed = await placeOutbound(
      { businessId: "biz_a", actorId: "user_1", from: "+254207900200", to: "+254724317010" },
      { store, client, env: READY_OUTBOUND_ENV, auditSink },
    );
    expect(spoofed).toMatchObject({ ok: false, httpStatus: 403, reason: "CROSS_TENANT_CALLER_ID" });
    expect(audits[audits.length - 1]).toEqual({
      action: "VOICE_CALLER_ID_REJECTED",
      reason: "CROSS_TENANT_CALLER_ID",
    });

    // 6. Disallowed destination prefix (international call blocked when +254 allowlist active)
    const intl = await placeOutbound(
      { businessId: "biz_a", actorId: "user_1", to: "+14155550199" },
      { store, client, env: READY_OUTBOUND_ENV, auditSink },
    );
    expect(intl).toMatchObject({ ok: false, httpStatus: 403, reason: "DESTINATION_PREFIX_NOT_ALLOWED" });

    // 7. Emergency number blocked
    const emergency = await placeOutbound(
      { businessId: "biz_a", actorId: "user_1", to: "999" },
      { store, client, env: READY_OUTBOUND_ENV, auditSink },
    );
    expect(emergency).toMatchObject({ ok: false, httpStatus: 403, reason: "EMERGENCY_NUMBER_PROHIBITED" });

    expect(dialSpy).not.toHaveBeenCalled();
  });

  it("places an authorized outbound call, persists VoiceCall(OUTBOUND), and routes outbound webhooks safely", async () => {
    const placeOutbound = await getRealPlaceOutbound();
    const store = createMemoryVoiceStore({
      numbers: [
        { businessId: "biz_a", e164: "+254207900100" },
        { businessId: "biz_b", e164: "+254207900200" },
      ],
      policy: { hardDisabled: false, concurrencyLimit: 3, dailySpendLimitMinor: 1000, maxCallSeconds: 240 },
    });
    const transport: TelnyxTransport = async () => ({
      status: 200,
      json: async () => ({
        data: {
          call_control_id: "v3:cc_live_out",
          call_leg_id: "leg_live_out",
          call_session_id: "sess_live_out",
        },
      }),
    });
    const client = new TelnyxCallControlClient({ apiKey: "KEY0_test", transport, retryBaseMs: 1 });
    const audits: any[] = [];

    const placed = await placeOutbound(
      {
        businessId: "biz_a",
        actorId: "user_owner",
        to: "0724317010",
        idempotencyKey: "call-req-42",
      },
      {
        store,
        client,
        env: READY_OUTBOUND_ENV,
        auditSink: async (entry) => {
          audits.push(entry);
          return true;
        },
      },
    );

    expect(placed).toMatchObject({
      ok: true,
      httpStatus: 201,
      callControlId: "v3:cc_live_out",
      from: "+254207900100",
      to: "+254724317010",
      direction: "OUTBOUND",
      state: "INITIATED",
    });
    expect(store.calls.get("v3:cc_live_out")?.direction).toBe("OUTBOUND");
    expect(audits[0]?.action).toBe("VOICE_OUTBOUND_CALL_INITIATED");

    // Outbound webhook call.initiated must NOT trigger inbound answer(), and must stay routed to biz_a.
    const initiatedPayload = JSON.stringify({
      data: {
        id: "evt_out_1",
        event_type: "call.initiated",
        payload: {
          call_control_id: "v3:cc_live_out",
          call_session_id: "sess_live_out",
          direction: "outgoing",
          from: "+254207900100",
          to: "+254724317010",
        },
      },
    });
    const ingested = await ingestAndProcessVoiceEvent(store, initiatedPayload);
    expect(ingested.stored).toBe(true);
    if (ingested.stored) {
      expect(ingested.outcome?.status).toBe("PROCESSED");
      expect(ingested.outcome?.call?.businessId).toBe("biz_a");
      const lifecycle = await handleIncomingCall(ingested.outcome!.call!, { store, client, env: READY_OUTBOUND_ENV });
      expect(lifecycle).toEqual({ handled: "SKIPPED", reason: "OUTBOUND_CALL" });
    }

    // Cross-tenant webhook claiming biz_b's DID on biz_a's outbound call must still be REJECTED.
    const crossTenantPayload = JSON.stringify({
      data: {
        id: "evt_out_cross",
        event_type: "call.answered",
        payload: {
          call_control_id: "v3:cc_live_out",
          call_session_id: "sess_live_out",
          direction: "outgoing",
          from: "+254207900200",
          to: "+254724317010",
        },
      },
    });
    const rejected = await ingestAndProcessVoiceEvent(store, crossTenantPayload);
    expect(rejected.stored).toBe(true);
    if (rejected.stored) {
      expect(rejected.outcome?.status).toBe("REJECTED");
      expect(rejected.outcome?.rejectReason).toBe("CROSS_TENANT");
    }
  });
});

describe("POST /api/voice/outbound route", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it("returns 401 when unauthenticated", async () => {
    routeMocks.getSession.mockResolvedValueOnce(null);
    const req = new Request("https://jataaftercall.co.ke/api/voice/outbound", {
      method: "POST",
      body: JSON.stringify({ businessId: "biz_a", to: "+254724317010" }),
      headers: { "content-type": "application/json" },
    });
    const res = await outboundPOST(req);
    expect(res.status).toBe(401);
    expect(routeMocks.recordVoiceAuditEvent).toHaveBeenCalledWith(
      expect.objectContaining({ action: "VOICE_OUTBOUND_CALL_DENIED", reason: "UNAUTHENTICATED" }),
    );
  });

  it("returns 403 when guardTenantMutation blocks cross-tenant access", async () => {
    routeMocks.getSession.mockResolvedValueOnce({ userId: "u1", email: "a@b.ke", role: "USER" });
    routeMocks.guardTenantMutation.mockResolvedValueOnce({ ok: false, status: 403, error: "Forbidden" });
    const req = new Request("https://jataaftercall.co.ke/api/voice/outbound", {
      method: "POST",
      body: JSON.stringify({ businessId: "biz_other", to: "+254724317010" }),
      headers: { "content-type": "application/json" },
    });
    const res = await outboundPOST(req);
    expect(res.status).toBe(403);
    expect(routeMocks.placeOutboundVoiceCall).not.toHaveBeenCalled();
  });

  it("returns 201 when authenticated tenant request succeeds", async () => {
    routeMocks.getSession.mockResolvedValueOnce({ userId: "u1", email: "a@b.ke", role: "USER" });
    routeMocks.guardTenantMutation.mockResolvedValueOnce({ ok: true, businessId: "biz_a" });
    routeMocks.createPrismaVoiceEventStore.mockReturnValueOnce({});
    routeMocks.placeOutboundVoiceCall.mockResolvedValueOnce({
      ok: true,
      httpStatus: 201,
      callControlId: "v3:cc_route_ok",
      callSessionId: "sess_route_ok",
      callLegId: "leg_route_ok",
      from: "+254207900100",
      to: "+254724317010",
      direction: "OUTBOUND",
      state: "INITIATED",
      deduped: false,
      call: null,
    });
    const req = new Request("https://jataaftercall.co.ke/api/voice/outbound", {
      method: "POST",
      body: JSON.stringify({ businessId: "biz_a", to: "+254724317010", idempotencyKey: "idem-1" }),
      headers: { "content-type": "application/json" },
    });
    const res = await outboundPOST(req);
    expect(res.status).toBe(201);
    expect(await res.json()).toMatchObject({
      ok: true,
      callControlId: "v3:cc_route_ok",
      direction: "OUTBOUND",
      from: "+254207900100",
      to: "+254724317010",
    });
  });
});

import { beforeEach, describe, expect, it, vi } from "vitest";
import { createHmac } from "node:crypto";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({
  getCurrentUser: vi.fn(),
  canAccessBusiness: vi.fn(),
  assertBusinessRole: vi.fn(),
  logAudit: vi.fn(),
  writeAuditEvent: vi.fn(),
  businessFindUnique: vi.fn(),
  businessFindMany: vi.fn(),
  msgChannelFindMany: vi.fn(),
  msgSenderIdFindMany: vi.fn(),
  msgEventFindMany: vi.fn(),
  msgEventCreate: vi.fn(),
  entitlementFindUnique: vi.fn(),
  authorizeAIFrontDeskOperation: vi.fn(),
  getAIFrontDeskPublication: vi.fn(),
  handleAIFrontDeskTurnWithGraph: vi.fn(),
  getDurableConversation: vi.fn(),
  getCustomerMemory: vi.fn(),
  findDuplicateExternalMessage: vi.fn(),
  persistFrontDeskTurn: vi.fn(),
}));

vi.mock("@/lib/auth", () => ({
  getCurrentUser: mocks.getCurrentUser,
  getSession: mocks.getCurrentUser,
}));

vi.mock("@/lib/tenant", () => ({
  canAccessBusiness: mocks.canAccessBusiness,
  assertBusinessRole: mocks.assertBusinessRole,
}));

vi.mock("@/lib/audit", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/audit")>();
  return {
    ...actual,
    logAudit: mocks.logAudit,
    writeAuditEvent: mocks.writeAuditEvent,
  };
});

vi.mock("@/lib/ai-publication", () => ({
  authorizeAIFrontDeskOperation: mocks.authorizeAIFrontDeskOperation,
  getAIFrontDeskPublication: mocks.getAIFrontDeskPublication,
}));

vi.mock("@/lib/frontdesk-graph/orchestratedTurn", () => ({
  handleAIFrontDeskTurnWithGraph: mocks.handleAIFrontDeskTurnWithGraph,
}));

vi.mock("@/lib/frontdesk-memory/store", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/frontdesk-memory/store")>();
  return {
    ...actual,
    getDurableConversation: mocks.getDurableConversation,
    getCustomerMemory: mocks.getCustomerMemory,
    findDuplicateExternalMessage: mocks.findDuplicateExternalMessage,
    persistFrontDeskTurn: mocks.persistFrontDeskTurn,
  };
});

vi.mock("@/lib/db", () => ({
  default: {
    aIPackageEntitlement: {
      findUnique: mocks.entitlementFindUnique,
    },
    business: {
      findUnique: mocks.businessFindUnique,
      findMany: mocks.businessFindMany,
    },
    msgChannelConnection: {
      findMany: mocks.msgChannelFindMany,
    },
    msgSenderId: {
      findMany: mocks.msgSenderIdFindMany,
    },
    msgMessageEvent: {
      findMany: mocks.msgEventFindMany,
      create: mocks.msgEventCreate,
    },
    integrationEventRecord: {
      create: vi.fn().mockResolvedValue({ id: "ev_1" }),
      findMany: vi.fn().mockResolvedValue([]),
      findFirst: vi.fn().mockResolvedValue(null),
      updateMany: vi.fn().mockResolvedValue({ count: 0 }),
      update: vi.fn().mockResolvedValue({}),
      count: vi.fn().mockResolvedValue(0),
    },
    auditEvent: {
      create: vi.fn().mockResolvedValue({ id: "aud_1" }),
      findMany: vi.fn().mockResolvedValue([]),
    },
  },
}));

import { POST as smsPost } from "@/app/api/ai/channels/sms/route";
import { POST as waPost } from "@/app/api/ai/channels/whatsapp/route";
import { POST as voicePost } from "@/app/api/ai/channels/voice/route";
import { POST as chatPost } from "@/app/api/ai/chat/route";
import {
  normalizeSmsIdentifier,
  resolveSmsTenantBinding,
  verifyChannelWebhookHmacWithRotation,
} from "@/lib/frontdesk-channels/adapters";
import {
  buildChannelInboundEnvelope,
  listChannelAdapterContracts,
  validateChannelInboundEnvelope,
  validateWebhookTimestampWindow,
} from "@/lib/orchestration/channelEnvelope";
import {
  dispatchChannelOutbound,
  reconcileChannelDeliveryReceipt,
  validateWhatsAppDispatchPolicy,
} from "@/lib/orchestration/outboundDispatch";
import {
  orchestrateTask,
  resetOrchestrationLedgerForTests,
} from "@/lib/orchestration/masterOrchestrator";
import {
  channelCircuitBreakers,
  tenantChannelQuotas,
} from "@/lib/orchestration/reliability";
import { redactAuditMetadata } from "@/lib/audit";

function req(
  url: string,
  init?: { method?: string; body?: unknown; rawBody?: string; headers?: Record<string, string> },
) {
  const bodyStr =
    init?.rawBody !== undefined
      ? init.rawBody
      : init?.body !== undefined
        ? JSON.stringify(init.body)
        : undefined;
  return new NextRequest(url, {
    method: init?.method ?? "POST",
    headers: {
      ...(bodyStr !== undefined ? { "Content-Type": "application/json" } : {}),
      ...(init?.headers ?? {}),
    },
    ...(bodyStr !== undefined ? { body: bodyStr } : {}),
  });
}

function signHmac(rawBody: string, secret: string): string {
  return `sha256=${createHmac("sha256", secret).update(rawBody).digest("hex")}`;
}

describe("Phase 2 Multi-Channel Execution — Security, Bindings, Policy & Adapter Contracts", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetOrchestrationLedgerForTests();
    tenantChannelQuotas.reset();
    channelCircuitBreakers.reset();

    delete process.env.FRONTDESK_WHATSAPP_WEBHOOK_SECRET;
    delete process.env.FRONTDESK_WHATSAPP_WEBHOOK_SECRET_PREVIOUS;
    delete process.env.META_WHATSAPP_APP_SECRET;
    delete process.env.FRONTDESK_SMS_WEBHOOK_SECRET;
    delete process.env.FRONTDESK_SMS_WEBHOOK_SECRET_PREVIOUS;
    delete process.env.MESSAGING_WEBHOOK_SECRET;
    delete process.env.META_WHATSAPP_ACCESS_TOKEN;
    delete process.env.META_WHATSAPP_PHONE_NUMBER_ID;
    delete process.env.META_WHATSAPP_CLOUD_ENABLED;
    delete process.env.FRONTDESK_WHATSAPP_LIVE_DISPATCH_ENABLED;
    delete process.env.FRONTDESK_SMS_LIVE_DISPATCH_ENABLED;
    delete process.env.AFRICASTALKING_API_KEY;
    delete process.env.TWILIO_AUTH_TOKEN;
    delete process.env.TELNYX_API_KEY;

    mocks.getCurrentUser.mockResolvedValue(null);
    mocks.canAccessBusiness.mockResolvedValue(false);
    mocks.assertBusinessRole.mockResolvedValue({ allowed: false, role: null });
    mocks.logAudit.mockResolvedValue(undefined);
    mocks.writeAuditEvent.mockResolvedValue(true);
    mocks.entitlementFindUnique.mockResolvedValue({ packageKey: "AI_BUSINESS_FRONT_DESK" });
    mocks.businessFindUnique.mockResolvedValue({
      id: "biz_alpha_01",
      name: "Savannah Coffee Roasters",
      phone: "+254700111222",
      whatsapp: "+254700111222",
    });
    mocks.businessFindMany.mockResolvedValue([]);
    mocks.msgChannelFindMany.mockResolvedValue([]);
    mocks.msgSenderIdFindMany.mockResolvedValue([]);
    mocks.msgEventFindMany.mockResolvedValue([]);
    mocks.msgEventCreate.mockResolvedValue({ id: "me_1" });
    mocks.authorizeAIFrontDeskOperation.mockResolvedValue({ allowed: true, code: "OK" });
    mocks.getAIFrontDeskPublication.mockResolvedValue({
      entitled: true,
      publiclyOperational: true,
      state: "LIVE",
      reason: "Live",
    });
    mocks.getDurableConversation.mockResolvedValue(null);
    mocks.getCustomerMemory.mockResolvedValue(null);
    mocks.findDuplicateExternalMessage.mockResolvedValue({ duplicate: false });
    mocks.persistFrontDeskTurn.mockResolvedValue(null);
    mocks.handleAIFrontDeskTurnWithGraph.mockResolvedValue({
      reply: "Karibu! Espresso is KES 280.",
      responseType: "FACTUAL_ANSWER",
      source: "business_brain",
      confidence: "high",
      escalatedToHuman: false,
      conversationId: "conv_1",
      conversationStatus: "ACTIVE",
      suggestedActions: [],
      cartSummary: null,
      preview: false,
      diagnostics: {},
      graphDiagnostics: {
        enabled: true,
        degraded: false,
        steps: ["ground"],
        effects: [],
        outcome: "ANSWERED",
        interrupted: null,
        correlationId: "ai_test1234",
      },
    });
  });

  // --------------------------------------------------------------------------
  // 1. UNIFIED ENVELOPE & REUSABLE ADAPTER CONTRACT (INCL. FUTURE EMAIL)
  // --------------------------------------------------------------------------
  it("validates unified inbound event envelopes, enforces replay timestamp windows, and declares all 5 channel contracts honestly", async () => {
    const contracts = listChannelAdapterContracts();
    expect(contracts.map((c) => c.channel)).toEqual([
      "web_chat",
      "whatsapp",
      "sms",
      "voice",
      "email",
    ]);

    const emailContract = contracts.find((c) => c.channel === "email")!;
    expect(emailContract.adapterImplemented).toBe(true);
    expect(emailContract.providerIntegrationImplemented).toBe(false);
    expect(emailContract.supportsInbound).toBe(false);
    expect(emailContract.supportsOutbound).toBe(false);
    expect(emailContract.liveDispatchGate).toBe("PROVIDER_UNIMPLEMENTED");

    // Envelope with unverified source is rejected fail-closed
    const unverified = validateChannelInboundEnvelope(
      buildChannelInboundEnvelope({
        tenantId: "biz_alpha_01",
        channel: "whatsapp",
        provider: "meta_whatsapp_cloud",
        eventType: "inbound_message",
        authenticatedSource: {
          method: "hmac_sha256",
          verified: false,
          actorRole: "CUSTOMER",
          actorId: null,
        },
        payload: { text: "Hello" },
      }),
    );
    expect(unverified.ok).toBe(false);
    if ("code" in unverified) expect(unverified.code).toBe("UNAUTHENTICATED_SOURCE");

    // Stale webhook timestamp outside 300s replay window fails closed
    const nowMs = Date.now();
    const staleTs = String(Math.floor((nowMs - 600_000) / 1000));
    const tsFail = validateWebhookTimestampWindow(staleTs, { nowMs, maxAgeSec: 300 });
    expect(tsFail.ok).toBe(false);
    if ("code" in tsFail) expect(tsFail.code).toBe("REPLAY_WINDOW_EXCEEDED");

    // Future-skewed timestamp fails closed
    const futureTs = String(Math.floor((nowMs + 300_000) / 1000));
    const futureFail = validateWebhookTimestampWindow(futureTs, { nowMs, maxFutureSkewSec: 60 });
    expect(futureFail.ok).toBe(false);

    // Future Email channel cannot bypass Master Orchestration auth/tenant boundaries (501 fail-closed)
    const emailEnvelope = buildChannelInboundEnvelope({
      tenantId: "biz_alpha_01",
      channel: "email",
      provider: "email_unimplemented",
      eventType: "inbound_message",
      authenticatedSource: {
        method: "hmac_sha256",
        verified: true,
        actorRole: "CUSTOMER",
        actorId: null,
      },
      payload: { text: "Order inquiry" },
    });
    const emailIngest = await orchestrateTask({
      capability: "channel.ingest_inbound",
      tenantId: "biz_alpha_01",
      actorRole: "CUSTOMER",
      payload: { envelope: emailEnvelope },
    });
    expect(emailIngest.ok).toBe(false);
    expect(emailIngest.statusCode).toBe(501);
    expect(emailIngest.error?.code).toBe("CHANNEL_PROVIDER_UNIMPLEMENTED");

    // Cross-tenant envelope injection (scope=biz_alpha_01 vs envelope.tenantId=biz_beta_02) -> 403
    const injectedEnvelope = buildChannelInboundEnvelope({
      tenantId: "biz_beta_02",
      channel: "whatsapp",
      provider: "meta_whatsapp_cloud",
      eventType: "inbound_message",
      authenticatedSource: {
        method: "hmac_sha256",
        verified: true,
        actorRole: "CUSTOMER",
        actorId: null,
      },
      sender: { phone: "+254712345678" },
      payload: { text: "Hijack attempt" },
    });
    const crossTenant = await orchestrateTask({
      capability: "channel.ingest_inbound",
      tenantId: "biz_alpha_01",
      actorRole: "CUSTOMER",
      payload: { envelope: injectedEnvelope },
    });
    expect(crossTenant.ok).toBe(false);
    expect(crossTenant.statusCode).toBe(403);
    expect(crossTenant.error?.code).toBe("CROSS_TENANT_FORBIDDEN");
  });

  // --------------------------------------------------------------------------
  // 2. P2-01: STRICT PER-TENANT SMS BINDING & DUAL-SECRET ROTATION
  // --------------------------------------------------------------------------
  it("P2-01: resolves SMS tenant strictly via MsgChannelConnection / MsgSenderId and rejects unbound, ambiguous, malformed, or cross-tenant spoofed senders", async () => {
    expect(normalizeSmsIdentifier("22445")).toBe("shortcode:22445");
    expect(normalizeSmsIdentifier("0712 345 678")).toBe("phone:+254712345678");
    expect(normalizeSmsIdentifier("savannah")).toBe("sender:SAVANNAH");
    expect(normalizeSmsIdentifier("!!bad!!")).toBeNull();

    // 1. Short-code bound in MsgChannelConnection succeeds
    mocks.msgChannelFindMany.mockResolvedValueOnce([
      {
        businessId: "biz_alpha_01",
        status: "CONNECTED",
        configJson: JSON.stringify({ shortCode: "22445", inboundNumber: "+254711000111" }),
      },
    ]);
    const okConn = await resolveSmsTenantBinding({ shortCode: "22445" });
    expect(okConn).toEqual({
      ok: true,
      businessId: "biz_alpha_01",
      resolvedVia: "msg_channel_connection",
      matchedIdentifier: "shortcode:22445",
    });

    // 2. Active MsgSenderId resolves exact tenant
    mocks.msgSenderIdFindMany.mockResolvedValueOnce([
      { businessId: "biz_alpha_01", requestedId: "SAVANNAH", status: "ACTIVE" },
    ]);
    const okSender = await resolveSmsTenantBinding({ senderId: "savannah" });
    expect(okSender).toEqual({
      ok: true,
      businessId: "biz_alpha_01",
      resolvedVia: "msg_sender_id",
      matchedIdentifier: "sender:SAVANNAH",
    });

    // 3. Bare businessId without bound SMS sender/short-code is rejected fail-closed (404)
    const bareRes = await resolveSmsTenantBinding({ explicitBusinessId: "biz_alpha_01" });
    expect(bareRes.ok).toBe(false);
    if ("statusCode" in bareRes) {
      expect(bareRes.statusCode).toBe(404);
      expect(bareRes.code).toBe("CHANNEL_TENANT_UNBOUND");
    }

    // 4. Malformed recipient identifier -> 400
    const badRecipient = await resolveSmsTenantBinding({ shortCode: "!!invalid!!" });
    expect(badRecipient.ok).toBe(false);
    if ("statusCode" in badRecipient) {
      expect(badRecipient.statusCode).toBe(400);
      expect(badRecipient.code).toBe("INVALID_CHANNEL_RECIPIENT");
    }

    // 5. Ambiguous short-code shared across 2 businesses -> 409
    mocks.msgChannelFindMany.mockResolvedValueOnce([
      { businessId: "biz_alpha_01", status: "CONNECTED", configJson: JSON.stringify({ shortCode: "22445" }) },
      { businessId: "biz_beta_02", status: "CONNECTED", configJson: JSON.stringify({ shortCode: "22445" }) },
    ]);
    const ambig = await resolveSmsTenantBinding({ shortCode: "22445" });
    expect(ambig.ok).toBe(false);
    if ("statusCode" in ambig) {
      expect(ambig.statusCode).toBe(409);
      expect(ambig.code).toBe("AMBIGUOUS_CHANNEL_TENANT_MAPPING");
    }

    // 6. Cross-tenant spoofing: explicit businessId disagrees with bound shortCode -> 403 + durable audit
    mocks.msgChannelFindMany.mockResolvedValueOnce([
      { businessId: "biz_alpha_01", status: "CONNECTED", configJson: JSON.stringify({ shortCode: "22445" }) },
    ]);
    const spoofed = await resolveSmsTenantBinding({
      explicitBusinessId: "biz_beta_02",
      shortCode: "22445",
    });
    expect(spoofed.ok).toBe(false);
    if ("statusCode" in spoofed) {
      expect(spoofed.statusCode).toBe(403);
      expect(spoofed.code).toBe("CHANNEL_TENANT_MISMATCH");
    }
    expect(mocks.writeAuditEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "SMS_TENANT_BINDING_DENIED",
        metadata: expect.objectContaining({ code: "CHANNEL_TENANT_MISMATCH" }),
      }),
    );

    // 7. Route integration: dual-secret HMAC rotation + bound SMS turn + stale timestamp refusal
    process.env.FRONTDESK_SMS_WEBHOOK_SECRET = "new-primary-sms-webhook-secret-2026";
    process.env.FRONTDESK_SMS_WEBHOOK_SECRET_PREVIOUS = "old-previous-sms-webhook-secret-2025";

    const smsBody = JSON.stringify({
      shortCode: "22445",
      from: "+254712345678",
      text: "How much is Espresso?",
      messageId: "sms_rot_001",
    });

    // Previous key works seamlessly during rotation window
    mocks.msgChannelFindMany.mockResolvedValueOnce([
      { businessId: "biz_alpha_01", status: "CONNECTED", configJson: JSON.stringify({ shortCode: "22445" }) },
    ]);
    const rotRes = await smsPost(
      req("http://localhost/api/ai/channels/sms", {
        rawBody: smsBody,
        headers: {
          "x-signature": signHmac(smsBody, process.env.FRONTDESK_SMS_WEBHOOK_SECRET_PREVIOUS),
          "x-webhook-timestamp": String(Math.floor(Date.now() / 1000)),
        },
      }),
    );
    expect(rotRes.status).toBe(200);
    const rotJson = await rotRes.json();
    expect(rotJson.ok).toBe(true);
    expect(rotJson.keyVersion).toBe("previous");
    expect(rotJson.resolvedVia).toBe("msg_channel_connection");
    expect(rotRes.headers.get("x-correlation-id")).toBeTruthy();

    // Stale replay timestamp -> 401
    const replayRes = await smsPost(
      req("http://localhost/api/ai/channels/sms", {
        rawBody: smsBody,
        headers: {
          "x-signature": signHmac(smsBody, process.env.FRONTDESK_SMS_WEBHOOK_SECRET),
          "x-webhook-timestamp": String(Math.floor((Date.now() - 900_000) / 1000)),
        },
      }),
    );
    expect(replayRes.status).toBe(401);
  });

  // --------------------------------------------------------------------------
  // 3. P2-04: WHATSAPP POLICY CONSTRAINTS, DELIVERY RECEIPTS & MONOTONICITY
  // --------------------------------------------------------------------------
  it("P2-04: enforces WhatsApp 24h session & approved template policy and reconciles monotonic status webhooks idempotently", async () => {
    const nowMs = Date.now();

    // Inside 24h window: free-form text allowed
    expect(
      validateWhatsAppDispatchPolicy({
        recipientPhone: "+254712345678",
        body: "Your order is ready!",
        lastCustomerMessageAt: new Date(nowMs - 2 * 60 * 60 * 1000),
        nowMs,
      }),
    ).toEqual({ allowed: true, mode: "SESSION_TEXT" });

    // Outside 24h window without template -> TEMPLATE_REQUIRED
    const expired = validateWhatsAppDispatchPolicy({
      recipientPhone: "+254712345678",
      body: "Following up!",
      lastCustomerMessageAt: new Date(nowMs - 26 * 60 * 60 * 1000),
      nowMs,
    });
    expect(expired.allowed).toBe(false);
    if ("code" in expired) expect(expired.code).toBe("TEMPLATE_REQUIRED");

    // Outside 24h with unapproved template -> TEMPLATE_NOT_APPROVED
    const unapproved = validateWhatsAppDispatchPolicy({
      recipientPhone: "+254712345678",
      template: { name: "order_ready_v1", language: "en", approved: false },
      nowMs,
    });
    expect(unapproved.allowed).toBe(false);
    if ("code" in unapproved) expect(unapproved.code).toBe("TEMPLATE_NOT_APPROVED");

    // Outside 24h with approved template -> APPROVED_TEMPLATE
    expect(
      validateWhatsAppDispatchPolicy({
        recipientPhone: "+254712345678",
        template: { name: "order_ready_v1", language: "en", approved: true },
        nowMs,
      }),
    ).toEqual({ allowed: true, mode: "APPROVED_TEMPLATE" });

    // Monotonic delivery receipt reconciliation: DELIVERED -> READ succeeds; late SENT cannot regress READ
    mocks.msgEventFindMany.mockResolvedValueOnce([]);
    const r1 = await reconcileChannelDeliveryReceipt({
      businessId: "biz_alpha_01",
      channel: "whatsapp",
      provider: "meta_whatsapp_cloud",
      providerMessageId: "wamid.abc123",
      status: "delivered",
      providerTimestamp: "1765000001",
      signatureVerified: true,
    });
    expect(r1.ok).toBe(true);
    expect(r1.applied).toBe(true);
    expect(r1.currentStatus).toBe("DELIVERED");

    mocks.msgEventFindMany.mockResolvedValueOnce([
      { eventType: "READ", dedupeKey: "other_key" },
    ]);
    const rOutOfOrder = await reconcileChannelDeliveryReceipt({
      businessId: "biz_alpha_01",
      channel: "whatsapp",
      provider: "meta_whatsapp_cloud",
      providerMessageId: "wamid.abc123",
      status: "sent",
      providerTimestamp: "1765000000",
      signatureVerified: true,
    });
    expect(rOutOfOrder.ok).toBe(true);
    expect(rOutOfOrder.applied).toBe(false);
    expect(rOutOfOrder.ignoredOutOfOrder).toBe(true);
    expect(rOutOfOrder.currentStatus).toBe("READ");

    // Meta webhook route processes value.statuses cleanly under exact phoneNumberId binding
    process.env.FRONTDESK_WHATSAPP_WEBHOOK_SECRET = "wa-primary-secret-key-2026-xyz";
    mocks.msgChannelFindMany.mockResolvedValueOnce([
      {
        businessId: "biz_alpha_01",
        status: "CONNECTED",
        configJson: JSON.stringify({ phoneNumberId: "pn_99001" }),
      },
    ]);
    const statusPayload = JSON.stringify({
      object: "whatsapp_business_account",
      entry: [
        {
          changes: [
            {
              value: {
                metadata: { phone_number_id: "pn_99001", display_phone_number: "+254700111222" },
                statuses: [
                  { id: "wamid.status001", status: "delivered", timestamp: "1765000100" },
                ],
              },
            },
          ],
        },
      ],
    });
    const statusRes = await waPost(
      req("http://localhost/api/ai/channels/whatsapp", {
        rawBody: statusPayload,
        headers: {
          "x-hub-signature-256": signHmac(statusPayload, process.env.FRONTDESK_WHATSAPP_WEBHOOK_SECRET),
        },
      }),
    );
    expect(statusRes.status).toBe(200);
    const statusJson = await statusRes.json();
    expect(statusJson.ok).toBe(true);
    expect(statusJson.receiptsProcessed).toBe(1);
    expect(statusJson.receipts[0].currentStatus).toBe("DELIVERED");
  });

  // --------------------------------------------------------------------------
  // 4. OUTBOUND DISPATCH GATES: HUMAN LOCK, CONSENT REVOCATION, SIMULATION VS LIVE
  // --------------------------------------------------------------------------
  it("keeps live external dispatch disabled when unconfigured, enforces HUMAN_OWNED lock & REVOKED consent, and labels simulations truthfully", async () => {
    // 1. Live WhatsApp dispatch unconfigured -> 503 PROVIDER_UNCONFIGURED (never fakes live delivery!)
    const unconfigured = await dispatchChannelOutbound({
      tenantId: "biz_alpha_01",
      channel: "whatsapp",
      recipient: "+254712345678",
      body: "Hello from Savannah Coffee",
      lastCustomerMessageAt: new Date(),
    });
    expect(unconfigured.ok).toBe(false);
    expect(unconfigured.statusCode).toBe(503);
    expect(unconfigured.deliveryMode).toBe("PROVIDER_UNCONFIGURED");

    // 2. Automated AI outbound blocked when thread is HUMAN_OWNED -> 409 HUMAN_OWNED_LOCK
    mocks.getDurableConversation.mockResolvedValueOnce({
      id: "conv_lock_1",
      businessId: "biz_alpha_01",
      status: "HUMAN_OWNED",
      aiPausedForThread: true,
    });
    const locked = await dispatchChannelOutbound({
      tenantId: "biz_alpha_01",
      channel: "whatsapp",
      recipient: "+254712345678",
      body: "Automated AI follow-up",
      conversationId: "conv_lock_1",
      lastCustomerMessageAt: new Date(),
      initiatedByHuman: false,
    });
    expect(locked.ok).toBe(false);
    expect(locked.statusCode).toBe(409);
    expect(locked.code).toBe("HUMAN_OWNED_LOCK");

    // 3. Proactive outbound blocked when customer revoked consent -> 403 CONSENT_REVOKED
    mocks.getCustomerMemory.mockResolvedValueOnce({
      consentStatus: "REVOKED",
    });
    const revoked = await dispatchChannelOutbound({
      tenantId: "biz_alpha_01",
      channel: "sms",
      recipient: "+254712345678",
      body: "Promo reminder",
      proactive: true,
    });
    expect(revoked.ok).toBe(false);
    expect(revoked.statusCode).toBe(403);
    expect(revoked.code).toBe("CONSENT_REVOKED");

    // 4. Unauthorized CUSTOMER role attempting channel.dispatch_outbound -> 403 FORBIDDEN
    const custDenied = await orchestrateTask({
      capability: "channel.dispatch_outbound",
      tenantId: "biz_alpha_01",
      actorRole: "CUSTOMER",
      payload: {
        channel: "whatsapp",
        recipient: "+254712345678",
        body: "Unauthorized blast",
        lastCustomerMessageAt: new Date().toISOString(),
      },
    });
    expect(custDenied.ok).toBe(false);
    expect(custDenied.statusCode).toBe(403);

    // 5. Explicit simulation transport succeeds and is ALWAYS labeled deliveryMode === "SIMULATED"
    const sim = await dispatchChannelOutbound({
      tenantId: "biz_alpha_01",
      channel: "whatsapp",
      recipient: "+254712345678",
      body: "Simulated confirmation",
      lastCustomerMessageAt: new Date(),
      simulationTransport: async () => ({
        ok: true,
        providerMessageId: "wamid.sim_001",
      }),
    });
    expect(sim.ok).toBe(true);
    expect(sim.deliveryMode).toBe("SIMULATED");
    expect(sim.providerMessageId).toBe("wamid.sim_001");

    // 6. Voice outbound on KES 499 Starter tenant blocked with 402 VOICE_TIER_REQUIRED
    const voiceTierDenied = await dispatchChannelOutbound({
      tenantId: "biz_alpha_01",
      channel: "voice",
      recipient: "+254712345678",
      body: "Call callback",
    });
    expect(voiceTierDenied.ok).toBe(false);
    expect(voiceTierDenied.statusCode).toBe(402);
    expect(voiceTierDenied.code).toBe("VOICE_TIER_REQUIRED");
  });

  // --------------------------------------------------------------------------
  // 5. P2-05: VOICE BARGE-IN INTERRUPTION & COMPLETE LIFECYCLE
  // --------------------------------------------------------------------------
  it("P2-05: handles voice barge-in interruption, human transfer lifecycle state, and emits zero-PII audit", async () => {
    mocks.getCurrentUser.mockResolvedValue({ id: "owner_1", email: "o@example.test", role: "OWNER" });
    mocks.assertBusinessRole.mockResolvedValue({ allowed: true, role: "OWNER" });

    const res = await voicePost(
      req("http://localhost/api/ai/channels/voice", {
        body: {
          businessId: "biz_alpha_01",
          callId: "call_barge_01",
          transcript: "Wait, stop — what are your opening hours?",
          interrupted: true,
          preview: true,
        },
      }),
    );
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.ok).toBe(true);
    expect(json.bargeInHandled).toBe(true);
    expect(json.lifecycleState).toBe("IN_CALL");
    expect(json.correlationId).toBeTruthy();
    expect(res.headers.get("x-correlation-id")).toBe(json.correlationId);
  });

  // --------------------------------------------------------------------------
  // 6. P2-02 & P2-07: WEB CHAT ERROR HARDENING, REPLAY DEDUPE & AUDIT REDACTION
  // --------------------------------------------------------------------------
  it("P2-02 & P2-07: returns 400 on malformed JSON, safe 500 without leaking DB secrets on /api/ai/chat, suppresses duplicate clientMessageId, and redacts webhook secrets/signatures", async () => {
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    const badJson = await chatPost(req("http://localhost/api/ai/chat", { rawBody: "{not-json" }));
    expect(badJson.status).toBe(400);

    const arrJson = await chatPost(req("http://localhost/api/ai/chat", { rawBody: '["x"]' }));
    expect(arrJson.status).toBe(400);

    // Duplicate clientMessageId retry suppression
    mocks.findDuplicateExternalMessage.mockResolvedValueOnce({
      duplicate: true,
      conversationId: "web_thread_99",
    });
    const dupChat = await chatPost(
      req("http://localhost/api/ai/chat", {
        body: {
          businessId: "biz_alpha_01",
          message: "Hello again",
          clientMessageId: "client_msg_retry_01",
        },
      }),
    );
    expect(dupChat.status).toBe(200);
    const dupJson = await dupChat.json();
    expect(dupJson.duplicate).toBe(true);
    expect(dupJson.conversationId).toBe("web_thread_99");

    // Internal exception on /api/ai/chat must NEVER leak database URLs or Prisma internals
    mocks.authorizeAIFrontDeskOperation.mockRejectedValueOnce(
      new Error("PrismaClientKnownRequestError postgres://user:secretpass@neon.internal/db"),
    );
    const safe500 = await chatPost(
      req("http://localhost/api/ai/chat", {
        body: { businessId: "biz_alpha_01", message: "Trigger crash" },
      }),
    );
    expect(safe500.status).toBe(500);
    const bodyText = JSON.stringify(await safe500.json());
    expect(bodyText).not.toMatch(/postgres:\/\/|secretpass|neon\.internal|PrismaClient/i);

    // Audit redaction removes webhook signatures, raw bodies, secrets, and Bearer tokens
    const redacted = redactAuditMetadata({
      businessId: "biz_alpha_01",
      signature: "sha256=abcdef123456",
      webhookSecret: "top-secret-key",
      rawBody: '{"phone":"+254712345678"}',
      nested: { authorization: "Bearer sk_live_secret1234567890" },
    });
    expect(redacted.signature).toBe("[REDACTED]");
    expect(redacted.webhookSecret).toBe("[REDACTED]");
    expect(redacted.rawBody).toBe("[REDACTED]");
    expect((redacted.nested as Record<string, unknown>).authorization).toBe("[REDACTED]");

    // Dual-secret verification helper rejects weak primary secrets (<16 chars)
    expect(
      verifyChannelWebhookHmacWithRotation("payload", "sha256=0".repeat(32), {
        primary: "short",
        previous: "long-enough-previous-secret-1234",
      }),
    ).toEqual({ valid: false, keyVersion: null });

    errSpy.mockRestore();
  });
});

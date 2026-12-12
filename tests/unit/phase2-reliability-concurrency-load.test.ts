import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  authorizeAIFrontDeskOperation: vi.fn(),
  handleAIFrontDeskTurnWithGraph: vi.fn(),
  getDurableConversation: vi.fn(),
  getCustomerMemory: vi.fn(),
  findDuplicateExternalMessage: vi.fn(),
  persistFrontDeskTurn: vi.fn(),
}));

vi.mock("@/lib/ai-publication", () => ({
  authorizeAIFrontDeskOperation: mocks.authorizeAIFrontDeskOperation,
  getAIFrontDeskPublication: vi.fn().mockResolvedValue({
    entitled: true,
    publiclyOperational: true,
    state: "LIVE",
    reason: "Live",
  }),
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

vi.mock("@/lib/audit", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/audit")>();
  return {
    ...actual,
    writeAuditEvent: vi.fn().mockResolvedValue(true),
  };
});

vi.mock("@/lib/db", () => ({
  default: {
    integrationEventRecord: {
      create: vi.fn().mockResolvedValue({ id: "ev_retry_1" }),
      findMany: vi.fn().mockResolvedValue([]),
      findFirst: vi.fn().mockResolvedValue(null),
      updateMany: vi.fn().mockResolvedValue({ count: 0 }),
      update: vi.fn().mockResolvedValue({}),
      count: vi.fn().mockResolvedValue(0),
    },
    msgMessageEvent: {
      findMany: vi.fn().mockResolvedValue([]),
      create: vi.fn().mockResolvedValue({ id: "me_1" }),
    },
    auditEvent: {
      create: vi.fn().mockResolvedValue({ id: "aud_1" }),
      findMany: vi.fn().mockResolvedValue([]),
    },
  },
}));

import {
  CircuitOpenError,
  ProviderCircuitBreakerRegistry,
  ProviderTimeoutError,
  TenantChannelQuotaController,
  channelCircuitBreakers,
  classifyExecutionError,
  computeRetryBackoffMs,
  tenantChannelQuotas,
} from "@/lib/orchestration/reliability";
import { buildChannelInboundEnvelope } from "@/lib/orchestration/channelEnvelope";
import { dispatchChannelOutbound } from "@/lib/orchestration/outboundDispatch";
import {
  orchestrateTask,
  resetOrchestrationLedgerForTests,
} from "@/lib/orchestration/masterOrchestrator";

describe("Phase 2 Reliability, Circuit Breakers, Per-Tenant Fairness & Concurrency Load", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetOrchestrationLedgerForTests();
    tenantChannelQuotas.reset();
    channelCircuitBreakers.reset();

    mocks.authorizeAIFrontDeskOperation.mockResolvedValue({ allowed: true, code: "OK" });
    mocks.getDurableConversation.mockResolvedValue(null);
    mocks.getCustomerMemory.mockResolvedValue(null);
    mocks.findDuplicateExternalMessage.mockResolvedValue({ duplicate: false });
    mocks.handleAIFrontDeskTurnWithGraph.mockImplementation(async (params: { businessId: string; conversationId?: string }) => ({
      reply: `Grounded reply for ${params.businessId}`,
      responseType: "FACTUAL_ANSWER",
      source: "business_brain",
      confidence: "high",
      escalatedToHuman: false,
      conversationId: params.conversationId || `conv_${params.businessId}`,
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
        correlationId: "ai_load",
      },
    }));
  });

  it("computes bounded exponential backoff with deterministic jitter and classifies transient vs permanent errors", () => {
    const d1 = computeRetryBackoffMs(1, { baseMs: 1_000, maxMs: 30_000, jitterRatio: 0.2, seed: "evt_1" });
    const d2 = computeRetryBackoffMs(2, { baseMs: 1_000, maxMs: 30_000, jitterRatio: 0.2, seed: "evt_1" });
    const d3 = computeRetryBackoffMs(3, { baseMs: 1_000, maxMs: 30_000, jitterRatio: 0.2, seed: "evt_1" });
    const d10 = computeRetryBackoffMs(10, { baseMs: 1_000, maxMs: 30_000, jitterRatio: 0.2, seed: "evt_1" });

    expect(d1).toBeGreaterThanOrEqual(800);
    expect(d1).toBeLessThanOrEqual(1_200);
    expect(d2).toBeGreaterThan(d1);
    expect(d3).toBeGreaterThan(d2);
    expect(d10).toBeLessThanOrEqual(30_000);
    // Reproducible with same seed
    expect(
      computeRetryBackoffMs(2, { baseMs: 1_000, maxMs: 30_000, jitterRatio: 0.2, seed: "evt_1" }),
    ).toBe(d2);

    // Retryability matrix
    expect(classifyExecutionError({ statusCode: 503 }).retryable).toBe(true);
    expect(classifyExecutionError({ statusCode: 429 }).retryable).toBe(true);
    expect(classifyExecutionError({ code: "PROVIDER_TIMEOUT" }).retryable).toBe(true);
    expect(classifyExecutionError({ code: "CIRCUIT_OPEN" }).retryable).toBe(true);
    expect(classifyExecutionError({ statusCode: 401 }).retryable).toBe(false);
    expect(classifyExecutionError({ statusCode: 403 }).retryable).toBe(false);
    expect(classifyExecutionError({ code: "CROSS_TENANT_FORBIDDEN" }).retryable).toBe(false);
    expect(classifyExecutionError({ code: "CONSENT_REVOKED" }).retryable).toBe(false);
    expect(classifyExecutionError({ code: "PROVIDER_UNCONFIGURED" }).retryable).toBe(false);
  });

  it("opens circuit breaker on repeated provider outages, enforces timeouts, degrades to retry queue, and recovers via HALF_OPEN -> CLOSED", async () => {
    let clock = 1_000_000;
    const cb = new ProviderCircuitBreakerRegistry({
      failureThreshold: 2,
      cooldownMs: 5_000,
      defaultTimeoutMs: 120,
      now: () => clock,
    });

    // Timeout trips failure #1
    await expect(
      cb.execute("meta:whatsapp", () => new Promise((resolve) => setTimeout(resolve, 400)), { timeoutMs: 50 }),
    ).rejects.toBeInstanceOf(ProviderTimeoutError);
    expect(cb.getSnapshot()[0].state).toBe("CLOSED");
    expect(cb.getSnapshot()[0].consecutiveFailures).toBe(1);

    // 503 trips failure #2 -> OPEN
    await expect(
      cb.execute("meta:whatsapp", async () => {
        const err = new Error("Upstream 503") as Error & { code?: string };
        err.code = "PROVIDER_UNAVAILABLE";
        throw err;
      }),
    ).rejects.toThrow(/Upstream 503/);
    expect(cb.getSnapshot()[0].state).toBe("OPEN");

    // While OPEN, provider fn is NOT invoked — immediate CircuitOpenError fail-fast
    const spy = vi.fn();
    await expect(cb.execute("meta:whatsapp", spy)).rejects.toBeInstanceOf(CircuitOpenError);
    expect(spy).not.toHaveBeenCalled();

    // Advance past cooldown -> HALF_OPEN probe succeeds -> CLOSED
    clock += 6_000;
    const recovered = await cb.execute("meta:whatsapp", async () => "ok");
    expect(recovered).toBe("ok");
    expect(cb.getSnapshot()[0].state).toBe("CLOSED");

    // Graceful degradation on outbound dispatch: simulated 503 outage enqueues retryable work item
    const degraded = await dispatchChannelOutbound({
      tenantId: "biz_outage_01",
      channel: "whatsapp",
      recipient: "+254712345678",
      body: "Order update",
      lastCustomerMessageAt: new Date(),
      enqueueOnRetryableFailure: true,
      simulationTransport: async () => ({
        ok: false,
        statusCode: 503,
        code: "PROVIDER_UNAVAILABLE",
        message: "Simulated Meta outage",
      }),
    });
    expect(degraded.ok).toBe(false);
    expect(degraded.statusCode).toBe(503);
    expect(degraded.deliveryMode).toBe("QUEUED_FOR_RETRY");
    expect(degraded.queuedEventId).toBeTruthy();
  });

  it("isolates per-tenant rate and concurrency quotas so noisy Tenant A never starves Tenant B", () => {
    const qc = new TenantChannelQuotaController();
    qc.setPolicyOverride("whatsapp", {
      tenantRpmLimit: 3,
      tenantConcurrencyLimit: 2,
      providerRpmLimit: 100,
      windowMs: 60_000,
    });

    // Tenant A takes 2 concurrent slots -> 3rd concurrent attempt hits TENANT_CONCURRENCY_LIMITED
    const a1 = qc.acquire("biz_noisy_a", "whatsapp", "meta");
    const a2 = qc.acquire("biz_noisy_a", "whatsapp", "meta");
    expect(a1.allowed).toBe(true);
    expect(a2.allowed).toBe(true);

    const a3Conc = qc.acquire("biz_noisy_a", "whatsapp", "meta");
    expect(a3Conc.allowed).toBe(false);
    if ("code" in a3Conc) expect(a3Conc.code).toBe("TENANT_CONCURRENCY_LIMITED");

    // Simultaneously, Tenant B executes with ZERO starvation!
    const b1 = qc.acquire("biz_clean_b", "whatsapp", "meta");
    expect(b1.allowed).toBe(true);
    if ("release" in b1) b1.release();

    // Release Tenant A slots, use 3rd RPM slot, then 4th hits TENANT_RATE_LIMITED
    if ("release" in a1) a1.release();
    if ("release" in a2) a2.release();
    const a3 = qc.acquire("biz_noisy_a", "whatsapp", "meta");
    expect(a3.allowed).toBe(true);
    if ("release" in a3) a3.release();

    const a4Rate = qc.acquire("biz_noisy_a", "whatsapp", "meta");
    expect(a4Rate.allowed).toBe(false);
    if ("code" in a4Rate) {
      expect(a4Rate.code).toBe("TENANT_RATE_LIMITED");
      expect(a4Rate.retryAfterMs).toBeGreaterThan(0);
    }

    // Tenant B still unaffected by Tenant A's rate limit
    const b2 = qc.acquire("biz_clean_b", "whatsapp", "meta");
    expect(b2.allowed).toBe(true);
    if ("release" in b2) b2.release();
  });

  it("handles multi-tenant concurrent burst (10 tenants x 20 unique + 50 duplicate replays) with zero cross-tenant leakage and exact duplicate suppression", async () => {
    tenantChannelQuotas.setPolicyOverride("whatsapp", {
      tenantRpmLimit: 200,
      tenantConcurrencyLimit: 50,
      providerRpmLimit: 5_000,
      windowMs: 60_000,
    });

    const tenantCount = 10;
    const perTenantUnique = 20;
    const startedAt = performance.now();

    const uniqueTasks: Array<Promise<{ tenantId: string; res: Awaited<ReturnType<typeof orchestrateTask>> }>> = [];
    const replaySpecs: Array<{ tenantId: string; eventId: string; phone: string }> = [];

    for (let t = 0; t < tenantCount; t += 1) {
      const tenantId = `biz_load_${String(t).padStart(2, "0")}`;
      for (let m = 0; m < perTenantUnique; m += 1) {
        const eventId = `wamid.load_${t}_${m}`;
        const phone = `+2547120${String(t).padStart(2, "0")}${String(m).padStart(3, "0")}`;
        if (m < 5) replaySpecs.push({ tenantId, eventId, phone });
        const envelope = buildChannelInboundEnvelope({
          eventId,
          tenantId,
          channel: "whatsapp",
          provider: "meta_whatsapp_cloud",
          eventType: "inbound_message",
          authenticatedSource: {
            method: "hmac_sha256",
            verified: true,
            actorRole: "CUSTOMER",
            actorId: null,
          },
          sender: { phone },
          payload: { text: `Price check ${m}` },
        });
        uniqueTasks.push(
          orchestrateTask({
            capability: "channel.ingest_inbound",
            tenantId,
            actorRole: "CUSTOMER",
            idempotencyKey: envelope.idempotencyKey,
            payload: { envelope },
          }).then((res) => ({ tenantId, res })),
        );
      }
    }

    const uniqueOutcomes = await Promise.all(uniqueTasks);
    const uniqueMs = performance.now() - startedAt;

    // Every single unique event succeeds with strict tenant isolation (reply matches exact tenantId)
    for (const item of uniqueOutcomes) {
      expect(item.res.ok).toBe(true);
      expect(item.res.duplicate).toBe(false);
      expect(String((item.res.data as Record<string, unknown>)?.reply || "")).toContain(item.tenantId);
    }

    // Fire 50 duplicate replays concurrently — EVERY ONE must be suppressed cleanly!
    const replayOutcomes = await Promise.all(
      replaySpecs.map(({ tenantId, eventId, phone }) => {
        const envelope = buildChannelInboundEnvelope({
          eventId,
          tenantId,
          channel: "whatsapp",
          provider: "meta_whatsapp_cloud",
          eventType: "inbound_message",
          authenticatedSource: {
            method: "hmac_sha256",
            verified: true,
            actorRole: "CUSTOMER",
            actorId: null,
          },
          sender: { phone },
          payload: { text: "Duplicate replay" },
        });
        return orchestrateTask({
          capability: "channel.ingest_inbound",
          tenantId,
          actorRole: "CUSTOMER",
          idempotencyKey: envelope.idempotencyKey,
          payload: { envelope },
        });
      }),
    );

    expect(replayOutcomes).toHaveLength(50);
    for (const r of replayOutcomes) {
      expect(r.ok).toBe(true);
      expect(r.duplicate).toBe(true);
      expect(r.outcome).toBe("DUPLICATE_SUPPRESSED");
    }

    // Graph engine called EXACTLY 200 times (never 250!)
    expect(mocks.handleAIFrontDeskTurnWithGraph).toHaveBeenCalledTimes(tenantCount * perTenantUnique);
    expect(uniqueMs).toBeLessThan(15_000);
    console.info(
      "[PHASE2_ORCHESTRATION_BURST]",
      JSON.stringify({
        tenants: tenantCount,
        uniqueEvents: uniqueOutcomes.length,
        duplicateReplaysSuppressed: replayOutcomes.length,
        totalProcessed: uniqueOutcomes.length + replayOutcomes.length,
        uniqueElapsedMs: Number(uniqueMs.toFixed(2)),
        uniqueOpsPerSec: Number(((uniqueOutcomes.length / uniqueMs) * 1000).toFixed(1)),
      }),
    );
  });
});

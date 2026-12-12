import { afterAll, describe, expect, it } from "vitest";
import prisma from "@/lib/db";
import {
  AI_FRONT_DESK_PLAN_KEY,
  AI_FRONT_DESK_PRICE_KES,
  syncAIPackageEntitlement,
} from "@/lib/ai-entitlement";
import { publishAIConfigSnapshot, saveExtendedAIConfig } from "@/lib/ai-config";
import {
  resolveSmsTenantBinding,
  resolveWhatsAppTenantBinding,
} from "@/lib/frontdesk-channels/adapters";
import {
  applyHumanHandoffAction,
  getDurableConversation,
  persistFrontDeskTurn,
} from "@/lib/frontdesk-memory/store";
import { buildChannelInboundEnvelope } from "@/lib/orchestration/channelEnvelope";
import {
  drainChannelWorkQueue,
  enqueueChannelWorkItem,
  getChannelQueueStats,
  requeueDeadLetterItem,
  tenantChannelQuotas,
} from "@/lib/orchestration/reliability";
import {
  reconcileChannelDeliveryReceipt,
} from "@/lib/orchestration/outboundDispatch";
import {
  getSharedOrchestrationContext,
  orchestrateTask,
  resetOrchestrationLedgerForTests,
} from "@/lib/orchestration/masterOrchestrator";

/**
 * Phase 2 Multi-Channel Execution — REAL PostgreSQL End-to-End Qualification Suite.
 *
 * Verifies against real PostgreSQL (PG16 / PG18):
 *  1. Strict per-tenant SMS & WhatsApp binding via MsgChannelConnection and MsgSenderId
 *  2. Concurrent first-turn & duplicate externalMessageId race protection (P2-10)
 *  3. Human handoff takeover -> AI auto-reply suppression lock -> return_to_ai recovery
 *  4. Horizontal worker contention safety on durable IntegrationEventRecord queue
 *     (3 concurrent workers, stale-lease reclaim, exponential retry, DEAD DLQ, tenant-scoped requeue)
 *  5. Monotonic idempotent delivery receipt reconciliation in MsgMessageEvent
 *  6. Unified Master Orchestration observability & tenant-isolated metrics
 */

const enabled = Boolean(process.env.DATABASE_URL && process.env.DATABASE_URL.length > 0);
const stamp = `p2_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;

const cleanup = {
  userIds: [] as string[],
  businessIds: [] as string[],
  paymentIds: [] as string[],
};

async function seedTenant(label: string, phoneSuffix: string) {
  const user = await prisma.user.create({
    data: {
      email: `p2-mc-${label}-${stamp}@example.test`,
      name: `Phase2 Owner ${label}`,
      passwordHash: "test-hash-not-used",
    },
  });
  cleanup.userIds.push(user.id);

  const biz = await prisma.business.create({
    data: {
      ownerId: user.id,
      name: `Phase2 Roasters ${label} ${stamp}`,
      slug: `p2-roasters-${label}-${stamp}`.toLowerCase(),
      category: "COFFEE_SHOP",
      phone: `+25471${phoneSuffix}`,
      whatsapp: `+25471${phoneSuffix}`,
      location: "Kilimani, Nairobi",
      isPublished: true,
      status: "ACTIVE",
    },
  });
  cleanup.businessIds.push(biz.id);

  const plan = await prisma.planConfig.upsert({
    where: { key: AI_FRONT_DESK_PLAN_KEY },
    update: {},
    create: {
      key: AI_FRONT_DESK_PLAN_KEY,
      name: "AI Business Front Desk",
      priceKES: AI_FRONT_DESK_PRICE_KES,
      durationDays: 30,
    },
  });

  await prisma.product.create({
    data: {
      businessId: biz.id,
      name: `Signature Arabica ${label}`,
      basePriceKES: 950,
      quantity: 15,
      stockStatus: "IN_STOCK",
      isActive: true,
    },
  });

  const payment = await prisma.payment.create({
    data: {
      reference: `P2_${label}_${stamp}`,
      businessId: biz.id,
      userId: user.id,
      planId: plan.id,
      amount: AI_FRONT_DESK_PRICE_KES * 100,
      currency: "KES",
      status: "PAID",
      purpose: "SUBSCRIPTION",
    },
  });
  cleanup.paymentIds.push(payment.id);

  await prisma.subscription.create({
    data: {
      businessId: biz.id,
      userId: user.id,
      planId: plan.id,
      status: "ACTIVE",
      startAt: new Date(),
      expiresAt: new Date(Date.now() + 30 * 86_400_000),
    },
  });

  await syncAIPackageEntitlement(biz.id);

  await saveExtendedAIConfig(biz.id, {
    orderingAllowed: true,
    bookingsAllowed: true,
    preordersAllowed: true,
    operationalStatus: "LIVE",
  });
  await publishAIConfigSnapshot(biz.id, user.id);

  return { user, biz };
}

describe.skipIf(!enabled)("Phase 2 Multi-Channel Execution — Real PostgreSQL Integration", () => {
  afterAll(async () => {
    if (cleanup.businessIds.length > 0) {
      await prisma.msgMessageEvent.deleteMany({ where: { businessId: { in: cleanup.businessIds } } }).catch(() => {});
      await prisma.integrationEventRecord.deleteMany({ where: { businessId: { in: cleanup.businessIds } } }).catch(() => {});
      await prisma.frontDeskMessage.deleteMany({ where: { businessId: { in: cleanup.businessIds } } }).catch(() => {});
      await prisma.frontDeskConversation.deleteMany({ where: { businessId: { in: cleanup.businessIds } } }).catch(() => {});
      await prisma.frontDeskCustomerMemory.deleteMany({ where: { businessId: { in: cleanup.businessIds } } }).catch(() => {});
      await prisma.msgSenderId.deleteMany({ where: { businessId: { in: cleanup.businessIds } } }).catch(() => {});
      await prisma.msgChannelConnection.deleteMany({ where: { businessId: { in: cleanup.businessIds } } }).catch(() => {});
      await prisma.aIPackageEntitlement.deleteMany({ where: { businessId: { in: cleanup.businessIds } } }).catch(() => {});
      await prisma.subscription.deleteMany({ where: { businessId: { in: cleanup.businessIds } } }).catch(() => {});
      await prisma.payment.deleteMany({ where: { id: { in: cleanup.paymentIds } } }).catch(() => {});
      await prisma.business.deleteMany({ where: { id: { in: cleanup.businessIds } } }).catch(() => {});
    }
    if (cleanup.userIds.length > 0) {
      await prisma.user.deleteMany({ where: { id: { in: cleanup.userIds } } }).catch(() => {});
    }
  });

  it("enforces strict per-tenant SMS & WhatsApp channel bindings, concurrent duplicate suppression, human-takeover lock, durable worker contention, DLQ requeue, and monotonic receipts on real PostgreSQL", async () => {
    resetOrchestrationLedgerForTests();
    tenantChannelQuotas.reset();

    const suffixA = String(Math.floor(1000000 + Math.random() * 4000000));
    const suffixB = String(Math.floor(5000000 + Math.random() * 4000000));
    const { user: ownerA, biz: bizA } = await seedTenant("A", suffixA);
    const { user: ownerB, biz: bizB } = await seedTenant("B", suffixB);

    const shortCodeA = String(20000 + Math.floor(Math.random() * 39999));
    const shortCodeB = String(60000 + Math.floor(Math.random() * 39999));
    const waPhoneIdA = `991${suffixA}`;
    const waPhoneIdB = `992${suffixB}`;
    const senderAlpha = `P2A${stamp.slice(-5).toUpperCase()}`;

    // 1. Seed real MsgChannelConnection (SMS + WHATSAPP) and MsgSenderId bindings for Tenants A and B
    await prisma.msgChannelConnection.createMany({
      data: [
        {
          businessId: bizA.id,
          channel: "SMS",
          provider: "sms_gateway",
          status: "CONNECTED",
          configJson: JSON.stringify({ shortCode: shortCodeA, inboundNumber: `+25472${suffixA}` }),
        },
        {
          businessId: bizB.id,
          channel: "SMS",
          provider: "sms_gateway",
          status: "CONNECTED",
          configJson: JSON.stringify({ shortCode: shortCodeB, inboundNumber: `+25472${suffixB}` }),
        },
        {
          businessId: bizA.id,
          channel: "WHATSAPP",
          provider: "meta_whatsapp_cloud",
          status: "CONNECTED",
          configJson: JSON.stringify({ phoneNumberId: waPhoneIdA }),
        },
        {
          businessId: bizB.id,
          channel: "WHATSAPP",
          provider: "meta_whatsapp_cloud",
          status: "CONNECTED",
          configJson: JSON.stringify({ phoneNumberId: waPhoneIdB }),
        },
      ],
    });
    await prisma.msgSenderId.create({
      data: {
        businessId: bizA.id,
        channel: "SMS",
        requestedId: senderAlpha,
        status: "ACTIVE",
        provider: "sms_gateway",
      },
    });

    // Verify real DB binding resolution + cross-tenant mismatch rejection
    expect(await resolveSmsTenantBinding({ shortCode: shortCodeA })).toMatchObject({
      ok: true,
      businessId: bizA.id,
      resolvedVia: "msg_channel_connection",
    });
    expect(await resolveSmsTenantBinding({ senderId: senderAlpha })).toMatchObject({
      ok: true,
      businessId: bizA.id,
      resolvedVia: "msg_sender_id",
    });
    const smsCross = await resolveSmsTenantBinding({
      explicitBusinessId: bizB.id,
      shortCode: shortCodeA,
    });
    expect(smsCross.ok).toBe(false);
    if ("statusCode" in smsCross) expect(smsCross.statusCode).toBe(403);

    expect(await resolveWhatsAppTenantBinding({ phoneNumberId: waPhoneIdB })).toMatchObject({
      ok: true,
      businessId: bizB.id,
      resolvedVia: "phone_number_id",
    });

    // 2. P2-10: Concurrent first-turn & duplicate externalMessageId race -> EXACTLY 1 conv, 1 customer msg, 1 assistant msg
    const raceThreadId = `wa_race_${stamp}`;
    const raceExtId = `wamid.race_${stamp}`;
    await Promise.all(
      Array.from({ length: 5 }, () =>
        persistFrontDeskTurn({
          businessId: bizA.id,
          externalThreadId: raceThreadId,
          channel: "whatsapp",
          customerMessage: "How much is Signature Arabica?",
          assistantReply: "Signature Arabica is KES 950.",
          responseType: "FACTUAL_ANSWER",
          sourceUsed: "business_brain",
          confidence: "high",
          toolsInvoked: ["get_product"],
          escalatedToHuman: false,
          conversationStatus: "ACTIVE",
          customerPhone: "+254799111222",
          externalMessageId: raceExtId,
        }),
      ),
    );
    const raceConv = await getDurableConversation(bizA.id, raceThreadId);
    expect(raceConv).not.toBeNull();
    expect(raceConv!.messages?.filter((m) => m.role === "customer")).toHaveLength(1);
    expect(raceConv!.messages?.filter((m) => m.role === "assistant")).toHaveLength(1);

    // 3. Human handoff takeover -> AI suppressed on inbound WhatsApp -> return_to_ai recovery
    const customerPhone = `+254798${suffixA.slice(0, 6)}`;
    const firstEnv = buildChannelInboundEnvelope({
      eventId: `wamid.handoff_1_${stamp}`,
      tenantId: bizA.id,
      channel: "whatsapp",
      provider: "meta_whatsapp_cloud",
      eventType: "inbound_message",
      authenticatedSource: {
        method: "hmac_sha256",
        verified: true,
        actorRole: "CUSTOMER",
        actorId: null,
      },
      sender: { phone: customerPhone, displayName: "Amina" },
      payload: { text: "Hi, what is the price of Signature Arabica?" },
    });
    const turn1 = await orchestrateTask({
      capability: "channel.ingest_inbound",
      tenantId: bizA.id,
      actorRole: "CUSTOMER",
      idempotencyKey: firstEnv.idempotencyKey,
      payload: { envelope: firstEnv },
    });
    expect(turn1.ok).toBe(true);
    const threadId = String((turn1.data as Record<string, unknown>)?.conversationId || "");
    expect(threadId).toBeTruthy();

    // Human takes over thread
    const takeover = await applyHumanHandoffAction({
      businessId: bizA.id,
      conversationId: threadId,
      actorId: ownerA.id,
      actorRole: "OWNER",
      action: "takeover",
      note: "VIP customer escalation",
    });
    expect(takeover.ok).toBe(true);
    expect(takeover.conversation?.aiPausedForThread).toBe(true);

    // Next inbound WhatsApp turn MUST route straight to HUMAN_OPERATOR with AI suppressed
    const lockedEnv = buildChannelInboundEnvelope({
      eventId: `wamid.handoff_2_${stamp}`,
      tenantId: bizA.id,
      channel: "whatsapp",
      provider: "meta_whatsapp_cloud",
      eventType: "inbound_message",
      authenticatedSource: {
        method: "hmac_sha256",
        verified: true,
        actorRole: "CUSTOMER",
        actorId: null,
      },
      sender: { phone: customerPhone, displayName: "Amina" },
      payload: { text: "Are you there?" },
    });
    const turn2 = await orchestrateTask({
      capability: "channel.ingest_inbound",
      tenantId: bizA.id,
      actorRole: "CUSTOMER",
      idempotencyKey: lockedEnv.idempotencyKey,
      payload: { envelope: lockedEnv },
    });
    expect(turn2.ok).toBe(true);
    expect(turn2.outcome).toBe("ESCALATED_TO_HUMAN");
    expect((turn2.data as Record<string, unknown>)?.routedTo).toBe("HUMAN_OPERATOR");
    expect((turn2.data as Record<string, unknown>)?.aiSuppressed).toBe(true);

    // Return to AI restores automated serving cleanly
    const resumed = await applyHumanHandoffAction({
      businessId: bizA.id,
      conversationId: threadId,
      actorId: ownerA.id,
      actorRole: "OWNER",
      action: "return_to_ai",
    });
    expect(resumed.ok).toBe(true);
    expect(resumed.conversation?.aiPausedForThread).toBe(false);

    // 4. Durable Queue horizontal worker contention (10 tasks + duplicate + 3 concurrent workers)
    const qIds: string[] = [];
    for (let i = 0; i < 10; i += 1) {
      const evId = `q_${stamp}_${i}`;
      qIds.push(evId);
      const enq = await enqueueChannelWorkItem({
        tenantId: bizA.id,
        eventId: evId,
        direction: "OUTBOUND",
        kind: "outbound_dispatch",
        channel: "whatsapp",
        provider: "meta_whatsapp_cloud",
        data: { seq: i },
      });
      expect(enq.ok).toBe(true);
      if (enq.ok) expect(enq.duplicate).toBe(false);
    }
    // Duplicate enqueue absorbed by @@unique([eventId, direction])
    const dupEnq = await enqueueChannelWorkItem({
      tenantId: bizA.id,
      eventId: qIds[0],
      direction: "OUTBOUND",
      kind: "outbound_dispatch",
      channel: "whatsapp",
      provider: "meta_whatsapp_cloud",
      data: { seq: 0 },
    });
    expect(dupEnq.ok).toBe(true);
    if (dupEnq.ok) expect(dupEnq.duplicate).toBe(true);

    const executedEventIds: string[] = [];
    const workerReports = await Promise.all([
      drainChannelWorkQueue({
        businessId: bizA.id,
        workerId: "w1",
        limit: 10,
        executor: async (item) => {
          executedEventIds.push(item.eventId);
          return { ok: true };
        },
      }),
      drainChannelWorkQueue({
        businessId: bizA.id,
        workerId: "w2",
        limit: 10,
        executor: async (item) => {
          executedEventIds.push(item.eventId);
          return { ok: true };
        },
      }),
      drainChannelWorkQueue({
        businessId: bizA.id,
        workerId: "w3",
        limit: 10,
        executor: async (item) => {
          executedEventIds.push(item.eventId);
          return { ok: true };
        },
      }),
    ]);

    const totalDelivered = workerReports.reduce((acc, r) => acc + r.delivered, 0);
    expect(totalDelivered).toBe(10);
    // Exact-once execution guarantee across 3 racing workers
    expect(executedEventIds).toHaveLength(10);
    expect(new Set(executedEventIds).size).toBe(10);

    // 5. Stale-lease crash recovery + bounded retry -> DEAD dead-letter -> cross-tenant refusal -> owner requeue
    const dlqEventId = `dlq_${stamp}`;
    await enqueueChannelWorkItem({
      tenantId: bizA.id,
      eventId: dlqEventId,
      direction: "OUTBOUND",
      kind: "outbound_dispatch",
      channel: "sms",
      provider: "sms_gateway",
      maxAttempts: 2,
      data: { test: "retry_dlq" },
    });
    // Simulate a crashed worker leaving an expired PROCESSING lease
    await prisma.integrationEventRecord.updateMany({
      where: { businessId: bizA.id, eventId: dlqEventId },
      data: {
        status: "PROCESSING",
        leaseOwner: "dead_worker_99",
        leaseExpiresAt: new Date(Date.now() - 60_000),
      },
    });

    // Attempt 1: reclaims stale lease, fails retryably -> FAILED with future availableAt
    const d1 = await drainChannelWorkQueue({
      businessId: bizA.id,
      workerId: "recovery_w1",
      baseBackoffMs: 500,
      executor: async () => ({
        ok: false,
        code: "PROVIDER_UNAVAILABLE",
        message: "Transient 503",
        retryable: true,
        statusCode: 503,
      }),
    });
    expect(d1.reclaimedStaleLeases).toBe(1);
    expect(d1.retried).toBe(1);

    // Advance now past backoff -> Attempt 2 exhausts maxAttempts (2) -> DEAD
    const d2 = await drainChannelWorkQueue({
      businessId: bizA.id,
      workerId: "recovery_w2",
      now: new Date(Date.now() + 60_000),
      executor: async () => ({
        ok: false,
        code: "PROVIDER_UNAVAILABLE",
        message: "Still 503",
        retryable: true,
        statusCode: 503,
      }),
    });
    expect(d2.deadLettered).toBe(1);

    // Cross-tenant operator (Tenant B) CANNOT requeue Tenant A's DEAD item -> 404
    const crossRequeue = await requeueDeadLetterItem({
      businessId: bizB.id,
      eventId: dlqEventId,
      actorId: ownerB.id,
      actorRole: "OWNER",
    });
    expect(crossRequeue.ok).toBe(false);
    expect(crossRequeue.statusCode).toBe(404);

    // Tenant A owner requeues DEAD -> PENDING, then worker succeeds cleanly!
    const okRequeue = await requeueDeadLetterItem({
      businessId: bizA.id,
      eventId: dlqEventId,
      actorId: ownerA.id,
      actorRole: "OWNER",
    });
    expect(okRequeue.ok).toBe(true);

    const d3 = await drainChannelWorkQueue({
      businessId: bizA.id,
      workerId: "recovery_w3",
      executor: async () => ({ ok: true }),
    });
    expect(d3.delivered).toBe(1);

    // 6. Monotonic delivery receipts in real MsgMessageEvent
    const msgId = `wamid.pg_rcpt_${stamp}`;
    const rcpt1 = await reconcileChannelDeliveryReceipt({
      businessId: bizA.id,
      channel: "whatsapp",
      provider: "meta_whatsapp_cloud",
      providerMessageId: msgId,
      status: "sent",
      providerTimestamp: "1765001000",
      signatureVerified: true,
    });
    expect(rcpt1.applied).toBe(true);
    expect(rcpt1.currentStatus).toBe("SENT");

    const rcpt2 = await reconcileChannelDeliveryReceipt({
      businessId: bizA.id,
      channel: "whatsapp",
      provider: "meta_whatsapp_cloud",
      providerMessageId: msgId,
      status: "read",
      providerTimestamp: "1765001020",
      signatureVerified: true,
    });
    expect(rcpt2.applied).toBe(true);
    expect(rcpt2.currentStatus).toBe("READ");

    // Duplicate READ -> duplicate: true
    const rcptDup = await reconcileChannelDeliveryReceipt({
      businessId: bizA.id,
      channel: "whatsapp",
      provider: "meta_whatsapp_cloud",
      providerMessageId: msgId,
      status: "read",
      providerTimestamp: "1765001020",
      signatureVerified: true,
    });
    expect(rcptDup.duplicate).toBe(true);

    // Out-of-order late DELIVERED after READ -> ignoredOutOfOrder: true (no regression!)
    const rcptLate = await reconcileChannelDeliveryReceipt({
      businessId: bizA.id,
      channel: "whatsapp",
      provider: "meta_whatsapp_cloud",
      providerMessageId: msgId,
      status: "delivered",
      providerTimestamp: "1765001010",
      signatureVerified: true,
    });
    expect(rcptLate.ignoredOutOfOrder).toBe(true);
    expect(rcptLate.currentStatus).toBe("READ");

    // 7. Master Orchestration observability reflects live tenant-scoped stats
    const stats = await getChannelQueueStats(bizA.id);
    expect(stats.delivered).toBeGreaterThanOrEqual(11);
    expect(stats.dead).toBe(0);

    const ctx = await getSharedOrchestrationContext(bizA.id);
    expect(ctx.channelContracts.length).toBe(5);
    expect(ctx.reliability.queue.delivered).toBeGreaterThanOrEqual(11);
    expect(ctx.reliability.receipts.total).toBeGreaterThanOrEqual(2);
    expect(ctx.capabilities.some((c) => c.name === "channel.ingest_inbound")).toBe(true);
    expect(ctx.capabilities.some((c) => c.name === "channel.dispatch_outbound")).toBe(true);
    expect(ctx.capabilities.some((c) => c.name === "channel.voice_lifecycle")).toBe(true);
  }, 45_000);

  it("measures real PostgreSQL multi-tenant durable queue throughput, 4-worker lease contention, and 10-way duplicate collision storm", async () => {
    const pct = (vals: number[], p: number) => {
      if (vals.length === 0) return 0;
      const sorted = [...vals].sort((a, b) => a - b);
      return Number(sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))].toFixed(2));
    };

    const tenants = await Promise.all([
      seedTenant("BM1", String(Math.floor(2100000 + Math.random() * 900000))),
      seedTenant("BM2", String(Math.floor(3100000 + Math.random() * 900000))),
      seedTenant("BM3", String(Math.floor(4100000 + Math.random() * 900000))),
    ]);
    const bizIds = tenants.map((t) => t.biz.id);
    const channels = ["whatsapp", "sms", "web_chat", "voice"] as const;

    // 1. Enqueue 60 durable work items across 3 tenants concurrently
    const enqLatencies: number[] = [];
    const tEnq0 = performance.now();
    const enqResults = await Promise.all(
      Array.from({ length: 60 }, (_, i) => (async () => {
        const s = performance.now();
        const r = await enqueueChannelWorkItem({
          tenantId: bizIds[i % bizIds.length],
          direction: "OUTBOUND",
          kind: "outbound_dispatch",
          channel: channels[i % channels.length],
          provider: "bench_sim",
          eventId: `bm_q_${stamp}_${i}`,
          correlationId: `bm_corr_${stamp}_${i}`,
          data: { idx: i },
        });
        enqLatencies.push(performance.now() - s);
        return r;
      })()),
    );
    const enqElapsedMs = performance.now() - tEnq0;
    expect(enqResults.every((r) => r.ok && !r.duplicate)).toBe(true);

    // 2. Drain across 3 tenants with 4 concurrent workers per tenant (horizontal contention)
    const processed = new Map<string, number>();
    const workerCounts: Record<string, number> = { "w-1": 0, "w-2": 0, "w-3": 0, "w-4": 0 };
    let totalContentionSkips = 0;
    const tDrain0 = performance.now();
    for (let round = 0; round < 6; round++) {
      const results = await Promise.all(
        bizIds.flatMap((businessId) =>
          (["w-1", "w-2", "w-3", "w-4"] as const).map((workerId) =>
            drainChannelWorkQueue({
              businessId,
              workerId,
              limit: 5,
              executor: async (item) => {
                processed.set(item.eventId, (processed.get(item.eventId) ?? 0) + 1);
                workerCounts[workerId] += 1;
                return { ok: true };
              },
            }),
          ),
        ),
      );
      totalContentionSkips += results.reduce((sum, r) => sum + r.skippedContention, 0);
      const claimedThisRound = results.reduce((sum, r) => sum + r.claimed, 0);
      if (claimedThisRound === 0) break;
    }
    const drainElapsedMs = performance.now() - tDrain0;
    const duplicateWorkExecutions = Array.from(processed.values()).filter((c) => c > 1).length;

    expect(processed.size).toBe(60);
    expect(duplicateWorkExecutions).toBe(0);

    // 3. 10-way simultaneous duplicate collision + 30 concurrent unique turns on real PostgreSQL
    const turnLatencies: number[] = [];
    const tStorm0 = performance.now();
    const race10 = Array.from({ length: 10 }, () => (async () => {
      const s = performance.now();
      const res = await persistFrontDeskTurn({
        businessId: bizIds[0],
        channel: "whatsapp",
        externalThreadId: `whatsapp:+254799111222`,
        customerPhone: "+254799111222",
        externalMessageId: `bm_race10_${stamp}`,
        customerMessage: "Are Arabica beans available?",
        assistantReply: "Yes, Signature Arabica is in stock at KES 950.",
        responseType: "CATALOG_ANSWER",
        sourceUsed: "catalog",
        confidence: "HIGH",
        toolsInvoked: ["catalog.search"],
        escalatedToHuman: false,
        conversationStatus: "ACTIVE",
        lastIntent: "CATALOG_ENQUIRY",
      });
      turnLatencies.push(performance.now() - s);
      return res;
    })());

    const unique30 = Array.from({ length: 30 }, (_, i) => (async () => {
      const s = performance.now();
      const res = await persistFrontDeskTurn({
        businessId: bizIds[i % bizIds.length],
        channel: channels[i % 3],
        externalThreadId: `bm-thread-${i}`,
        customerPhone: `+254788${String(i).padStart(6, "0")}`,
        externalMessageId: `bm_turn_${stamp}_${i}`,
        customerMessage: `Price enquiry ${i}`,
        assistantReply: `Price reply ${i}`,
        responseType: "GENERAL_ANSWER",
        sourceUsed: "catalog",
        confidence: "HIGH",
        toolsInvoked: [],
        escalatedToHuman: false,
        conversationStatus: "ACTIVE",
        lastIntent: "GENERAL",
      });
      turnLatencies.push(performance.now() - s);
      return res;
    })());

    const stormResults = await Promise.all([...race10, ...unique30]);
    const stormElapsedMs = performance.now() - tStorm0;

    const raceMsgCount = await prisma.frontDeskMessage.count({
      where: { businessId: bizIds[0], externalMessageId: `bm_race10_${stamp}` },
    });
    const raceConv = await prisma.frontDeskConversation.findUnique({
      where: {
        businessId_externalThreadId: {
          businessId: bizIds[0],
          externalThreadId: `whatsapp:+254799111222`,
        },
      },
      include: { messages: true },
    });

    expect(stormResults.length).toBe(40);
    expect(raceMsgCount).toBe(1);
    expect(raceConv?.messages.length).toBe(2);

    console.info(
      "[PHASE2_PG16_BENCH]",
      JSON.stringify({
        pg16DurableQueue: {
          itemsEnqueued: 60,
          enqueueElapsedMs: Number(enqElapsedMs.toFixed(2)),
          enqueueOpsPerSec: Number(((60 / enqElapsedMs) * 1000).toFixed(1)),
          enqueueLatencyMs: { p50: pct(enqLatencies, 50), p95: pct(enqLatencies, 95), p99: pct(enqLatencies, 99) },
          workers: 4,
          uniqueItemsProcessed: processed.size,
          duplicateExecutions: duplicateWorkExecutions,
          atomicLeaseContentionSkips: totalContentionSkips,
          drainElapsedMs: Number(drainElapsedMs.toFixed(2)),
          drainOpsPerSec: Number(((processed.size / drainElapsedMs) * 1000).toFixed(1)),
          workerDistribution: workerCounts,
        },
        pg16PersistFrontDeskTurnStorm: {
          totalConcurrentCalls: stormResults.length,
          race10DuplicateCustomerRows: raceMsgCount,
          race10TotalConversationMessages: raceConv?.messages.length ?? 0,
          elapsedMs: Number(stormElapsedMs.toFixed(2)),
          throughputTurnsPerSec: Number(((stormResults.length / stormElapsedMs) * 1000).toFixed(1)),
          latencyMs: { p50: pct(turnLatencies, 50), p95: pct(turnLatencies, 95), p99: pct(turnLatencies, 99) },
        },
      }),
    );
  }, 45_000);
});

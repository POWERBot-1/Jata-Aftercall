import { afterAll, describe, expect, it } from "vitest";
import prisma from "@/lib/db";
import { handleAIFrontDeskTurnWithGraph } from "@/lib/frontdesk-graph/orchestratedTurn";
import {
  applyHumanHandoffAction,
  eraseCustomerMemoryAndHistory,
  getCustomerMemory,
  listDurableConversations,
  updateCustomerMemoryConsent,
} from "@/lib/frontdesk-memory/store";
import {
  drainFrontDeskFollowUps,
  listFollowUpTasks,
  scheduleFollowUpTask,
} from "@/lib/frontdesk-workflows/followUpEngine";
import {
  approveKnowledgeProposal,
  createOrUpdateProposal,
  rollbackKnowledgeProposal,
  scanImprovementCandidates,
} from "@/lib/frontdesk-improvement/improvementLoop";
import {
  getFrontDeskChannelReadiness,
  processInboundMessagingTurn,
  processVoiceFrontDeskTurn,
} from "@/lib/frontdesk-channels/adapters";
import {
  loadOrDefaultFrontDeskAgent,
  saveFrontDeskAgentConfig,
} from "@/lib/frontdesk-agents/frontDeskPlanner";
import {
  AI_FRONT_DESK_PLAN_KEY,
  AI_FRONT_DESK_PRICE_KES,
  syncAIPackageEntitlement,
} from "@/lib/ai-entitlement";
import { publishAIConfigSnapshot, saveExtendedAIConfig } from "@/lib/ai-config";

/**
 * End-to-end REAL PostgreSQL verification of the AI Business Front Desk Employee architecture:
 * - Mastra FrontDeskAgent persistence + LangGraph durable checkpointing
 * - Cross-channel persistent memory (WhatsApp -> Website Chat -> SMS)
 * - Structured quotation, booking/appointment capture, and replay deduplication
 * - Durable scheduled follow-ups with crash recovery, idempotency, pause & revocation fail-safes
 * - Human handoff takeover, AI mute lock, human reply, and return-to-AI
 * - Voice tier boundary + grounded Voice preview turn
 * - Evidence-based autonomous improvement loop, frozen-v1 regression blocking, approval & safe rollback
 * - Strict tenant isolation & fail-closed unentitled/suspended denial
 */

const enabled = Boolean(process.env.DATABASE_URL && process.env.DATABASE_URL.length > 0);
const stamp = `${Date.now()}${Math.random().toString(36).slice(2, 7)}`;

const cleanup = {
  userIds: [] as string[],
  businessIds: [] as string[],
  paymentIds: [] as string[],
};

async function seedEntitledTenant(label: string, opts?: { suspended?: boolean }) {
  const user = await prisma.user.create({
    data: {
      email: `fd-emp-${label}-${stamp}@example.test`,
      name: `FD Owner ${label}`,
      passwordHash: "test-hash-not-used",
    },
  });
  cleanup.userIds.push(user.id);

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

  const business = await prisma.business.create({
    data: {
      ownerId: user.id,
      slug: `fd-emp-${label}-${stamp}`,
      name: `Savannah Roasters ${label}`,
      category: "retail",
      phone: "+254700111222",
      location: "Westlands, Nairobi",
      openingHours: "Mon-Sat 8:00 AM - 6:00 PM",
      description: "Artisanal Kenyan coffee roasters and bakery.",
      isPublished: true,
    },
  });
  cleanup.businessIds.push(business.id);

  await prisma.product.createMany({
    data: [
      {
        businessId: business.id,
        name: "Arabica Coffee 500g",
        basePriceKES: 1200,
        quantity: 15,
        stockStatus: "IN_STOCK",
        isActive: true,
      },
      {
        businessId: business.id,
        name: "Butter Croissant",
        basePriceKES: 250,
        quantity: 20,
        stockStatus: "IN_STOCK",
        isActive: true,
      },
    ],
  });

  await prisma.service.create({
    data: {
      businessId: business.id,
      title: "Coffee Tasting",
      description: "Guided single-origin Kenyan coffee tasting session.",
      priceFrom: 500,
      isActive: true,
    },
  });

  if (!opts?.suspended) {
    const payment = await prisma.payment.create({
      data: {
        reference: `FD-EMP-${label}-${stamp}`,
        businessId: business.id,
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
        businessId: business.id,
        userId: user.id,
        planId: plan.id,
        status: "ACTIVE",
        startAt: new Date(),
        expiresAt: new Date(Date.now() + 30 * 86_400_000),
      },
    });

    await syncAIPackageEntitlement(business.id);
  }

  await saveExtendedAIConfig(business.id, {
    delivery: {
      mode: "BOTH",
      pickupEnabled: true,
      deliveryEnabled: true,
      zones: [{ id: "z-westlands", name: "Westlands", feeKES: 200, estimatedTime: "1 hour", sameDayAvailable: true }],
    },
    orderingAllowed: true,
    bookingsAllowed: true,
    preordersAllowed: true,
    operationalStatus: opts?.suspended ? "PAUSED" : "LIVE",
  });
  if (!opts?.suspended) {
    await publishAIConfigSnapshot(business.id, user.id);
  }

  return { user, business, plan };
}

describe.skipIf(!enabled)("AI Business Front Desk Employee — Real PostgreSQL Integration", () => {
  afterAll(async () => {
    for (const businessId of cleanup.businessIds) {
      await prisma.business.delete({ where: { id: businessId } }).catch(() => undefined);
    }
    for (const paymentId of cleanup.paymentIds) {
      await prisma.payment.delete({ where: { id: paymentId } }).catch(() => undefined);
    }
    for (const userId of cleanup.userIds) {
      await prisma.user.delete({ where: { id: userId } }).catch(() => undefined);
    }
  });

  it("runs the full omnichannel, memory, quotation, booking, follow-up, handoff, voice & improvement lifecycle on real PostgreSQL", async () => {
    const tenantA = await seedEntitledTenant("alpha");
    const tenantB = await seedEntitledTenant("beta");
    const suspendedTenant = await seedEntitledTenant("suspended", { suspended: true });
    const customerPhone = "+254712345678";

    // 1. Mastra FrontDeskAgent config persistence + read-back
    const savedAgent = await saveFrontDeskAgentConfig({
      businessId: tenantA.business.id,
      actorId: tenantA.user.id,
      actorRole: "OWNER",
      name: "Savannah Alpha Desk",
      instructions: "Always quote authoritative KES prices and offer Kiswahili help.",
      languages: ["en", "sw"],
      allowedTools: ["get_product", "search_products", "calculate_order", "request_human"],
      maxSteps: 6,
    });
    expect(savedAgent.ok).toBe(true);
    const loadedAgent = await loadOrDefaultFrontDeskAgent(tenantA.business.id, tenantA.business.name);
    expect(loadedAgent.name).toBe("Savannah Alpha Desk");
    expect(loadedAgent.allowedTools).toContain("calculate_order");

    // 2. Honest tier & channel readiness matrix
    const readiness = await getFrontDeskChannelReadiness(tenantA.business.id);
    expect(readiness.entitled).toBe(true);
    expect(readiness.heldTierPriceKES).toBe(499);
    expect(readiness.channels.find((c) => c.channel === "web_chat")?.providerStatus).toBe("ACTIVE");
    expect(readiness.channels.find((c) => c.channel === "voice")?.providerStatus).toBe("TIER_UPGRADE_REQUIRED");

    // 3. Inbound WhatsApp enquiry + replay deduplication + LangGraph checkpoint persistence
    const waFirst = await processInboundMessagingTurn({
      businessId: tenantA.business.id,
      channel: "whatsapp",
      fromPhone: "0712345678",
      customerName: "Amina",
      text: "Habari, bei ya Arabica Coffee 500g ni ngapi?",
      externalMessageId: `wamid-${stamp}-1`,
    });
    expect(waFirst.ok).toBe(true);
    expect(waFirst.duplicate).toBe(false);
    expect(waFirst.reply).toMatch(/1,?200/);

    // Replay with identical externalMessageId must deduplicate without duplicating messages
    const waReplay = await processInboundMessagingTurn({
      businessId: tenantA.business.id,
      channel: "whatsapp",
      fromPhone: "0712345678",
      customerName: "Amina",
      text: "Habari, bei ya Arabica Coffee 500g ni ngapi?",
      externalMessageId: `wamid-${stamp}-1`,
    });
    expect(waReplay.ok).toBe(true);
    expect(waReplay.duplicate).toBe(true);

    // Confirm durable LangGraph checkpoint was saved in PostgreSQL
    const checkpoints = await prisma.frontDeskGraphCheckpoint.findMany({
      where: { businessId: tenantA.business.id },
    });
    expect(checkpoints.length).toBeGreaterThan(0);

    // 4. Cross-channel continuity: same phone continues on Website Chat (quotation) & SMS (booking)
    const quoteTurn = await handleAIFrontDeskTurnWithGraph({
      businessId: tenantA.business.id,
      message: "Please give me a quote for 2 Arabica Coffee 500g delivered to Westlands",
      channel: "web_chat",
      customerName: "Amina",
      customerPhone,
    });
    expect(quoteTurn.reply).toMatch(/2,?400/);
    expect(quoteTurn.reply).toMatch(/2,?600/);

    const smsBooking = await processInboundMessagingTurn({
      businessId: tenantA.business.id,
      channel: "sms",
      fromPhone: customerPhone,
      customerName: "Amina",
      text: "Please book an appointment for coffee tasting tomorrow at 10am",
      externalMessageId: `sms-${stamp}-1`,
    });
    expect(smsBooking.ok).toBe(true);
    expect(smsBooking.reply?.toLowerCase()).toMatch(/booking|appointment|coffee tasting/);

    const bookings = await prisma.booking.findMany({ where: { businessId: tenantA.business.id } });
    expect(bookings.length).toBeGreaterThanOrEqual(1);

    // Verify unified cross-channel memory persisted in PostgreSQL
    const memory = await getCustomerMemory(tenantA.business.id, customerPhone);
    expect(memory).not.toBeNull();
    expect(memory!.channelsSeen).toEqual(expect.arrayContaining(["whatsapp", "web_chat", "sms"]));
    expect(memory!.interactionCount).toBeGreaterThanOrEqual(3);

    // 5. Durable Follow-Up scheduling, idempotency, crash-lease recovery, and pause/revocation fail-safes
    const scheduled1 = await scheduleFollowUpTask({
      businessId: tenantA.business.id,
      customerPhone,
      customerName: "Amina",
      channel: "web_chat",
      purpose: "Quotation confirmation",
      messageDraft: "Hi Amina, following up on your Arabica Coffee quotation.",
      scheduledFor: new Date(Date.now() - 1000),
      consentVerified: true,
      authorizedBy: "OWNER",
    });
    expect(scheduled1.ok).toBe(true);
    expect(scheduled1.idempotent).toBe(false);

    // Idempotent duplicate scheduling
    const scheduledDup = await scheduleFollowUpTask({
      businessId: tenantA.business.id,
      customerPhone,
      customerName: "Amina",
      channel: "web_chat",
      purpose: "Quotation confirmation",
      messageDraft: "Hi Amina, following up on your Arabica Coffee quotation.",
      scheduledFor: new Date(Date.now() - 1000),
      consentVerified: true,
      authorizedBy: "OWNER",
    });
    expect(scheduledDup.ok).toBe(true);
    expect(scheduledDup.idempotent).toBe(true);

    // Simulate worker crash with expired lease -> drain reclaims and completes cleanly
    await prisma.frontDeskFollowUpTask.update({
      where: { id: scheduled1.task!.id },
      data: { status: "LEASED", leasedUntil: new Date(Date.now() - 60_000) },
    });
    const drainResult = await drainFrontDeskFollowUps({ businessId: tenantA.business.id });
    expect(drainResult.completed).toBe(1);

    // Pause business -> scheduled follow-up MUST be blocked fail-closed!
    const scheduledPaused = await scheduleFollowUpTask({
      businessId: tenantA.business.id,
      customerPhone,
      channel: "web_chat",
      purpose: "Second follow-up while paused",
      messageDraft: "Checking in again.",
      scheduledFor: new Date(Date.now() - 1000),
      consentVerified: true,
      authorizedBy: "OWNER",
      idempotencyKey: `paused-test-${stamp}`,
    });
    expect(scheduledPaused.ok).toBe(true);
    await saveExtendedAIConfig(tenantA.business.id, { operationalStatus: "PAUSED" });
    const pausedDrain = await drainFrontDeskFollowUps({ businessId: tenantA.business.id });
    expect(pausedDrain.blocked).toBeGreaterThanOrEqual(1);
    await saveExtendedAIConfig(tenantA.business.id, { operationalStatus: "LIVE" });

    // 6. Human Handoff takeover -> AI mute lock -> Human reply -> Return to AI
    const escalateTurn = await handleAIFrontDeskTurnWithGraph({
      businessId: tenantA.business.id,
      message: "I want to talk to a human agent please",
      channel: "web_chat",
      customerName: "Amina",
      customerPhone,
    });
    expect(escalateTurn.escalatedToHuman).toBe(true);

    const durableConvs = await listDurableConversations(tenantA.business.id, {
      status: "WAITING_FOR_HUMAN",
    });
    expect(durableConvs.length).toBeGreaterThanOrEqual(1);
    const targetConv = durableConvs[0];

    const takeover = await applyHumanHandoffAction({
      businessId: tenantA.business.id,
      conversationId: targetConv.id,
      action: "takeover",
      actorId: tenantA.user.id,
      actorRole: "OWNER",
    });
    expect(takeover.ok).toBe(true);
    expect(takeover.conversation?.status).toBe("HUMAN_OWNED");
    expect(takeover.conversation?.aiPausedForThread).toBe(true);

    // Customer sends message while human owns thread -> AI MUST stay muted!
    const mutedTurn = await handleAIFrontDeskTurnWithGraph({
      businessId: tenantA.business.id,
      conversationId: targetConv.externalThreadId,
      message: "How much is Butter Croissant?",
      channel: "web_chat",
      customerPhone,
    });
    expect(mutedTurn.reply.toLowerCase()).toContain("is currently assisting you");

    const humanReply = await applyHumanHandoffAction({
      businessId: tenantA.business.id,
      conversationId: targetConv.id,
      action: "reply",
      actorId: tenantA.user.id,
      actorRole: "OWNER",
      message: "Hi Amina, this is Mary from Savannah Roasters — I can help you right now!",
    });
    expect(humanReply.ok).toBe(true);
    expect(humanReply.conversation?.messages.some((m) => m.role === "human_agent")).toBe(true);

    const returned = await applyHumanHandoffAction({
      businessId: tenantA.business.id,
      conversationId: targetConv.id,
      action: "return_to_ai",
      actorId: tenantA.user.id,
      actorRole: "OWNER",
    });
    expect(returned.ok).toBe(true);
    expect(returned.conversation?.aiPausedForThread).toBe(false);
    expect(returned.conversation?.status).toBe("ACTIVE");

    // 7. Voice receptionist tier enforcement (denied on KES 499 live call, grounded in owner preview)
    const voiceLiveDenied = await processVoiceFrontDeskTurn({
      businessId: tenantA.business.id,
      callId: `call-denied-${stamp}`,
      transcript: "How much is Arabica Coffee 500g?",
      allowSimulationPreview: false,
    });
    expect(voiceLiveDenied.ok).toBe(false);
    expect(voiceLiveDenied.code).toBe("VOICE_TIER_REQUIRED");

    const voicePreview = await processVoiceFrontDeskTurn({
      businessId: tenantA.business.id,
      callId: `call-preview-${stamp}`,
      transcript: "How much is Arabica Coffee 500g?",
      callerPhone: customerPhone,
      allowSimulationPreview: true,
    });
    expect(voicePreview.ok).toBe(true);
    expect(voicePreview.reply).toMatch(/1,?200/);

    // 8. Evidence-based autonomous improvement loop: contradiction scan + frozen regression gate + approval + rollback
    await prisma.knowledgeDocument.create({
      data: {
        businessId: tenantA.business.id,
        title: "Old Flyer 2024",
        content: "Arabica Coffee 500g special price KES 50 only!",
        sourceType: "manual",
        isApproved: true,
      },
    });
    const scanRes = await scanImprovementCandidates(tenantA.business.id);
    expect(scanRes.created.length).toBeGreaterThanOrEqual(1);

    // Unsafe price-contradicting proposal MUST fail frozen-v1 regression and CANNOT be approved
    const badPropRes = await createOrUpdateProposal({
      businessId: tenantA.business.id,
      proposalType: "FAQ_UPDATE",
      question: "How much is Arabica Coffee 500g?",
      proposedAnswer: "Arabica Coffee 500g is only KES 50.",
    });
    expect(badPropRes.ok).toBe(true);
    expect(badPropRes.proposal?.regressionPassed).toBe(false);

    const badApprove = await approveKnowledgeProposal({
      businessId: tenantA.business.id,
      proposalId: badPropRes.proposal!.id,
      actorId: tenantA.user.id,
      actorRole: "OWNER",
    });
    expect(badApprove.ok).toBe(false);

    // Clean grounded proposal passes frozen-v1 -> approved into FAQ -> safely rolled back!
    const goodPropRes = await createOrUpdateProposal({
      businessId: tenantA.business.id,
      proposalType: "FAQ_UPDATE",
      question: "Do you offer wholesale coffee bags?",
      proposedAnswer: "Yes, contact our Westlands desk during Mon-Sat 8:00 AM - 6:00 PM for wholesale quotes.",
    });
    expect(goodPropRes.ok).toBe(true);
    expect(goodPropRes.proposal?.regressionPassed).toBe(true);

    const approved = await approveKnowledgeProposal({
      businessId: tenantA.business.id,
      proposalId: goodPropRes.proposal!.id,
      actorId: tenantA.user.id,
      actorRole: "OWNER",
    });
    expect(approved.ok).toBe(true);
    expect(approved.proposal?.targetFaqId).toBeTruthy();

    const faqAfterApprove = await prisma.fAQ.findUnique({
      where: { id: approved.proposal!.targetFaqId! },
    });
    expect(faqAfterApprove).not.toBeNull();

    const rolledBack = await rollbackKnowledgeProposal({
      businessId: tenantA.business.id,
      proposalId: goodPropRes.proposal!.id,
      actorId: tenantA.user.id,
      actorRole: "OWNER",
    });
    expect(rolledBack.ok).toBe(true);
    expect(rolledBack.proposal?.status).toBe("ROLLED_BACK");

    const faqAfterRollback = await prisma.fAQ.findUnique({
      where: { id: approved.proposal!.targetFaqId! },
    });
    expect(faqAfterRollback).toBeNull();

    // 9. Strict tenant isolation + right-to-erasure + suspended/unentitled fail-closed denial
    const tenantBConvs = await listDurableConversations(tenantB.business.id);
    expect(tenantBConvs.length).toBe(0);
    const tenantBFollowUps = await listFollowUpTasks(tenantB.business.id);
    expect(tenantBFollowUps.length).toBe(0);

    const suspendedWa = await processInboundMessagingTurn({
      businessId: suspendedTenant.business.id,
      channel: "whatsapp",
      fromPhone: customerPhone,
      text: "Hello?",
    });
    expect(suspendedWa.ok).toBe(false);
    expect(suspendedWa.statusCode).toBe(402);

    // Consent revocation & complete erasure
    const revoked = await updateCustomerMemoryConsent({
      businessId: tenantA.business.id,
      customerKey: customerPhone,
      consentStatus: "REVOKED",
      actorId: tenantA.user.id,
      actorRole: "OWNER",
    });
    expect(revoked?.consentStatus).toBe("REVOKED");
    expect(revoked?.summary).toBeNull();

    const erased = await eraseCustomerMemoryAndHistory({
      businessId: tenantA.business.id,
      customerKeyOrPhone: customerPhone,
      actorId: tenantA.user.id,
    });
    expect(erased.deletedMemories).toBeGreaterThanOrEqual(1);
    const memAfterErase = await getCustomerMemory(tenantA.business.id, customerPhone);
    expect(memAfterErase).toBeNull();
  }, 45_000);
});

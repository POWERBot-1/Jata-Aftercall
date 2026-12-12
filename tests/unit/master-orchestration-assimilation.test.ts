import { beforeEach, describe, expect, it, vi } from "vitest";

const {
  mockPrisma,
  mockWriteAuditEvent,
  mockGetInteractiveEntitlement,
  mockGetAIFrontDeskPublication,
  mockAuthorizeAIFrontDeskOperation,
  mockProducePlatformEvent,
  mockHandleAIFrontDeskTurnWithGraph,
  mockPersistFrontDeskTurn,
  mockGetDurableConversation,
  mockGetCustomerMemory,
  mockApplyHumanHandoffAction,
  mockScheduleFollowUpTask,
  mockDrainFrontDeskFollowUps,
  mockGetBusinessBrain,
  mockGetFrontDeskChannelReadiness,
  mockProcessVoiceFrontDeskTurn,
  mockProcessInboundMessagingTurn,
} = vi.hoisted(() => ({
  mockPrisma: {
    customerEnquiry: { findUnique: vi.fn(), count: vi.fn() },
    booking: { findUnique: vi.fn(), count: vi.fn() },
    studioWebsite: { findUnique: vi.fn(), findFirst: vi.fn() },
    auditEvent: { findMany: vi.fn() },
  },
  mockWriteAuditEvent: vi.fn().mockResolvedValue(true),
  mockGetInteractiveEntitlement: vi.fn(),
  mockGetAIFrontDeskPublication: vi.fn(),
  mockAuthorizeAIFrontDeskOperation: vi.fn(),
  mockProducePlatformEvent: vi.fn(),
  mockHandleAIFrontDeskTurnWithGraph: vi.fn(),
  mockPersistFrontDeskTurn: vi.fn().mockResolvedValue(null),
  mockGetDurableConversation: vi.fn(),
  mockGetCustomerMemory: vi.fn(),
  mockApplyHumanHandoffAction: vi.fn(),
  mockScheduleFollowUpTask: vi.fn(),
  mockDrainFrontDeskFollowUps: vi.fn(),
  mockGetBusinessBrain: vi.fn(),
  mockGetFrontDeskChannelReadiness: vi.fn(),
  mockProcessVoiceFrontDeskTurn: vi.fn(),
  mockProcessInboundMessagingTurn: vi.fn(),
}));

vi.mock("@/lib/db", () => ({ default: mockPrisma }));
vi.mock("@/lib/audit", () => ({
  AUDIT_ACTIONS: {
    MASTER_ORCHESTRATION_EXECUTED: "MASTER_ORCHESTRATION_EXECUTED",
    MASTER_ORCHESTRATION_DENIED: "MASTER_ORCHESTRATION_DENIED",
    MASTER_ORCHESTRATION_RECOVERED: "MASTER_ORCHESTRATION_RECOVERED",
  },
  writeAuditEvent: mockWriteAuditEvent,
}));
vi.mock("@/lib/experience/entitlement", () => ({
  getInteractiveEntitlement: mockGetInteractiveEntitlement,
}));
vi.mock("@/lib/ai-publication", () => ({
  getAIFrontDeskPublication: mockGetAIFrontDeskPublication,
  authorizeAIFrontDeskOperation: mockAuthorizeAIFrontDeskOperation,
}));
vi.mock("@/lib/automation/producers", () => ({
  producePlatformEvent: mockProducePlatformEvent,
}));
vi.mock("@/lib/frontdesk-graph/orchestratedTurn", () => ({
  handleAIFrontDeskTurnWithGraph: mockHandleAIFrontDeskTurnWithGraph,
}));
vi.mock("@/lib/frontdesk-memory/store", () => ({
  persistFrontDeskTurn: mockPersistFrontDeskTurn,
  getDurableConversation: mockGetDurableConversation,
  getCustomerMemory: mockGetCustomerMemory,
  listDurableConversations: vi.fn().mockResolvedValue([]),
  applyHumanHandoffAction: mockApplyHumanHandoffAction,
  normalizeCustomerKey: (phone?: string | null) => {
    if (!phone) return null;
    const digits = phone.replace(/\D/g, "");
    return digits.length >= 9 ? `+254${digits.slice(-9)}` : null;
  },
}));
vi.mock("@/lib/frontdesk-workflows/followUpEngine", () => ({
  scheduleFollowUpTask: mockScheduleFollowUpTask,
  drainFrontDeskFollowUps: mockDrainFrontDeskFollowUps,
  listFollowUpTasks: vi.fn().mockResolvedValue([]),
}));
vi.mock("@/lib/ai-business-brain", () => ({
  getBusinessBrain: mockGetBusinessBrain,
}));
vi.mock("@/lib/frontdesk-channels/adapters", () => ({
  getFrontDeskChannelReadiness: mockGetFrontDeskChannelReadiness,
  processVoiceFrontDeskTurn: mockProcessVoiceFrontDeskTurn,
  processInboundMessagingTurn: mockProcessInboundMessagingTurn,
}));
vi.mock("@/lib/openpage/public-site", () => ({
  getDefaultOpenPageSite: vi.fn().mockResolvedValue(null),
  resolveOpenPagePublicConfig: vi.fn().mockReturnValue(null),
}));

import {
  buildVerifiedEffect,
  listOrchestrationAuditRecords,
  listRegisteredCapabilities,
  orchestrateTask,
  registerOrchestrationCapability,
  resetOrchestrationLedgerForTests,
} from "@/lib/orchestration/masterOrchestrator";

describe("Master Orchestration — Deep OpenPage + AI Front Desk Assimilation", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetOrchestrationLedgerForTests();

    mockPrisma.customerEnquiry.findUnique.mockResolvedValue({
      id: "enq_1",
      businessId: "biz_alpha",
      reference: "JATA-ENQ-001",
    });
    mockPrisma.booking.findUnique.mockResolvedValue({
      id: "book_1",
      businessId: "biz_alpha",
      status: "CONFIRMED",
    });
    mockPrisma.studioWebsite.findUnique.mockResolvedValue({
      id: "site_1",
      businessId: "biz_alpha",
      name: "Alpha Dental",
      slug: "alpha-dental",
      status: "PUBLISHED",
    });
    mockGetInteractiveEntitlement.mockResolvedValue({ entitled: true, reason: "Active" });
    mockGetAIFrontDeskPublication.mockResolvedValue({
      entitled: true,
      publiclyOperational: true,
      state: "LIVE",
    });
    mockAuthorizeAIFrontDeskOperation.mockResolvedValue({ allowed: true });
    mockProducePlatformEvent.mockResolvedValue({
      ok: true,
      eventId: "evt_123456",
      duplicate: false,
    });
    mockHandleAIFrontDeskTurnWithGraph.mockResolvedValue({
      conversationId: "web_enq_enq_1",
      reply: "Hello! Alpha Dental is open Mon-Sat 8am-6pm in Kilimani.",
      responseType: "KNOWN",
      escalatedToHuman: false,
      suggestedActions: [],
      diagnostics: { sourceUsed: "structured_data", confidence: "high", toolsInvoked: [] },
      graphDiagnostics: { correlationId: "corr_graph_1" },
    });
    mockGetDurableConversation.mockResolvedValue({
      id: "conv_db_1",
      externalThreadId: "web_enq_enq_1",
    });
    mockGetCustomerMemory.mockResolvedValue(null);
    mockScheduleFollowUpTask.mockResolvedValue({
      ok: true,
      idempotent: false,
      task: { id: "fu_1", status: "PENDING" },
    });
    mockGetBusinessBrain.mockResolvedValue({
      business: { id: "biz_alpha", name: "Alpha Dental", slug: "alpha-dental" },
      publishedWebsite: {
        websiteId: "site_1",
        publicUrl: "/b/alpha-dental",
        pages: [{ name: "Home", path: "/", seoTitle: "Alpha Dental" }],
      },
    });
  });

  it("registers all 7 core cross-product capabilities and supports clean extensibility", () => {
    const names = listRegisteredCapabilities().map((c) => c.name);
    expect(names).toEqual(
      expect.arrayContaining([
        "website.enquiry_intake",
        "website.booking_intake",
        "website.publish_sync",
        "website.rollback_sync",
        "frontdesk.dispatch_turn",
        "frontdesk.escalate_handoff",
        "frontdesk.run_followups",
      ]),
    );

    registerOrchestrationCapability({
      descriptor: {
        name: "pos.receipt_sync_test",
        sourceProduct: "business_pos",
        targetProduct: "automation_engine",
        requiredAction: "events.emit",
        description: "Test extension capability",
      },
      execute: async (ctx) => ({
        ok: true,
        outcome: "COMPLETED",
        effects: [buildVerifiedEffect(ctx.scope.tenantId, "pos.synced", "r1", "Synced receipt")],
      }),
    });
    expect(listRegisteredCapabilities().some((c) => c.name === "pos.receipt_sync_test")).toBe(true);
  });

  it("fails closed on missing tenant scope and unknown capabilities", async () => {
    const noTenant = await orchestrateTask({
      capability: "website.enquiry_intake",
      tenantId: "",
      actorRole: "CUSTOMER",
      payload: {},
    });
    expect(noTenant.ok).toBe(false);
    expect(noTenant.statusCode).toBe(401);
    expect(noTenant.error?.code).toBe("MISSING_TENANT_SCOPE");

    const unknown = await orchestrateTask({
      capability: "does.not.exist",
      tenantId: "biz_alpha",
      actorRole: "OWNER",
      payload: {},
    });
    expect(unknown.ok).toBe(false);
    expect(unknown.statusCode).toBe(404);
    expect(unknown.error?.code).toBe("UNKNOWN_CAPABILITY");
    expect(mockWriteAuditEvent).toHaveBeenCalledWith(
      expect.objectContaining({ action: "MASTER_ORCHESTRATION_DENIED" }),
    );
  });

  it("enforces role and entitlement gates before executing website.publish_sync", async () => {
    // Customer role cannot trigger website.publish_sync
    const roleDenied = await orchestrateTask({
      capability: "website.publish_sync",
      tenantId: "biz_alpha",
      actorRole: "CUSTOMER",
      payload: { websiteId: "site_1", publishedVersion: 2 },
    });
    expect(roleDenied.ok).toBe(false);
    expect(roleDenied.statusCode).toBe(403);
    expect(roleDenied.outcome).toBe("DENIED");

    // Unentitled owner (KES 149 Business Page) cannot trigger website.publish_sync
    mockGetInteractiveEntitlement.mockResolvedValueOnce({ entitled: false, reason: "Upgrade required" });
    const entDenied = await orchestrateTask({
      capability: "website.publish_sync",
      tenantId: "biz_alpha",
      actorId: "user_1",
      actorRole: "OWNER",
      payload: { websiteId: "site_1", publishedVersion: 2 },
    });
    expect(entDenied.ok).toBe(false);
    expect(entDenied.statusCode).toBe(402);
    expect(entDenied.error?.code).toBe("ENTITLEMENT_REQUIRED");
  });

  it("blocks cross-tenant resource tampering with 403 CROSS_TENANT_FORBIDDEN", async () => {
    mockPrisma.customerEnquiry.findUnique.mockResolvedValueOnce({
      id: "enq_other",
      businessId: "biz_beta",
      reference: "JATA-ENQ-999",
    });

    const res = await orchestrateTask({
      capability: "website.enquiry_intake",
      tenantId: "biz_alpha",
      actorRole: "CUSTOMER",
      payload: {
        enquiryId: "enq_other",
        customerName: "Intruder",
        message: "Trying to read another tenant",
      },
    });
    expect(res.ok).toBe(false);
    expect(res.statusCode).toBe(403);
    expect(res.error?.code).toBe("CROSS_TENANT_FORBIDDEN");
    expect(mockHandleAIFrontDeskTurnWithGraph).not.toHaveBeenCalled();
  });

  it("routes website enquiry -> AI Front Desk triage + consent-aware follow-up + idempotent duplicate suppression", async () => {
    const first = await orchestrateTask({
      capability: "website.enquiry_intake",
      tenantId: "biz_alpha",
      actorRole: "CUSTOMER",
      payload: {
        enquiryId: "enq_1",
        reference: "JATA-ENQ-001",
        customerName: "Amina Otieno",
        contactMethod: "EMAIL",
        contactValue: "amina@example.com",
        customerPhone: "+254712345678",
        subject: "Dental Cleaning",
        message: "What are your opening hours in Kilimani?",
      },
    });

    expect(first.ok).toBe(true);
    expect(first.outcome).toBe("COMPLETED");
    expect(first.duplicate).toBe(false);
    expect(first.escalatedToHuman).toBe(false);
    expect(first.effects.map((e) => e.resource)).toEqual(
      expect.arrayContaining([
        "event.emitted",
        "frontdesk.conversation_triaged",
        "frontdesk.followup_scheduled",
      ]),
    );
    expect(mockScheduleFollowUpTask).toHaveBeenCalledTimes(1);
    expect(mockWriteAuditEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "MASTER_ORCHESTRATION_EXECUTED",
        targetType: "CustomerEnquiry",
        targetId: "enq_1",
      }),
    );

    // Exact replay with same enquiryId is suppressed without creating duplicate messages/follow-ups
    const replay = await orchestrateTask({
      capability: "website.enquiry_intake",
      tenantId: "biz_alpha",
      actorRole: "CUSTOMER",
      payload: {
        enquiryId: "enq_1",
        reference: "JATA-ENQ-001",
        customerName: "Amina Otieno",
        contactMethod: "EMAIL",
        contactValue: "amina@example.com",
        customerPhone: "+254712345678",
        message: "What are your opening hours in Kilimani?",
      },
    });
    expect(replay.ok).toBe(true);
    expect(replay.duplicate).toBe(true);
    expect(replay.outcome).toBe("DUPLICATE_SUPPRESSED");
    expect(mockHandleAIFrontDeskTurnWithGraph).toHaveBeenCalledTimes(1);
    expect(mockScheduleFollowUpTask).toHaveBeenCalledTimes(1);
  });

  it("escalates complaint/human-request website enquiries to WAITING_FOR_HUMAN and emits conversation.handoff", async () => {
    mockPrisma.customerEnquiry.findUnique.mockResolvedValueOnce({
      id: "enq_esc",
      businessId: "biz_alpha",
      reference: "JATA-ENQ-ESC",
    });

    const res = await orchestrateTask({
      capability: "website.enquiry_intake",
      tenantId: "biz_alpha",
      actorRole: "CUSTOMER",
      payload: {
        enquiryId: "enq_esc",
        customerName: "Brian Kamau",
        contactMethod: "EMAIL",
        contactValue: "brian@example.com",
        message: "I need a refund and want to speak to a manager immediately.",
      },
    });

    expect(res.ok).toBe(true);
    expect(res.outcome).toBe("ESCALATED_TO_HUMAN");
    expect(res.escalatedToHuman).toBe(true);
    expect(mockPersistFrontDeskTurn).toHaveBeenCalledWith(
      expect.objectContaining({
        escalatedToHuman: true,
        conversationStatus: "WAITING_FOR_HUMAN",
      }),
    );
  });

  it("recovers gracefully into human queue when AI Front Desk runtime fails", async () => {
    mockPrisma.customerEnquiry.findUnique.mockResolvedValueOnce({
      id: "enq_rec",
      businessId: "biz_alpha",
      reference: "JATA-ENQ-REC",
    });
    mockHandleAIFrontDeskTurnWithGraph.mockRejectedValueOnce(new Error("Upstream provider timeout"));

    const res = await orchestrateTask({
      capability: "website.enquiry_intake",
      tenantId: "biz_alpha",
      actorRole: "CUSTOMER",
      payload: {
        enquiryId: "enq_rec",
        customerName: "Grace Wanjiku",
        contactMethod: "EMAIL",
        contactValue: "grace@example.com",
        message: "Do you offer weekend checkups?",
      },
    });

    expect(res.ok).toBe(true);
    expect(res.outcome).toBe("RECOVERED_DEGRADED");
    expect(res.escalatedToHuman).toBe(true);
    expect(res.recoveryAction).toBe("AI_TURN_FAILED_QUEUED_FOR_HUMAN_REVIEW");
    expect(mockWriteAuditEvent).toHaveBeenCalledWith(
      expect.objectContaining({ action: "MASTER_ORCHESTRATION_RECOVERED" }),
    );
  });

  it("fails closed when AI Front Desk is unentitled — never fakes AI operational replies", async () => {
    mockPrisma.customerEnquiry.findUnique.mockResolvedValueOnce({
      id: "enq_unent",
      businessId: "biz_alpha",
      reference: "JATA-ENQ-UNENT",
    });
    mockGetAIFrontDeskPublication.mockResolvedValueOnce({
      entitled: false,
      publiclyOperational: false,
      state: "NOT_ENTITLED",
    });

    const res = await orchestrateTask({
      capability: "website.enquiry_intake",
      tenantId: "biz_alpha",
      actorRole: "CUSTOMER",
      payload: {
        enquiryId: "enq_unent",
        customerName: "David Ochieng",
        contactMethod: "EMAIL",
        contactValue: "david@example.com",
        message: "How much is a consultation?",
      },
    });

    expect(res.ok).toBe(true);
    expect(res.escalatedToHuman).toBe(true);
    expect((res.data as any)?.assistantReply).toBeNull();
    expect((res.data as any)?.mode).toBe("HUMAN_QUEUE_UNENTITLED");
    expect(mockHandleAIFrontDeskTurnWithGraph).not.toHaveBeenCalled();
  });

  it("routes website bookings through Master Orchestration into AI Front Desk + reminder follow-up", async () => {
    const res = await orchestrateTask({
      capability: "website.booking_intake",
      tenantId: "biz_alpha",
      actorRole: "CUSTOMER",
      payload: {
        bookingId: "book_1",
        serviceName: "Teeth Whitening",
        customerName: "Mary Njeri",
        customerPhone: "+254722111222",
        startAt: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
        depositKES: 0,
      },
    });

    expect(res.ok).toBe(true);
    expect(res.outcome).toBe("COMPLETED");
    expect(res.effects.map((e) => e.resource)).toEqual(
      expect.arrayContaining([
        "event.emitted",
        "frontdesk.booking_synced",
        "frontdesk.followup_scheduled",
      ]),
    );
  });

  it("strictly filters durable audit trace queries to the exact requested tenantId", async () => {
    mockPrisma.auditEvent.findMany.mockResolvedValueOnce([
      {
        id: "aud_1",
        createdAt: new Date("2026-12-11T10:00:00Z"),
        action: "MASTER_ORCHESTRATION_EXECUTED",
        targetType: "CustomerEnquiry",
        targetId: "enq_1",
        metadata: JSON.stringify({
          tenantId: "biz_alpha",
          capability: "website.enquiry_intake",
          sourceProduct: "website_studio",
          targetProduct: "ai_front_desk",
          outcome: "COMPLETED",
          correlationId: "corr_1",
        }),
      },
      {
        id: "aud_2_other",
        createdAt: new Date("2026-12-11T10:01:00Z"),
        action: "MASTER_ORCHESTRATION_EXECUTED",
        targetType: "CustomerEnquiry",
        targetId: "enq_other",
        metadata: JSON.stringify({
          tenantId: "biz_alpha_other",
          capability: "website.enquiry_intake",
          sourceProduct: "website_studio",
          targetProduct: "ai_front_desk",
          outcome: "COMPLETED",
        }),
      },
    ]);

    const traces = await listOrchestrationAuditRecords("biz_alpha", 20);
    expect(traces).toHaveLength(1);
    expect(traces[0].id).toBe("aud_1");
    expect(traces[0].correlationId).toBe("corr_1");
  });
});

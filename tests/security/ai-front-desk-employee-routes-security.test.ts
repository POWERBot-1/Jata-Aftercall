import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({
  getCurrentUser: vi.fn(),
  canAccessBusiness: vi.fn(),
  assertBusinessRole: vi.fn(),
  logAudit: vi.fn(),
  getAIPackageStatus: vi.fn(),
  checkAIFrontDeskLiveAccess: vi.fn(),
}));

vi.mock("@/lib/auth", () => ({
  getCurrentUser: mocks.getCurrentUser,
}));

vi.mock("@/lib/tenant", () => ({
  canAccessBusiness: mocks.canAccessBusiness,
  assertBusinessRole: mocks.assertBusinessRole,
}));

vi.mock("@/lib/audit", () => ({
  logAudit: mocks.logAudit,
}));

vi.mock("@/lib/ai-publication", () => ({
  getAIFrontDeskPublication: vi.fn().mockResolvedValue({
    livePublicActive: true,
    entitled: true,
    publicationState: "LIVE",
    operationalStatus: "ACTIVE",
  }),
}));

vi.mock("@/lib/db", () => ({
  default: {
    aIPackageEntitlement: {
      findUnique: vi.fn().mockResolvedValue({ packageKey: "AI_BUSINESS_FRONT_DESK" }),
    },
    business: {
      findUnique: vi.fn().mockResolvedValue({ name: "Savannah Roasters", phone: "+254700111222" }),
    },
  },
}));

vi.mock("@/lib/ai-entitlement", () => ({
  getAIPackageStatus: mocks.getAIPackageStatus,
  checkAIFrontDeskLiveAccess: mocks.checkAIFrontDeskLiveAccess,
}));

import { GET as agentGet, PUT as agentPut } from "@/app/api/ai/agent/route";
import { GET as convsGet } from "@/app/api/ai/conversations/route";
import { GET as handoffGet, POST as handoffPost } from "@/app/api/ai/conversations/[id]/handoff/route";
import { GET as memGet, PATCH as memPatch, DELETE as memDelete } from "@/app/api/ai/memory/route";
import { GET as fuGet, POST as fuPost } from "@/app/api/ai/followups/route";
import { GET as impGet, POST as impPost } from "@/app/api/ai/improvements/route";
import { POST as waPost } from "@/app/api/ai/channels/whatsapp/route";
import { POST as smsPost } from "@/app/api/ai/channels/sms/route";
import { POST as voicePost } from "@/app/api/ai/channels/voice/route";

function req(url: string, init?: { method?: string; body?: unknown; headers?: Record<string, string> }) {
  return new NextRequest(url, {
    method: init?.method ?? "GET",
    headers: {
      ...(init?.body !== undefined ? { "Content-Type": "application/json" } : {}),
      ...(init?.headers ?? {}),
    },
    ...(init?.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
  });
}

describe("AI Front Desk Employee Routes — Security, Tenant Isolation & Fail-Closed Gates", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getCurrentUser.mockResolvedValue(null);
    mocks.canAccessBusiness.mockResolvedValue(false);
    mocks.assertBusinessRole.mockResolvedValue({ allowed: false, role: null });
    mocks.logAudit.mockResolvedValue(undefined);
    delete process.env.FRONTDESK_WHATSAPP_WEBHOOK_SECRET;
    delete process.env.META_WHATSAPP_APP_SECRET;
    delete process.env.FRONTDESK_SMS_WEBHOOK_SECRET;
    delete process.env.MESSAGING_WEBHOOK_SECRET;
  });

  it("denies unauthenticated callers with 401 across all owner operational routes", async () => {
    const responses = await Promise.all([
      agentGet(req("http://localhost/api/ai/agent?businessId=biz_a")),
      agentPut(req("http://localhost/api/ai/agent", { method: "PUT", body: { businessId: "biz_a" } })),
      convsGet(req("http://localhost/api/ai/conversations?businessId=biz_a")),
      handoffGet(req("http://localhost/api/ai/conversations/c1/handoff?businessId=biz_a"), {
        params: Promise.resolve({ id: "c1" }),
      }),
      handoffPost(
        req("http://localhost/api/ai/conversations/c1/handoff", {
          method: "POST",
          body: { businessId: "biz_a", action: "takeover" },
        }),
        { params: Promise.resolve({ id: "c1" }) },
      ),
      memGet(req("http://localhost/api/ai/memory?businessId=biz_a")),
      memPatch(req("http://localhost/api/ai/memory", { method: "PATCH", body: { businessId: "biz_a" } })),
      memDelete(req("http://localhost/api/ai/memory?businessId=biz_a&customerKey=phone:%2B254712345678", { method: "DELETE" })),
      fuGet(req("http://localhost/api/ai/followups?businessId=biz_a")),
      fuPost(req("http://localhost/api/ai/followups", { method: "POST", body: { businessId: "biz_a" } })),
      impGet(req("http://localhost/api/ai/improvements?businessId=biz_a")),
      impPost(req("http://localhost/api/ai/improvements", { method: "POST", body: { businessId: "biz_a", action: "scan" } })),
      voicePost(req("http://localhost/api/ai/channels/voice", { method: "POST", body: { businessId: "biz_a", transcript: "Hello" } })),
    ]);

    for (const res of responses) {
      expect(res.status).toBe(401);
    }
  });

  it("denies cross-tenant callers with 403 across all owner operational routes", async () => {
    mocks.getCurrentUser.mockResolvedValue({ id: "user_b", email: "b@example.test", role: "OWNER" });
    mocks.canAccessBusiness.mockResolvedValue(false);
    mocks.assertBusinessRole.mockResolvedValue({ allowed: false, role: null });

    const responses = await Promise.all([
      agentGet(req("http://localhost/api/ai/agent?businessId=biz_a")),
      convsGet(req("http://localhost/api/ai/conversations?businessId=biz_a")),
      handoffPost(
        req("http://localhost/api/ai/conversations/c1/handoff", {
          method: "POST",
          body: { businessId: "biz_a", action: "takeover" },
        }),
        { params: Promise.resolve({ id: "c1" }) },
      ),
      memGet(req("http://localhost/api/ai/memory?businessId=biz_a")),
      fuGet(req("http://localhost/api/ai/followups?businessId=biz_a")),
      impGet(req("http://localhost/api/ai/improvements?businessId=biz_a")),
      voicePost(req("http://localhost/api/ai/channels/voice", { method: "POST", body: { businessId: "biz_a", transcript: "Hello" } })),
    ]);

    for (const res of responses) {
      expect(res.status).toBe(403);
    }
  });

  it("rejects HIGH_RISK tool grant attempts via PUT /api/ai/agent with 400", async () => {
    mocks.getCurrentUser.mockResolvedValue({ id: "user_a", email: "a@example.test", role: "OWNER" });
    mocks.canAccessBusiness.mockResolvedValue(true);
    mocks.assertBusinessRole.mockResolvedValue({ allowed: true, role: "OWNER" });

    const res = await agentPut(
      req("http://localhost/api/ai/agent", {
        method: "PUT",
        body: {
          businessId: "biz_a",
          name: "Unsafe Desk",
          instructions: "Test",
          allowedTools: ["get_product", "refund"],
          languages: ["en"],
          maxSteps: 4,
        },
      }),
    );

    expect(res.status).toBe(400);
    const json = await res.json();
    expect(String(json.error || "")).toContain("HIGH_RISK");
  });

  it("fails closed on WhatsApp and SMS webhooks when signing secret is unconfigured (503) or invalid (401)", async () => {
    const waNoSecret = await waPost(
      req("http://localhost/api/ai/channels/whatsapp", {
        method: "POST",
        body: { businessId: "biz_a", from: "+254712345678", text: "Hi" },
      }),
    );
    expect(waNoSecret.status).toBe(503);

    const smsNoSecret = await smsPost(
      req("http://localhost/api/ai/channels/sms", {
        method: "POST",
        body: { businessId: "biz_a", from: "+254712345678", text: "Hi" },
      }),
    );
    expect(smsNoSecret.status).toBe(503);

    process.env.FRONTDESK_WHATSAPP_WEBHOOK_SECRET = "super-secret-whatsapp-key-12345";
    process.env.FRONTDESK_SMS_WEBHOOK_SECRET = "super-secret-sms-key-12345";

    const waBadSig = await waPost(
      req("http://localhost/api/ai/channels/whatsapp", {
        method: "POST",
        headers: { "x-hub-signature-256": "sha256=deadbeef" },
        body: { businessId: "biz_a", from: "+254712345678", text: "Hi" },
      }),
    );
    expect(waBadSig.status).toBe(401);

    const smsBadSig = await smsPost(
      req("http://localhost/api/ai/channels/sms", {
        method: "POST",
        headers: { "x-signature": "sha256=deadbeef" },
        body: { businessId: "biz_a", from: "+254712345678", text: "Hi" },
      }),
    );
    expect(smsBadSig.status).toBe(401);
  });

  it("enforces Voice tier boundary (KES 3,999) for live voice turns on KES 499 Starter tenants", async () => {
    mocks.getCurrentUser.mockResolvedValue({ id: "user_a", email: "a@example.test", role: "OWNER" });
    mocks.canAccessBusiness.mockResolvedValue(true);
    mocks.getAIPackageStatus.mockResolvedValue({
      entitled: true,
      heldTierKey: "AI_BUSINESS_FRONT_DESK",
      heldTierPriceKES: 499,
      tier: "starter",
    });

    const res = await voicePost(
      req("http://localhost/api/ai/channels/voice", {
        method: "POST",
        body: {
          businessId: "biz_a",
          transcript: "How much is Arabica coffee?",
          preview: false,
        },
      }),
    );

    expect(res.status).toBe(402);
    const json = await res.json();
    expect(json.code).toBe("VOICE_TIER_REQUIRED");
  });
});

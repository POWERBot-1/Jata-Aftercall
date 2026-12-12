import { beforeEach, describe, expect, it, vi } from "vitest";
import { createHmac } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({
  getCurrentUser: vi.fn(),
  canAccessBusiness: vi.fn(),
  assertBusinessRole: vi.fn(),
  logAudit: vi.fn(),
  getAIPackageStatus: vi.fn(),
  checkAIFrontDeskLiveAccess: vi.fn(),
  businessFindUnique: vi.fn(),
  businessFindMany: vi.fn(),
  msgChannelFindMany: vi.fn(),
}));

vi.mock("@/lib/auth", () => ({
  getCurrentUser: mocks.getCurrentUser,
  getSession: mocks.getCurrentUser,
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
    publiclyOperational: true,
    entitled: true,
    state: "LIVE",
    publicationState: "LIVE",
    operationalStatus: "ACTIVE",
  }),
  authorizeAIFrontDeskOperation: vi.fn().mockResolvedValue({
    allowed: true,
    code: "OK",
  }),
}));

vi.mock("@/lib/db", () => ({
  default: {
    aIPackageEntitlement: {
      findUnique: vi.fn().mockResolvedValue({ packageKey: "AI_BUSINESS_FRONT_DESK" }),
    },
    business: {
      findUnique: mocks.businessFindUnique,
      findMany: mocks.businessFindMany,
    },
    msgChannelConnection: {
      findMany: mocks.msgChannelFindMany,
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
import { GET as dashGet } from "@/app/api/ai/dashboard/route";
import { GET as memGet, PATCH as memPatch, DELETE as memDelete } from "@/app/api/ai/memory/route";
import { GET as fuGet, POST as fuPost } from "@/app/api/ai/followups/route";
import { GET as impGet, POST as impPost } from "@/app/api/ai/improvements/route";
import { DELETE as privacyDelete } from "@/app/api/ai/privacy/route";
import { GET as orchestrationGet } from "@/app/api/orchestration/route";
import { POST as waPost } from "@/app/api/ai/channels/whatsapp/route";
import { POST as smsPost } from "@/app/api/ai/channels/sms/route";
import { POST as voicePost } from "@/app/api/ai/channels/voice/route";
import { resolveWhatsAppTenantBinding } from "@/lib/frontdesk-channels/adapters";

function req(url: string, init?: { method?: string; body?: unknown; rawBody?: string; headers?: Record<string, string> }) {
  const bodyStr = init?.rawBody !== undefined ? init.rawBody : init?.body !== undefined ? JSON.stringify(init.body) : undefined;
  return new NextRequest(url, {
    method: init?.method ?? "GET",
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

describe("AI Front Desk Employee Routes — Security, Tenant Isolation & Fail-Closed Gates", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getCurrentUser.mockResolvedValue(null);
    mocks.canAccessBusiness.mockResolvedValue(false);
    mocks.assertBusinessRole.mockResolvedValue({ allowed: false, role: null });
    mocks.logAudit.mockResolvedValue(undefined);
    mocks.businessFindUnique.mockResolvedValue({ id: "biz_a", name: "Savannah Roasters", phone: "+254700111222", whatsapp: "+254700111222" });
    mocks.businessFindMany.mockResolvedValue([]);
    mocks.msgChannelFindMany.mockResolvedValue([]);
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

  it("enforces Voice tier boundary (KES 3,999) for live voice turns on KES 499 Starter tenants and audits denial without PII", async () => {
    mocks.getCurrentUser.mockResolvedValue({ id: "user_a", email: "a@example.test", role: "OWNER" });
    mocks.canAccessBusiness.mockResolvedValue(true);
    mocks.assertBusinessRole.mockResolvedValue({ allowed: true, role: "OWNER" });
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
          transcript: "How much is Arabica coffee? My phone is +254799888777",
          preview: false,
        },
      }),
    );

    expect(res.status).toBe(402);
    const json = await res.json();
    expect(json.code).toBe("VOICE_TIER_REQUIRED");
    expect(mocks.logAudit).toHaveBeenCalledWith(
      expect.objectContaining({
        actorId: "user_a",
        action: "AI_VOICE_TURN_DENIED",
        targetType: "FRONTDESK_VOICE_CHANNEL",
        metadata: expect.objectContaining({
          businessId: "biz_a",
          code: "VOICE_TIER_REQUIRED",
          preview: false,
          statusCode: 402,
        }),
      }),
    );
    expect(JSON.stringify(mocks.logAudit.mock.calls)).not.toContain("+254799888777");
    expect(JSON.stringify(mocks.logAudit.mock.calls)).not.toContain("Arabica coffee");
  });

  it("R-05: denies low-privilege business members on POST /api/ai/channels/voice with 403 and rejects malformed JSON with 400", async () => {
    mocks.getCurrentUser.mockResolvedValue({ id: "user_staff", email: "staff@example.test", role: "STAFF" });
    mocks.canAccessBusiness.mockResolvedValue(true);
    mocks.assertBusinessRole.mockResolvedValue({ allowed: false, role: "STAFF" });

    const denied = await voicePost(
      req("http://localhost/api/ai/channels/voice", {
        method: "POST",
        body: { businessId: "biz_a", transcript: "Hello", preview: true },
      }),
    );
    expect(denied.status).toBe(403);
    expect(mocks.assertBusinessRole).toHaveBeenCalledWith({
      userId: "user_staff",
      businessId: "biz_a",
      action: "manage_settings",
      userRole: "STAFF",
    });
    expect(mocks.logAudit).toHaveBeenCalledWith(
      expect.objectContaining({
        actorId: "user_staff",
        action: "AI_VOICE_TURN_DENIED",
        targetType: "FRONTDESK_VOICE_CHANNEL",
        metadata: expect.objectContaining({
          businessId: "biz_a",
          code: "FORBIDDEN",
          statusCode: 403,
        }),
      }),
    );

    const malformed = await voicePost(
      req("http://localhost/api/ai/channels/voice", {
        method: "POST",
        rawBody: "{bad-json",
      }),
    );
    expect(malformed.status).toBe(400);
  });

  it("R-07: returns controlled 400 on DELETE /api/ai/privacy for malformed or non-object JSON", async () => {
    mocks.getCurrentUser.mockResolvedValue({ id: "user_a", email: "a@example.test", role: "OWNER" });

    const malformedRes = await privacyDelete(
      req("http://localhost/api/ai/privacy", {
        method: "DELETE",
        rawBody: "{not valid json",
      }),
    );
    expect(malformedRes.status).toBe(400);
    const malformedJson = await malformedRes.json();
    expect(String(malformedJson.error || "")).toMatch(/invalid json/i);

    const arrayRes = await privacyDelete(
      req("http://localhost/api/ai/privacy", {
        method: "DELETE",
        rawBody: '["biz_a"]',
      }),
    );
    expect(arrayRes.status).toBe(400);

    const nullRes = await privacyDelete(
      req("http://localhost/api/ai/privacy", {
        method: "DELETE",
        rawBody: "null",
      }),
    );
    expect(nullRes.status).toBe(400);
  });

  it("R-04: resolves WhatsApp tenant strictly by exact unique binding and rejects trailing-digit collisions, ambiguous mappings, and mismatches", async () => {
    // 1. Exact MsgChannelConnection phoneNumberId binding succeeds
    mocks.msgChannelFindMany.mockResolvedValueOnce([
      {
        businessId: "biz_a",
        status: "CONNECTED",
        configJson: JSON.stringify({ phoneNumberId: "pn_1001" }),
      },
    ]);
    const byChannel = await resolveWhatsAppTenantBinding({ phoneNumberId: "pn_1001" });
    expect(byChannel).toEqual({
      ok: true,
      businessId: "biz_a",
      resolvedVia: "phone_number_id",
    });

    // 2. Ambiguous MsgChannelConnection (2 tenants share same phoneNumberId) fails closed with 409
    mocks.msgChannelFindMany.mockResolvedValueOnce([
      { businessId: "biz_a", status: "CONNECTED", configJson: JSON.stringify({ phoneNumberId: "pn_dup" }) },
      { businessId: "biz_b", status: "CONNECTED", configJson: JSON.stringify({ phoneNumberId: "pn_dup" }) },
    ]);
    const dupChannel = await resolveWhatsAppTenantBinding({ phoneNumberId: "pn_dup" });
    expect(dupChannel.ok).toBe(false);
    if ("statusCode" in dupChannel) {
      expect(dupChannel.statusCode).toBe(409);
      expect(dupChannel.code).toBe("AMBIGUOUS_CHANNEL_TENANT_MAPPING");
    }

    // 3. Exact normalized E.164 Business.whatsapp match succeeds, while trailing-9-digit foreign collision fails with 404
    mocks.businessFindMany.mockResolvedValueOnce([
      { id: "biz_a", whatsapp: "0712 345 678" },
      { id: "biz_tz", whatsapp: "+255712345678" },
    ]);
    const exactE164 = await resolveWhatsAppTenantBinding({ recipientPhone: "+254712345678" });
    expect(exactE164).toEqual({
      ok: true,
      businessId: "biz_a",
      resolvedVia: "exact_whatsapp_e164",
    });

    mocks.businessFindMany.mockResolvedValueOnce([
      { id: "biz_a", whatsapp: "+254712345678" },
    ]);
    const foreignCollision = await resolveWhatsAppTenantBinding({ recipientPhone: "+255712345678" });
    expect(foreignCollision.ok).toBe(false);
    if ("statusCode" in foreignCollision) {
      expect(foreignCollision.statusCode).toBe(404);
      expect(foreignCollision.code).toBe("CHANNEL_TENANT_UNBOUND");
    }

    // 4. Ambiguous Business.whatsapp (two tenants hold same normalized E.164) fails closed with 409
    mocks.businessFindMany.mockResolvedValueOnce([
      { id: "biz_a", whatsapp: "+254712345678" },
      { id: "biz_b", whatsapp: "0712345678" },
    ]);
    const dupWhatsapp = await resolveWhatsAppTenantBinding({ recipientPhone: "+254712345678" });
    expect(dupWhatsapp.ok).toBe(false);
    if ("statusCode" in dupWhatsapp) {
      expect(dupWhatsapp.statusCode).toBe(409);
      expect(dupWhatsapp.code).toBe("AMBIGUOUS_CHANNEL_TENANT_MAPPING");
    }

    // 5. Explicit businessId disagreeing with verified channel binding fails closed with 403
    mocks.msgChannelFindMany.mockResolvedValueOnce([
      { businessId: "biz_a", status: "CONNECTED", configJson: JSON.stringify({ phoneNumberId: "pn_1001" }) },
    ]);
    const mismatch = await resolveWhatsAppTenantBinding({
      phoneNumberId: "pn_1001",
      explicitBusinessId: "biz_other",
    });
    expect(mismatch.ok).toBe(false);
    if ("statusCode" in mismatch) {
      expect(mismatch.statusCode).toBe(403);
      expect(mismatch.code).toBe("CHANNEL_TENANT_MISMATCH");
    }

    // 6. Webhook route rejects mixed-channel batches and ambiguous bindings with 409
    process.env.FRONTDESK_WHATSAPP_WEBHOOK_SECRET = "super-secret-whatsapp-key-12345";
    const mixedPayload = JSON.stringify({
      object: "whatsapp_business_account",
      entry: [
        {
          changes: [
            {
              value: {
                metadata: { phone_number_id: "pn_a", display_phone_number: "+254711000001" },
                messages: [{ id: "m1", from: "+254799000001", type: "text", text: { body: "Hi" } }],
              },
            },
            {
              value: {
                metadata: { phone_number_id: "pn_b", display_phone_number: "+254711000002" },
                messages: [{ id: "m2", from: "+254799000002", type: "text", text: { body: "Hello" } }],
              },
            },
          ],
        },
      ],
    });
    const mixedRes = await waPost(
      req("http://localhost/api/ai/channels/whatsapp", {
        method: "POST",
        rawBody: mixedPayload,
        headers: { "x-hub-signature-256": signHmac(mixedPayload, process.env.FRONTDESK_WHATSAPP_WEBHOOK_SECRET) },
      }),
    );
    expect(mixedRes.status).toBe(409);
    const mixedJson = await mixedRes.json();
    expect(mixedJson.code).toBe("AMBIGUOUS_CHANNEL_TENANT_MAPPING");
  });

  it("R-06: returns safe generic 500 errors without leaking internal diagnostics on all 10 remediated authenticated routes", async () => {
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    mocks.getCurrentUser.mockResolvedValue({ id: "user_a", email: "a@example.test", role: "OWNER" });
    const internalBoom = new Error(
      "PrismaClientKnownRequestError: postgres://secret:pass@db.internal:5432/jata P2021 table missing",
    );
    mocks.canAccessBusiness.mockRejectedValue(internalBoom);
    mocks.assertBusinessRole.mockRejectedValue(internalBoom);

    const calls = await Promise.all([
      agentGet(req("http://localhost/api/ai/agent?businessId=biz_a")),
      convsGet(req("http://localhost/api/ai/conversations?businessId=biz_a")),
      handoffGet(req("http://localhost/api/ai/conversations/c1/handoff?businessId=biz_a"), {
        params: Promise.resolve({ id: "c1" }),
      }),
      dashGet(req("http://localhost/api/ai/dashboard?businessId=biz_a")),
      fuGet(req("http://localhost/api/ai/followups?businessId=biz_a")),
      impGet(req("http://localhost/api/ai/improvements?businessId=biz_a")),
      memGet(req("http://localhost/api/ai/memory?businessId=biz_a")),
      privacyDelete(
        req("http://localhost/api/ai/privacy", {
          method: "DELETE",
          body: { businessId: "biz_a", customerPhone: "+254712345678" },
        }),
      ),
      voicePost(
        req("http://localhost/api/ai/channels/voice", {
          method: "POST",
          body: { businessId: "biz_a", transcript: "Hello", preview: true },
        }),
      ),
    ]);

    for (const r of calls) {
      expect(r.status).toBe(500);
      const text = JSON.stringify(await r.json());
      expect(text).not.toMatch(/postgres:\/\/|PrismaClient|P2021|db\.internal|secret:pass/i);
    }

    // Orchestration GET: allow canAccessBusiness, force internal failure inside getSharedOrchestrationContext
    mocks.canAccessBusiness.mockResolvedValueOnce(true);
    mocks.businessFindUnique.mockRejectedValueOnce(internalBoom);
    const orchRes = await orchestrationGet(req("http://localhost/api/orchestration?businessId=biz_a"));
    expect(orchRes.status).toBe(500);
    expect(JSON.stringify(await orchRes.json())).not.toMatch(
      /postgres:\/\/|PrismaClient|P2021|db\.internal|secret:pass/i,
    );

    expect(errSpy).toHaveBeenCalled();
    errSpy.mockRestore();
  });

  it("R-02: website-studio-2-0.yml removes deleted paths, covers OpenPage & Master Orchestration triggers, and keeps browser qualification enabled", () => {
    const workflow = readFileSync(".github/workflows/website-studio-2-0.yml", "utf8");

    // Deleted legacy paths must not remain in workflow triggers
    expect(workflow).not.toContain("scripts/browser/website-studio-openpage.check.mjs");
    expect(workflow).not.toContain("app/dev/website-studio-preview");

    // Authenticated browser qualification must stay enabled
    expect(workflow).toContain("STUDIO_BROWSER_TEST_WRITE=1 npm run test:browser:studio-authenticated");

    // Extract ALL path globs from pull_request.paths block (even across comments)
    const pathsBlockMatch = workflow.match(/paths:\s*\n([\s\S]*?)\n\s*workflow_dispatch:/);
    expect(pathsBlockMatch).not.toBeNull();
    const patterns = Array.from(pathsBlockMatch![1].matchAll(/^\s*-\s+"([^"]+)"/gm)).map((m) => m[1]);
    expect(patterns.length).toBeGreaterThanOrEqual(35);

    for (const pattern of patterns) {
      if (!pattern.includes("*")) {
        expect(existsSync(pattern), `workflow literal path must exist: ${pattern}`).toBe(true);
      }
    }

    // Minimal GitHub Actions glob matcher (supports ** and * without double-replacing *)
    const matchesGlob = (filePath: string, glob: string): boolean => {
      const escaped = glob
        .replace(/[.+^${}()|[\]\\]/g, "\\$&")
        .replace(/\*\*\//g, "__GLOBSTAR_SLASH__")
        .replace(/\*\*/g, "__GLOBSTAR__")
        .replace(/\*/g, "[^/]*")
        .replace(/__GLOBSTAR_SLASH__/g, "(?:.*/)?")
        .replace(/__GLOBSTAR__/g, ".*");
      return new RegExp(`^${escaped}$`).test(filePath);
    };
    const triggersWorkflow = (filePath: string) => patterns.some((p) => matchesGlob(filePath, p));

    // Representative changed paths across OpenPage, Studio, Storefront, Orchestration, and Prisma must trigger CI
    const representativePaths = [
      "vendor/openpage/packages/core/src/index.ts",
      "lib/openpage/native-builder.ts",
      "components/studio/openpage/OpenPagePaymentsPanel.tsx",
      "app/api/studio/openpage/publish/route.ts",
      "app/dashboard/studio/page.tsx",
      "app/b/[slug]/[...sitePath]/page.tsx",
      "lib/orchestration/masterOrchestrator.ts",
      "app/api/orchestration/route.ts",
      "prisma/schema.prisma",
      "scripts/browser/studio-authenticated.check.mjs",
      "tests/unit/website-studio-openpage-inheritance.test.ts",
      "tests/unit/master-orchestration-assimilation.test.ts",
    ];
    for (const changed of representativePaths) {
      expect(triggersWorkflow(changed), `expected workflow trigger match for ${changed}`).toBe(true);
    }

    // Unrelated docs change should not needlessly trigger Website Studio workflow
    expect(triggersWorkflow("README.md")).toBe(false);
  });
});

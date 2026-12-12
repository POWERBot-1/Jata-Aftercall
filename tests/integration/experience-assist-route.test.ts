/**
 * /api/studio/ai/assist — copy suggestions scoped to the authorised business.
 *
 * Proves: authentication and tenant authorisation run before any lookup; inline image
 * payloads and commercial price/stock fields are refused; DB lookup errors degrade safely;
 * and the route never writes to customer data.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  session: { userId: "owner-a", role: "CUSTOMER" } as any,
  guard: { ok: true } as { ok: boolean; status?: number; error?: string },
  business: { name: "Mama Njeri Kitchen", category: "food" } as any,
  businessError: false,
  businessFindArgs: [] as any[],
  writes: [] as any[],
  copyCalls: [] as any[],
}));

vi.mock("@/lib/auth", () => ({ getSession: vi.fn(async () => mocks.session) }));
vi.mock("@/lib/experience/ensure-default-website", () => ({
  guardStudioWebsiteMutation: vi.fn(async () => mocks.guard),
}));
vi.mock("@/lib/db", () => ({
  default: {
    business: {
      findUnique: vi.fn(async (args: any) => {
        mocks.businessFindArgs.push(args);
        if (mocks.businessError) throw new Error("db unavailable");
        return mocks.business;
      }),
      update: vi.fn(async (args: any) => {
        mocks.writes.push(args);
        return {};
      }),
    },
  },
}));
vi.mock("@/lib/ai/copyLab", () => ({
  writeStudioCopy: vi.fn(async (request: any) => {
    mocks.copyCalls.push(request);
    return {
      kind: request.kind,
      label: "Description",
      suggestions: [{ id: "s1", text: "Freshly prepared dishes in Westlands." }],
      requiresApproval: true,
      deterministic: true,
      provider: { key: "jata-local", label: "JATA" },
      rejected: 0,
      note: "",
    };
  }),
}));

import { POST } from "@/app/api/studio/ai/assist/route";

function request(body: unknown) {
  return new Request("http://localhost/api/studio/ai/assist", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

const ask = (businessId: string, extra: Record<string, unknown> = {}) => ({
  businessId,
  kind: "PRODUCT_DESCRIPTION",
  ...extra,
});

describe("POST /api/studio/ai/assist — tenant-scoped read-only copy suggestions", () => {
  beforeEach(() => {
    mocks.session = { userId: "owner-a", role: "CUSTOMER" };
    mocks.guard = { ok: true };
    mocks.business = { name: "Mama Njeri Kitchen", category: "food" };
    mocks.businessError = false;
    mocks.businessFindArgs = [];
    mocks.writes = [];
    mocks.copyCalls = [];
  });

  it("rejects an unauthenticated request before reading any tenant data", async () => {
    mocks.session = null;
    const res = await POST(request(ask("biz-a")));
    expect(res.status).toBe(401);
    expect(mocks.businessFindArgs).toHaveLength(0);
    expect(mocks.copyCalls).toHaveLength(0);
  });

  it("rejects cross-tenant access before reading any business data", async () => {
    mocks.guard = { ok: false, status: 403, error: "No access" };
    const res = await POST(request(ask("biz-someone-else")));
    expect(res.status).toBe(403);
    expect(mocks.businessFindArgs).toHaveLength(0);
    expect(mocks.copyCalls).toHaveLength(0);
  });

  it("rejects an inline image hidden in copy notes", async () => {
    const res = await POST(request(ask("biz-a", { notes: "Ref data:image/png;base64,iVBORw0KGgo=" })));
    expect(res.status).toBe(503);
    expect(await res.json()).toMatchObject({ code: "inline_media_persistence_disabled" });
    expect(mocks.businessFindArgs).toHaveLength(0);
    expect(mocks.writes).toHaveLength(0);
  });

  it("refuses commercial data (prices, stock) before reading business context", async () => {
    const res = await POST(request(ask("biz-a", { price: 1200 })));
    expect(res.status).toBe(400);
    expect(mocks.businessFindArgs).toHaveLength(0);
    expect(mocks.copyCalls).toHaveLength(0);
  });

  it("returns suggestions scoped to the authorised business and writes nothing", async () => {
    const res = await POST(request(ask("biz-a", { name: "Nyama Choma" })));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.requiresApproval).toBe(true);
    expect(body.suggestions).toHaveLength(1);
    expect(mocks.businessFindArgs).toEqual([expect.objectContaining({ where: { id: "biz-a" } })]);
    expect(mocks.writes).toHaveLength(0);
  });

  it("degrades safely if business lookup errors and still writes nothing", async () => {
    mocks.businessError = true;
    const res = await POST(request(ask("biz-a")));
    expect(res.status).toBe(200);
    expect(mocks.writes).toHaveLength(0);
  });
});

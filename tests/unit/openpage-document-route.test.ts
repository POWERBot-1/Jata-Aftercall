import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getSession: vi.fn(),
  assertStudioWebsiteAccess: vi.fn(),
  getInteractiveEntitlement: vi.fn(),
  resolveLegacySiteAsOpenPageConfig: vi.fn(),
  websiteFindUnique: vi.fn(),
  documentFindUnique: vi.fn(),
  transaction: vi.fn(),
  txDocumentFindUnique: vi.fn(),
  documentCreate: vi.fn(),
  documentUpdateMany: vi.fn(),
  revisionCreate: vi.fn(),
}));

vi.mock("@/lib/auth", () => ({ getSession: mocks.getSession }));
vi.mock("@/lib/experience/tenant", () => ({
  assertStudioWebsiteAccess: mocks.assertStudioWebsiteAccess,
}));
vi.mock("@/lib/experience/entitlement", () => ({
  getInteractiveEntitlement: mocks.getInteractiveEntitlement,
}));
vi.mock("@/lib/openpage/migrate-legacy", () => ({
  resolveLegacySiteAsOpenPageConfig: mocks.resolveLegacySiteAsOpenPageConfig,
}));
vi.mock("@/lib/db", () => ({
  default: {
    studioWebsite: { findUnique: mocks.websiteFindUnique },
    openPageSiteDocument: { findUnique: mocks.documentFindUnique },
    $transaction: mocks.transaction,
  },
}));

import { GET, PUT } from "@/app/api/studio/openpage/document/route";

const session = { userId: "owner-1", role: "BUSINESS" };
const access = {
  websiteId: "site-1",
  businessId: "business-1",
  slug: "default",
  name: "Nyumbani Kitchen",
};
const config = {
  name: "Nyumbani Kitchen",
  blocks: [{ id: "hero-1", type: "hero", variant: "centered", props: { title: "Karibu" } }],
};

function getRequest() {
  return new Request("http://localhost/api/studio/openpage/document?websiteId=site-1");
}

function putRequest(body: Record<string, unknown>) {
  return new Request("http://localhost/api/studio/openpage/document", {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

function transactionWith(txFindResult: unknown) {
  mocks.txDocumentFindUnique.mockResolvedValue(txFindResult);
  mocks.transaction.mockImplementation((callback: (tx: unknown) => Promise<unknown>) => callback({
    openPageSiteDocument: {
      findUnique: mocks.txDocumentFindUnique,
      create: mocks.documentCreate,
      updateMany: mocks.documentUpdateMany,
    },
    openPageSiteRevision: { create: mocks.revisionCreate },
  }));
}

describe("OpenPage native document API", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getSession.mockResolvedValue(session);
    mocks.assertStudioWebsiteAccess.mockResolvedValue(access);
    mocks.getInteractiveEntitlement.mockResolvedValue({ entitled: true, reason: "Active" });
    mocks.resolveLegacySiteAsOpenPageConfig.mockResolvedValue(null);
    mocks.websiteFindUnique.mockResolvedValue({ status: "DRAFT" });
    mocks.documentFindUnique.mockResolvedValue(null);
    mocks.documentCreate.mockResolvedValue({ draftVersion: 1 });
    mocks.documentUpdateMany.mockResolvedValue({ count: 1 });
    mocks.revisionCreate.mockResolvedValue({ id: "revision-1" });
  });

  it("requires an authenticated session before reading a website document", async () => {
    mocks.getSession.mockResolvedValue(null);
    const response = await GET(getRequest());
    expect(response.status).toBe(401);
    expect(mocks.assertStudioWebsiteAccess).not.toHaveBeenCalled();
  });

  it("reads only the tenant-authorized website and parses immutable history", async () => {
    mocks.documentFindUnique.mockResolvedValue({
      draftJson: JSON.stringify(config),
      draftVersion: 3,
      publishedVersion: 1,
      publishedAt: new Date("2026-12-01T00:00:00.000Z"),
      updatedAt: new Date("2026-12-02T00:00:00.000Z"),
      revisions: [{ draftVersion: 3, snapshotJson: JSON.stringify(config), source: "EDIT", createdById: "owner-1", createdAt: new Date("2026-12-02T00:00:00.000Z") }],
      publications: [{ version: 1, draftVersion: 2, snapshotJson: JSON.stringify(config), note: "Initial", publishedById: "owner-1", publishedAt: new Date("2026-12-01T00:00:00.000Z") }],
    });
    const response = await GET(getRequest());
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.website).toMatchObject({ id: "site-1", businessId: "business-1", status: "DRAFT" });
    expect(body.document).toMatchObject({ config, draftVersion: 3, publishedVersion: 1 });
    expect(body.document.revisions[0].config).toEqual(config);
    expect(body.document.publications[0].config).toEqual(config);
    expect(mocks.assertStudioWebsiteAccess).toHaveBeenCalledWith("site-1", session, "read");
  });

  it("denies cross-tenant document reads without querying the document", async () => {
    mocks.assertStudioWebsiteAccess.mockRejectedValue(Object.assign(new Error("forbidden"), { status: 403 }));
    const response = await GET(getRequest());
    expect(response.status).toBe(403);
    expect(mocks.documentFindUnique).not.toHaveBeenCalled();
  });

  it("creates the first draft and its immutable revision atomically", async () => {
    transactionWith(null);
    const response = await PUT(putRequest({ websiteId: "site-1", expectedDraftVersion: 0, config }));
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ saved: true, websiteId: "site-1", draftVersion: 1, config });
    expect(mocks.documentCreate).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        websiteId: "site-1",
        draftJson: JSON.stringify(config),
        draftVersion: 1,
        revisions: { create: expect.objectContaining({ draftVersion: 1, source: "EDIT", createdById: "owner-1" }) },
      }),
    }));
    expect(mocks.revisionCreate).not.toHaveBeenCalled();
  });

  it("rejects a stale draft version without writing a new revision", async () => {
    transactionWith({ draftVersion: 4 });
    const response = await PUT(putRequest({ websiteId: "site-1", expectedDraftVersion: 3, config }));
    expect(response.status).toBe(409);
    expect(mocks.documentUpdateMany).not.toHaveBeenCalled();
    expect(mocks.revisionCreate).not.toHaveBeenCalled();
  });

  it("uses compare-and-swap and appends a revision for a successful update", async () => {
    transactionWith({ draftVersion: 4 });
    const response = await PUT(putRequest({ websiteId: "site-1", expectedDraftVersion: 4, config }));
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ saved: true, draftVersion: 5 });
    expect(mocks.documentUpdateMany).toHaveBeenCalledWith({
      where: { websiteId: "site-1", draftVersion: 4 },
      data: { draftJson: JSON.stringify(config), draftVersion: 5 },
    });
    expect(mocks.revisionCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({ websiteId: "site-1", draftVersion: 5, snapshotJson: JSON.stringify(config), source: "EDIT", createdById: "owner-1" }),
    });
  });

  it("allows authenticated authorized owners to save private drafts BEFORE payment (preview-before-payment)", async () => {
    mocks.getInteractiveEntitlement.mockResolvedValue({ entitled: false, reason: "Activate Website Studio." });
    transactionWith(null);
    const response = await PUT(putRequest({ websiteId: "site-1", expectedDraftVersion: 0, config }));
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ saved: true, websiteId: "site-1", draftVersion: 1 });
    expect(mocks.transaction).toHaveBeenCalled();
  });

  it("rejects inline image payloads rather than persisting base64 media", async () => {
    const response = await PUT(putRequest({
      websiteId: "site-1",
      expectedDraftVersion: 0,
      config: { ...config, blocks: [{ ...config.blocks[0], props: { image: "data:image/png;base64,AAAA" } }] },
    }));
    expect(response.status).toBe(422);
    expect(mocks.assertStudioWebsiteAccess).not.toHaveBeenCalled();
    expect(mocks.transaction).not.toHaveBeenCalled();
  });

  it("performs ZERO database writes on GET and returns read-only legacy fallback cleanly when unmigrated", async () => {
    mocks.documentFindUnique.mockResolvedValue(null);
    mocks.resolveLegacySiteAsOpenPageConfig.mockResolvedValue({
      config,
      isPreview: true,
      publishedVersion: 1,
    });
    const response = await GET(getRequest());
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.document).toMatchObject({
      config,
      draftVersion: 0,
      publishedVersion: 1,
      revisions: [],
      publications: [],
    });
    expect(mocks.transaction).not.toHaveBeenCalled();
    expect(mocks.documentCreate).not.toHaveBeenCalled();
    expect(mocks.documentUpdateMany).not.toHaveBeenCalled();
    expect(mocks.revisionCreate).not.toHaveBeenCalled();
  });
});

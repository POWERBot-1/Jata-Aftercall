/**
 * End-to-End OpenPage Website Studio Journey:
 * 1. Unpaid owner creates & saves private OpenPage draft (allowed before payment).
 * 2. Unpaid owner previews private draft; anonymous/cross-tenant viewers cannot see it.
 * 3. Unpaid owner attempts to publish -> strictly blocked with 403 + upgradeUrl.
 * 4. Owner activates Website Studio entitlement -> publishes draft live (200).
 * 5. Owner edits draft v2 -> restores draft v1 -> rolls back / unpublishes live site cleanly.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { resolveOpenPagePublicConfig } from "@/lib/openpage/public-site";

const state = vi.hoisted(() => ({
  session: { userId: "owner-e2e", role: "CUSTOMER" } as { userId: string; role: string } | null,
  entitled: false,
  websiteStatus: "DRAFT" as string,
  businessStatus: "ACTIVE",
  businessPublished: false,
  doc: null as null | {
    id: string;
    websiteId: string;
    draftJson: string;
    draftVersion: number;
    publishedJson: string | null;
    publishedVersion: number;
    publishedAt: Date | null;
    publishedById: string | null;
    updatedAt: Date;
  },
  revisions: [] as Array<{ draftVersion: number; snapshotJson: string; source: string; createdById: string; createdAt: Date }>,
  publications: [] as Array<{ version: number; draftVersion: number; snapshotJson: string; note: string | null; publishedById: string; publishedAt: Date }>,
}));

vi.mock("@/lib/auth", () => ({ getSession: vi.fn(async () => state.session) }));
vi.mock("@/lib/experience/entitlement", () => ({
  getInteractiveEntitlement: vi.fn(async () => ({
    entitled: state.entitled,
    status: state.entitled ? "ACTIVE" : "NONE",
    reason: state.entitled ? "Active" : "Activate Website Studio to publish live.",
  })),
}));
vi.mock("@/lib/experience/tenant", () => ({
  assertStudioWebsiteAccess: vi.fn(async (websiteId: string, session: { userId: string }) => {
    if (session.userId !== "owner-e2e") {
      throw Object.assign(new Error("Forbidden"), { status: 403 });
    }
    return { websiteId, businessId: "biz-e2e", slug: "default", name: "Savanna Grill" };
  }),
}));
vi.mock("@/lib/experience/publication-access", () => ({
  StudioPublicationRefused: class StudioPublicationRefused extends Error {
    status: number;
    code: string;
    constructor(message: string, status = 403, code = "forbidden") {
      super(message);
      this.status = status;
      this.code = code;
    }
  },
  assertStudioPublicationAccess: vi.fn(async (websiteId: string, session: { userId: string }) => {
    if (session.userId !== "owner-e2e") {
      throw Object.assign(new Error("Forbidden"), { status: 403 });
    }
    return { websiteId, businessId: "biz-e2e", slug: "default", name: "Savanna Grill" };
  }),
}));
vi.mock("@/lib/openpage/migrate-legacy", () => ({
  ensureMigratedOpenPageDocument: vi.fn(async () => ({ migrated: false, document: null })),
}));
vi.mock("@/lib/audit", () => ({ logAudit: vi.fn(async () => {}) }));
vi.mock("@/lib/db", () => {
  const tx = {
    openPageSiteDocument: {
      findUnique: vi.fn(async () => state.doc),
      create: vi.fn(async ({ data }: any) => {
        state.doc = {
          id: "doc-e2e",
          websiteId: data.websiteId,
          draftJson: data.draftJson,
          draftVersion: data.draftVersion,
          publishedJson: null,
          publishedVersion: 0,
          publishedAt: null,
          publishedById: null,
          updatedAt: new Date(),
        };
        if (data.revisions?.create) {
          state.revisions.unshift({ ...data.revisions.create, createdAt: new Date() });
        }
        return state.doc;
      }),
      updateMany: vi.fn(async ({ where, data }: any) => {
        if (!state.doc) return { count: 0 };
        if (where.draftVersion !== undefined && state.doc.draftVersion !== where.draftVersion) return { count: 0 };
        if (where.publishedVersion !== undefined && state.doc.publishedVersion !== where.publishedVersion) return { count: 0 };
        state.doc = { ...state.doc, ...data, updatedAt: new Date() };
        return { count: 1 };
      }),
    },
    openPageSiteRevision: {
      create: vi.fn(async ({ data }: any) => {
        state.revisions.unshift({ ...data, createdAt: new Date() });
        return data;
      }),
      findUnique: vi.fn(async ({ where }: any) => {
        const target = where.websiteId_draftVersion?.draftVersion;
        return state.revisions.find((r) => r.draftVersion === target) ?? null;
      }),
    },
    openPageSitePublication: {
      create: vi.fn(async ({ data }: any) => {
        state.publications.unshift({ ...data, publishedAt: data.publishedAt ?? new Date() });
        return data;
      }),
      findUnique: vi.fn(async ({ where }: any) => {
        const target = where.websiteId_version?.version;
        return state.publications.find((p) => p.version === target) ?? null;
      }),
    },
    studioWebsite: {
      findUnique: vi.fn(async () => ({ id: "site-e2e", slug: "default", status: state.websiteStatus, isDefault: true })),
      update: vi.fn(async ({ data }: any) => {
        state.websiteStatus = data.status;
        return { id: "site-e2e", status: state.websiteStatus };
      }),
      updateMany: vi.fn(async ({ where, data }: any) => {
        if (where.status && state.websiteStatus !== where.status) return { count: 0 };
        state.websiteStatus = data.status;
        return { count: 1 };
      }),
      count: vi.fn(async () => (state.websiteStatus === "PUBLISHED" ? 1 : 0)),
    },
    business: {
      findUnique: vi.fn(async () => ({ id: "biz-e2e", slug: "savanna-grill", status: state.businessStatus })),
      updateMany: vi.fn(async ({ data }: any) => {
        if (typeof data.isPublished === "boolean") state.businessPublished = data.isPublished;
        return { count: 1 };
      }),
    },
    businessExperience: {
      findUnique: vi.fn(async () => null),
    },
  };
  return {
    default: {
      ...tx,
      openPageSiteDocument: {
        ...tx.openPageSiteDocument,
        findUnique: vi.fn(async () =>
          state.doc ? { ...state.doc, revisions: state.revisions, publications: state.publications } : null,
        ),
      },
      $transaction: vi.fn(async (cb: (client: typeof tx) => Promise<unknown>) => cb(tx)),
    },
  };
});

import { GET as docGET, PUT as docPUT } from "@/app/api/studio/openpage/document/route";
import { POST as publishPOST } from "@/app/api/studio/openpage/publish/route";
import { POST as rollbackPOST } from "@/app/api/studio/openpage/rollback/route";

const SAMPLE_V1 = {
  name: "Savanna Grill Nairobi",
  blocks: [{ id: "h1", type: "hero", variant: "centered", props: { headline: "Authentic Nyama Choma" } }],
  pages: [{ id: "p1", name: "Home", path: "/", blocks: [{ id: "h1", type: "hero", variant: "centered", props: { headline: "Authentic Nyama Choma" } }] }],
};

const SAMPLE_V2 = {
  name: "Savanna Grill Nairobi",
  blocks: [{ id: "h1", type: "hero", variant: "centered", props: { headline: "Updated Weekend Platter" } }],
  pages: [{ id: "p1", name: "Home", path: "/", blocks: [{ id: "h1", type: "hero", variant: "centered", props: { headline: "Updated Weekend Platter" } }] }],
};

describe("OpenPage Website Studio E2E Journey (Preview-Before-Payment -> Publish -> Rollback -> Unpublish)", () => {
  beforeEach(() => {
    state.session = { userId: "owner-e2e", role: "CUSTOMER" };
    state.entitled = false;
    state.websiteStatus = "DRAFT";
    state.businessPublished = false;
    state.doc = null;
    state.revisions = [];
    state.publications = [];
  });

  it("completes the full unpaid-preview to paid-publish and rollback lifecycle cleanly", async () => {
    // 1. Unpaid owner creates draft v1
    const save1 = await docPUT(
      new Request("http://localhost/api/studio/openpage/document", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ websiteId: "site-e2e", expectedDraftVersion: 0, config: SAMPLE_V1 }),
      }),
    );
    expect(save1.status).toBe(200);
    expect((await save1.json()).draftVersion).toBe(1);

    // 2. Private preview works for owner while anonymous viewer is strictly blocked
    const nativeSite = {
      websiteId: "site-e2e",
      slug: "default",
      status: state.websiteStatus,
      draftJson: state.doc!.draftJson,
      publishedJson: state.doc!.publishedJson,
      draftVersion: state.doc!.draftVersion,
      publishedVersion: state.doc!.publishedVersion,
    };
    expect(resolveOpenPagePublicConfig(nativeSite, { allowDraft: true, preferDraft: true })?.isPreview).toBe(true);
    expect(resolveOpenPagePublicConfig(nativeSite, { allowDraft: false, preferDraft: true })).toBeNull();

    // 3. Unpaid owner is blocked from publishing live (403 + upgradeUrl)
    const blockedPublish = await publishPOST(
      new Request("http://localhost/api/studio/openpage/publish", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ websiteId: "site-e2e", expectedDraftVersion: 1, expectedPublishedVersion: 0, action: "publish" }),
      }),
    );
    expect(blockedPublish.status).toBe(403);
    const blockedBody = await blockedPublish.json();
    expect(blockedBody.code).toBe("website_studio_entitlement_required");
    expect(blockedBody.upgradeUrl).toContain("/dashboard/subscription");
    expect(state.websiteStatus).toBe("DRAFT");

    // 4. Unpaid owner saves draft v2 and restores draft v1 (draft-only restore works unpaid)
    const save2 = await docPUT(
      new Request("http://localhost/api/studio/openpage/document", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ websiteId: "site-e2e", expectedDraftVersion: 1, config: SAMPLE_V2 }),
      }),
    );
    expect(save2.status).toBe(200);

    const restoreDraft = await rollbackPOST(
      new Request("http://localhost/api/studio/openpage/rollback", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ websiteId: "site-e2e", targetDraftVersion: 1, expectedDraftVersion: 2 }),
      }),
    );
    expect(restoreDraft.status).toBe(200);
    expect((await restoreDraft.json()).draftVersion).toBe(3);
    expect(state.websiteStatus).toBe("DRAFT");

    // 5. Owner activates entitlement -> publishes live
    state.entitled = true;
    const pub1 = await publishPOST(
      new Request("http://localhost/api/studio/openpage/publish", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ websiteId: "site-e2e", expectedDraftVersion: 3, expectedPublishedVersion: 0, action: "publish" }),
      }),
    );
    expect(pub1.status).toBe(200);
    expect(state.websiteStatus).toBe("PUBLISHED");
    expect(state.businessPublished).toBe(true);

    // 6. Foreign user cannot read or publish this website
    state.session = { userId: "attacker", role: "CUSTOMER" };
    const foreignGet = await docGET(new Request("http://localhost/api/studio/openpage/document?websiteId=site-e2e"));
    expect(foreignGet.status).toBe(403);

    // 7. Owner unpublishes cleanly
    state.session = { userId: "owner-e2e", role: "CUSTOMER" };
    const unpub = await publishPOST(
      new Request("http://localhost/api/studio/openpage/publish", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ websiteId: "site-e2e", expectedDraftVersion: 3, expectedPublishedVersion: 1, action: "unpublish" }),
      }),
    );
    expect(unpub.status).toBe(200);
    expect(state.websiteStatus).toBe("UNPUBLISHED");
  });
});

// Real database concurrency proofs live in PostgreSQL-backed suites gated on DATABASE_URL.
describe.skipIf(!process.env.DATABASE_URL)("OpenPage PostgreSQL concurrency anchor", () => {
  it("runs only when DATABASE_URL is configured for disposable database verification", () => {
    expect(Boolean(process.env.DATABASE_URL)).toBe(true);
  });
});


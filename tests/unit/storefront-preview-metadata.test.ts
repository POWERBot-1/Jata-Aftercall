import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  session: null as null | { userId: string; role: string },
  business: null as any,
  nativeSite: null as any,
  resolveLegacy: vi.fn(),
  entitlement: { entitled: true, status: "ACTIVE", reason: "Active" },
  find: vi.fn(),
}));
vi.mock("@/lib/db", () => ({
  default: {
    business: { findUnique: h.find },
    studioWebsite: { findFirst: async () => null },
  },
}));
vi.mock("@/lib/auth", () => ({ getSession: async () => h.session }));
vi.mock("@/lib/openpage/public-site", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/openpage/public-site")>();
  return { ...actual, getDefaultOpenPageSite: vi.fn(async () => h.nativeSite) };
});
vi.mock("@/lib/openpage/migrate-legacy", () => ({
  resolveLegacySiteAsOpenPageConfig: h.resolveLegacy,
}));
vi.mock("@/lib/experience/entitlement", () => ({
  getInteractiveEntitlement: vi.fn(async () => h.entitlement),
}));
import { generateMetadata } from "@/app/b/[slug]/page";

const draftConfig = {
  name: "Tenant catalogue",
  blocks: [{ id: "h1", type: "hero", variant: "centered", props: { headline: "Draft" } }],
  seo: { title: "PRIVATE reviewed draft title", description: "Private draft description" },
};
const liveConfig = {
  name: "Tenant catalogue",
  blocks: [{ id: "h1", type: "hero", variant: "centered", props: { headline: "Live" } }],
  seo: { title: "PUBLIC live catalogue", description: "Public description" },
};
const request = (preview?: string) => ({
  params: Promise.resolve({ slug: "tenant-catalogue" }),
  searchParams: Promise.resolve({ preview }),
});

beforeEach(() => {
  h.session = { userId: "owner", role: "CUSTOMER" };
  h.business = {
    id: "owned-business",
    slug: "tenant-catalogue",
    name: "Tenant catalogue",
    category: "retail",
    location: "Nairobi",
    description: "Real supplied description",
    isPublished: true,
    ownerId: "owner",
    members: [{ userId: "member", role: "STAFF" }],
    services: [],
    offer: null,
    subscription: null,
  };
  h.nativeSite = {
    websiteId: "site-1",
    slug: "default",
    status: "PUBLISHED",
    draftJson: JSON.stringify(draftConfig),
    publishedJson: JSON.stringify(liveConfig),
    draftVersion: 2,
    publishedVersion: 1,
  };
  h.entitlement = { entitled: true, status: "ACTIVE", reason: "Active" };
  h.find.mockReset().mockImplementation(async () => h.business);
  h.resolveLegacy.mockReset().mockResolvedValue(null);
});

describe("storefront metadata agrees with the authorized draft/live renderer", () => {
  it("published owner's requested draft uses draft SEO and is noindex/nofollow", async () => {
    const metadata = await generateMetadata(request("draft"));
    expect(metadata.title).toBe(draftConfig.seo.title);
    expect(metadata.robots).toMatchObject({ index: false, follow: false });
  });

  it.each([null, { userId: "foreign-owner", role: "CUSTOMER" }])(
    "an anonymous/foreign draft query cannot select private metadata",
    async (session) => {
      h.session = session;
      const metadata = await generateMetadata(request("draft"));
      expect(metadata.title).toBe(liveConfig.seo.title);
      expect(metadata.robots).toBeUndefined();
      expect(JSON.stringify(metadata)).not.toContain("PRIVATE");
    },
  );

  it.each([
    { userId: "member", role: "CUSTOMER" },
    { userId: "admin", role: "ADMIN" },
  ])("preserves the renderer's existing member/admin preview permission", async (session) => {
    h.session = session;
    const metadata = await generateMetadata(request("draft"));
    expect(metadata.title).toBe(draftConfig.seo.title);
    expect(metadata.robots).toMatchObject({ index: false, follow: false });
  });

  it("ordinary owner live navigation retains published metadata", async () => {
    const metadata = await generateMetadata(request());
    expect(metadata.title).toBe(liveConfig.seo.title);
    expect(metadata.robots).toBeUndefined();
  });

  it("unpublished owner preview remains noindex even without payment, while public metadata stays unavailable", async () => {
    h.business.isPublished = false;
    h.entitlement = { entitled: false, status: "NONE", reason: "Unpaid" };
    h.nativeSite = {
      websiteId: "site-1",
      slug: "default",
      status: "DRAFT",
      draftJson: JSON.stringify(draftConfig),
      publishedJson: null,
      draftVersion: 1,
      publishedVersion: 0,
    };
    const ownerMeta = await generateMetadata(request("draft"));
    expect(ownerMeta.title).toBe(draftConfig.seo.title);
    expect(ownerMeta.robots).toMatchObject({ index: false, follow: false });

    h.session = null;
    expect((await generateMetadata(request("draft"))).title).toBe("Page not found");
  });

  it("failed legacy loading has safe classic metadata/noindex, not a blank/error response", async () => {
    h.nativeSite = null;
    h.resolveLegacy.mockRejectedValue(new Error("Unreadable legacy fixture"));
    const metadata = await generateMetadata(request("draft"));
    expect(metadata.title).toContain("Tenant catalogue");
    expect(metadata.description).toBe(h.business.description);
    expect(metadata.robots).toMatchObject({ index: false, follow: false });
  });
});

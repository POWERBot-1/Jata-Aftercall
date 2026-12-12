import { existsSync, readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", () => ({ default: {} }));

import { resolveOpenPagePublicConfig } from "@/lib/openpage/public-site";
import { OpenPagePublicSite } from "@/components/studio/openpage/OpenPagePublicSite";
import {
  OPENPAGE_SHOWCASE_BASE_PATH,
  OPENPAGE_SHOWCASE_CONFIG,
  OPENPAGE_SHOWCASE_NOTICE,
} from "@/lib/openpage/showcaseConfig";

const DRAFT_JSON = JSON.stringify({
  name: "Owner Draft Only",
  blocks: [{ id: "b1", type: "hero", variant: "centered", props: { headline: "Secret Draft Headline" } }],
  pages: [
    { id: "p-home", name: "Home", path: "/", blocks: [{ id: "b1", type: "hero", variant: "centered", props: { headline: "Secret Draft Headline" } }] },
    { id: "p-menu", name: "Menu", path: "/menu", blocks: [{ id: "b2", type: "hero", variant: "minimal", props: { headline: "Draft Menu Page" } }] },
  ],
});

const PUBLISHED_JSON = JSON.stringify({
  name: "Live Public Site",
  blocks: [{ id: "b1", type: "hero", variant: "centered", props: { headline: "Published Public Headline" } }],
  pages: [
    { id: "p-home", name: "Home", path: "/", blocks: [{ id: "b1", type: "hero", variant: "centered", props: { headline: "Published Public Headline" } }] },
    { id: "p-menu", name: "Menu", path: "/menu", blocks: [{ id: "b2", type: "hero", variant: "minimal", props: { headline: "Published Menu Page" } }] },
  ],
});

describe("OpenPage customer visibility, multi-page rendering, and fail-closed isolation", () => {
  it("renders the public multi-page showcase through OpenPagePublicSite with clickable page navigation", () => {
    const homeHtml = renderToStaticMarkup(
      createElement(OpenPagePublicSite, {
        config: OPENPAGE_SHOWCASE_CONFIG,
        pagePath: "/",
        basePath: OPENPAGE_SHOWCASE_BASE_PATH,
        showcaseNotice: OPENPAGE_SHOWCASE_NOTICE,
      }),
    );
    expect(homeHtml).toContain('data-openpage-public="true"');
    expect(homeHtml).toContain("@container");
    expect(homeHtml).toContain('data-openpage-showcase-banner="true"');
    expect(homeHtml).toContain("Illustrative Website Studio showcase");
    expect(homeHtml).toContain('data-openpage-page-nav="true"');
    expect(homeHtml).toContain('href="/products/website-studio/showcase"');
    expect(homeHtml).toContain('href="/products/website-studio/showcase/menu"');
    expect(homeHtml).toContain('href="/products/website-studio/showcase/contact"');
    expect(homeHtml).toContain('aria-current="page"');
    expect(homeHtml).toContain("Small-batch Kenyan coffee");

    const menuHtml = renderToStaticMarkup(
      createElement(OpenPagePublicSite, {
        config: OPENPAGE_SHOWCASE_CONFIG,
        pagePath: "/menu",
        basePath: OPENPAGE_SHOWCASE_BASE_PATH,
        showcaseNotice: OPENPAGE_SHOWCASE_NOTICE,
      }),
    );
    expect(menuHtml).toContain("Sample Kenyan Menu &amp; Package Tiers");
    expect(menuHtml).toContain("KES 1,250");

    const contactHtml = renderToStaticMarkup(
      createElement(OpenPagePublicSite, {
        config: OPENPAGE_SHOWCASE_CONFIG,
        pagePath: "/contact",
        basePath: OPENPAGE_SHOWCASE_BASE_PATH,
        showcaseNotice: OPENPAGE_SHOWCASE_NOTICE,
      }),
    );
    expect(contactHtml).toContain("Frequently Asked Questions (Sample)");
    expect(contactHtml).toContain("Sample Enquiry Form Block");
  });

  it("preserves ?preview=draft across multi-page links during authorized draft preview", () => {
    const html = renderToStaticMarkup(
      createElement(OpenPagePublicSite, {
        config: JSON.parse(DRAFT_JSON),
        pagePath: "/menu",
        basePath: "/b/owner-cafe",
        preview: true,
      }),
    );
    expect(html).toContain("Draft preview — only authorized business members can see this page.");
    expect(html).toContain('href="/b/owner-cafe?preview=draft"');
    expect(html).toContain('href="/b/owner-cafe/menu?preview=draft"');
    expect(html).toContain("Draft Menu Page");
  });

  it("enforces fail-closed public isolation while allowing authorized owner draft previews", () => {
    const draftSite = {
      websiteId: "w-1",
      slug: "main",
      status: "DRAFT",
      draftJson: DRAFT_JSON,
      publishedJson: null,
      draftVersion: 2,
      publishedVersion: 0,
    };
    const unpublishedSite = { ...draftSite, status: "UNPUBLISHED", publishedJson: PUBLISHED_JSON, publishedVersion: 1 };
    const publishedSite = { ...draftSite, status: "PUBLISHED", publishedJson: PUBLISHED_JSON, publishedVersion: 1 };
    const suspendedSite = { ...publishedSite, status: "SUSPENDED" };

    // Anonymous / cross-tenant viewers can NEVER read DRAFT, UNPUBLISHED, or SUSPENDED sites, even with preferDraft=true
    expect(resolveOpenPagePublicConfig(draftSite, { allowDraft: false, preferDraft: true })).toBeNull();
    expect(resolveOpenPagePublicConfig(unpublishedSite, { allowDraft: false, preferDraft: true })).toBeNull();
    expect(resolveOpenPagePublicConfig(suspendedSite, { allowDraft: false, preferDraft: false })).toBeNull();
    expect(resolveOpenPagePublicConfig(suspendedSite, { allowDraft: true, preferDraft: true })).toBeNull();

    // Anonymous viewer on PUBLISHED site sees ONLY publishedJson, NEVER draftJson
    const pub = resolveOpenPagePublicConfig(publishedSite, { allowDraft: false, preferDraft: true });
    expect(pub?.isPreview).toBe(false);
    expect(pub?.config.name).toBe("Live Public Site");

    // Authorized owner/member CAN preview saved draft on DRAFT, UNPUBLISHED, and PUBLISHED sites
    for (const site of [draftSite, unpublishedSite, publishedSite]) {
      const preview = resolveOpenPagePublicConfig(site, { allowDraft: true, preferDraft: true });
      expect(preview?.isPreview).toBe(true);
      expect(preview?.config.name).toBe("Owner Draft Only");
    }
  });

  it("wires public product discovery, dashboard direct studio links, editor public URL, and removes dead legacy links", () => {
    const productPage = readFileSync("app/products/[slug]/page.tsx", "utf8");
    const sitemap = readFileSync("app/sitemap.ts", "utf8");
    const dashboardClient = readFileSync("components/DashboardClient.tsx", "utf8");
    const studioPage = readFileSync("app/dashboard/businesses/[id]/studio/page.tsx", "utf8");
    const previewPage = readFileSync("app/dashboard/businesses/[id]/preview/page.tsx", "utf8");
    const toolbar = readFileSync("vendor/openpage/src/editor/CanvasToolbar.tsx", "utf8");
    const layout = readFileSync("vendor/openpage/src/editor/EditorLayout.tsx", "utf8");
    const heroPanel = readFileSync("components/dashboard/HeroImagePanel.tsx", "utf8");
    const copilot = readFileSync("components/dashboard/StudioCopilot.tsx", "utf8");

    expect(productPage).toContain("/products/website-studio/showcase");
    expect(productPage).toContain("/dashboard/studio");
    expect(sitemap).toContain("/products/website-studio/showcase");
    expect(dashboardClient).toContain("/dashboard/businesses/${b.id}/studio");
    expect(studioPage).toContain('publicUrl={`/b/${workspace.business.slug}`}');
    expect(studioPage).toContain("/products/website-studio/showcase");
    expect(studioPage).toContain("/dashboard/subscription?businessId=");
    expect(previewPage).toContain("getDefaultOpenPageSite");
    expect(toolbar).toContain("window.location.assign('/dashboard/studio')");
    expect(toolbar).toContain("View live");
    expect(toolbar).toContain("Draft URL");
    expect(toolbar).toContain("Publish v{draftVersion}");
    expect(layout).toContain("setActiveProject(websiteId)");
    expect(heroPanel).not.toContain("/create`");
    expect(copilot).not.toContain("/sections`");
    expect(copilot).not.toContain("/theme`");
    expect(copilot).not.toContain("/design`");
    expect(existsSync("app/studio-preview/page.tsx")).toBe(false);
    expect(existsSync("app/products/website-studio/showcase/page.tsx")).toBe(true);
    expect(existsSync("app/products/website-studio/showcase/[...pagePath]/page.tsx")).toBe(true);
    // Critical Tailwind v4 invariant: openpage-editor.css @theme tokens MUST be imported
    // inside globals.css so bg-green / bg-bg-2 / text-text-0 utilities actually compile.
    const globalsCss = readFileSync("app/globals.css", "utf8");
    expect(globalsCss).toContain('@import "./openpage-editor.css";');
    expect(globalsCss).toContain('@source "../vendor/openpage/src/**/*.{js,ts,jsx,tsx,mdx}";');
    // Legacy published Experience sites without an OpenPage document must fall through instead of 404-ing,
    // and unpublishing a native OpenPage overlay without published legacy StudioWebsiteContent must preserve
    // any still-published legacy BusinessExperience fallback.
    const publicBusinessPage = readFileSync("app/b/[slug]/page.tsx", "utf8");
    expect(publicBusinessPage).toContain('nativeSite?.status === "PUBLISHED" && (nativeSite.publishedJson !== null || nativeSite.publishedVersion > 0)');
    const storefrontLoader = readFileSync("lib/experience/storefront.ts", "utf8");
    expect(storefrontLoader).toContain("unpublishedOpenPageOverlay");
    expect(storefrontLoader).toContain("openPageDocument: { select: { publishedVersion: true } }");
  });
});

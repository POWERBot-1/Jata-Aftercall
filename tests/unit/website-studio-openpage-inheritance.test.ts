import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { buildNativeOpenPageSite, refineNativeOpenPageSite } from "@/lib/openpage/native-builder";
import { understandBrief } from "@/lib/openpage/requirements";
import {
  RESTAURANT_BRIEF_EXAMPLE,
  WEBSITE_STUDIO_HERO_HEADLINE,
} from "@/components/studio/openpage/OpenPagePromptHero";

const read = (path: string) => readFileSync(path, "utf8");

describe("Website Studio full OpenPage inheritance — native multi-page generation & refinement", () => {
  const business = {
    id: "biz-1",
    name: "Nyumbani Grill",
    slug: "nyumbani-grill",
    categoryKey: "food",
    description: "Authentic charcoal-grilled Nyama Choma and coastal dishes in Westlands, Nairobi.",
    location: "Westlands, Nairobi",
    phone: "0722111222",
    whatsapp: "0722111222",
    logoUrl: "https://cdn.example.com/nyumbani-logo.png",
    coverUrl: "https://cdn.example.com/nyumbani-hero.jpg",
    openingHours: { Monday: "11:00 - 22:00", Saturday: "11:00 - 23:00" },
  };

  it("interprets the Kenyan restaurant brief into a grounded multi-page OpenPage SiteConfig with photos, catalogue, payments, and SEO", () => {
    const facts = {
      name: business.name,
      categoryKey: business.categoryKey,
      description: business.description,
      location: business.location,
      phone: business.phone,
      whatsapp: business.whatsapp,
      openingHours: business.openingHours,
      products: 2,
      services: 0,
      images: 2,
    };
    const requirements = understandBrief(RESTAURANT_BRIEF_EXAMPLE, facts);
    const result = buildNativeOpenPageSite({
      prompt: RESTAURANT_BRIEF_EXAMPLE,
      requirements,
      business,
      products: [
        { id: "p1", name: "Mbuzi Choma Platter", description: "Charcoal-grilled goat with kachumbari", category: "Grill", basePriceKES: 1800, imageUrl: null },
        { id: "p2", name: "Coastal Chicken Biryani", description: "Spiced Swahili biryani", category: "Coastal", basePriceKES: 1100, imageUrl: null },
      ],
      services: [],
      media: [
        { id: "m1", url: "https://cdn.example.com/dish-1.jpg", kind: "IMAGE", alt: "Mbuzi Choma platter" },
        { id: "m2", url: "data:image/png;base64,INLINE_SHOULD_BE_IGNORED", kind: "IMAGE", alt: "Inline legacy" },
      ],
      payment: {
        mpesaPaybill: "400200",
        mpesaAccount: "NYUMBANI",
        mpesaTill: "5123456",
        mpesaPochi: null,
        bankName: null,
        bankAccount: null,
        bankAccountName: null,
        paymentLink: null,
        cashOnDelivery: true,
        instructions: "Share M-Pesa confirmation on WhatsApp.",
      },
      directionNote: null,
      providerLabel: "JATA built-in",
    });

    expect(result.config.pages?.map((p) => p.path)).toEqual(["/", "/menu", "/contact"]);
    expect(result.config.theme?.accent).toBeTruthy();
    expect(result.config.seo?.title).toContain("Nyumbani Grill");
    expect(result.config.pages?.[1]?.seo?.title).toContain("Menu");
    expect(result.config.pages?.[2]?.seo?.title).toContain("Reservations");

    const serialized = JSON.stringify(result.config);
    // Grounded catalogue & public payments included
    expect(serialized).toContain("Mbuzi Choma Platter — KES 1,800");
    expect(serialized).toContain("Coastal Chicken Biryani — KES 1,100");
    expect(serialized).toContain("400200");
    expect(serialized).toContain("5123456");
    // Uploaded non-inline photo included; inline data URL strictly excluded
    expect(serialized).toContain("https://cdn.example.com/dish-1.jpg");
    expect(serialized).not.toContain("data:image/");
    expect(result.buildSummary.usedCatalogueItemsCount).toBe(2);
    expect(result.buildSummary.paymentMethodsIncluded).toEqual(
      expect.arrayContaining(["M-Pesa Paybill", "M-Pesa Buy Goods Till", "Cash on Delivery / Pay on Arrival"]),
    );
  });

  it("refines an OpenPage site conversationally by adding pages, sections, and changing theme", () => {
    const base = {
      name: business.name,
      blocks: [
        { id: "nav-1", type: "navbar" as const, variant: "default", props: { logo: business.name, links: ["Home"], ctaText: "Contact" } },
        { id: "hero-1", type: "hero" as const, variant: "centered", props: { headline: business.name } },
        { id: "footer-1", type: "footer" as const, variant: "simple", props: { logo: business.name, links: ["Home"] } },
      ],
      pages: [
        {
          id: "page-home",
          name: "Home",
          path: "/",
          blocks: [
            { id: "nav-1", type: "navbar" as const, variant: "default", props: { logo: business.name, links: ["Home"], ctaText: "Contact" } },
            { id: "hero-1", type: "hero" as const, variant: "centered", props: { headline: business.name } },
            { id: "footer-1", type: "footer" as const, variant: "simple", props: { logo: business.name, links: ["Home"] } },
          ],
        },
      ],
    };

    const refined = refineNativeOpenPageSite({
      instruction: "Make it lighter, add an FAQ section, and add an Events page",
      currentConfig: base,
      business,
      media: [],
      payment: null,
    });

    expect(refined.changes.length).toBeGreaterThanOrEqual(3);
    expect(refined.config.pages?.some((p) => p.path === "/events")).toBe(true);
    expect(refined.config.pages?.[0]?.blocks.some((b) => b.type === "faq")).toBe(true);
    expect(refined.config.theme?.bg0).toBe("#fdfcfa");
  });
});

describe("Website Studio entry points, routing separation, mobile drawers, media & payments wiring", () => {
  it("leads with the dominant OpenPage headline and removes competing legacy Studio overlays", () => {
    expect(WEBSITE_STUDIO_HERO_HEADLINE).toBe("DESCRIBE YOUR IDEAL WEBSITE. LET JATA BUILD IT.");
    expect(read("app/dashboard/studio/page.tsx")).toContain("OpenPagePromptHero");
    expect(read("app/dashboard/studio/page.tsx")).toContain("WEBSITE_STUDIO_HERO_HEADLINE");
    expect(read("app/products/[slug]/page.tsx")).toContain("DESCRIBE YOUR IDEAL WEBSITE. LET JATA BUILD IT.");
    expect(read("vendor/openpage/src/editor/CanvasEmpty.tsx")).toContain("OpenPagePromptHero");
    expect(read("vendor/openpage/src/editor/AgentPanel.tsx")).toContain("refineSiteConfig");
    expect(read("vendor/openpage/src/editor/AgentPanel.tsx")).not.toContain("generateResponse(");

    // Competing initial Studio overlays removed from BusinessStudioLayout
    const businessLayout = read("app/dashboard/businesses/[id]/layout.tsx");
    expect(businessLayout).not.toContain("StudioCopilot");
    expect(businessLayout).not.toContain("StudioHistory");
  });

  it("separates Create/Edit Website, Preview Website, and View Live Website without redirecting unpublished drafts to /b/<slug>", () => {
    const studioHub = read("app/dashboard/studio/page.tsx");
    expect(studioHub).toContain("Create / Edit Website");
    expect(studioHub).toContain("Preview Website");
    expect(studioHub).toContain("View Live Website");
    expect(studioHub).toContain("/dashboard/businesses/${business.id}/preview");
    expect(studioHub).toContain("getInteractiveEntitlement(business.id)");

    const studioEditorPage = read("app/dashboard/businesses/[id]/studio/page.tsx");
    expect(studioEditorPage).toContain('href="/dashboard/studio"');
    expect(studioEditorPage).toContain("Public Business Page — KES 149 / 30 days");
    expect(studioEditorPage).toContain("Website Studio — KES 999 / 30 days");

    const dashboardClient = read("components/DashboardClient.tsx");
    expect(dashboardClient).toContain("/dashboard/businesses/${b.id}/preview");
    expect(dashboardClient).toContain("Preview Website");
    expect(dashboardClient).toContain("Create / Edit Website");

    // Operational subpages no longer bounce OpenPage-only businesses back to /studio
    for (const file of [
      "app/dashboard/businesses/[id]/items/page.tsx",
      "app/dashboard/businesses/[id]/orders/page.tsx",
      "app/dashboard/businesses/[id]/bookings/page.tsx",
      "app/dashboard/businesses/[id]/insights/page.tsx",
    ]) {
      expect(read(file), file).not.toContain("if (!workspace.experience) redirect");
    }
  });

  it("exposes image upload + generation, page SEO, commercial payments, and mobile drawers inside OpenPage", () => {
    const mediaPanel = read("components/studio/openpage/OpenPageMediaPanel.tsx");
    expect(mediaPanel).toContain("Generate images for me");
    expect(mediaPanel).toContain("Upload my own pictures");
    expect(mediaPanel).toContain("/api/studio/ai/status");

    const paymentsPanel = read("components/studio/openpage/OpenPagePaymentsPanel.tsx");
    expect(paymentsPanel).toContain("/api/merchant-payment");
    expect(paymentsPanel).toContain("Your JATA AFTERCALL subscription");
    expect(paymentsPanel).toContain("Your customers paying YOUR business");
    expect(paymentsPanel).toContain("M-Pesa Paybill");
    expect(paymentsPanel).toContain("Paystack");

    const rightSidebar = read("vendor/openpage/src/editor/RightSidebar.tsx");
    expect(rightSidebar).toContain("OpenPageMediaPanel");
    expect(rightSidebar).toContain("OpenPageSeoPanel");
    expect(rightSidebar).toContain("OpenPagePaymentsPanel");

    const editorLayout = read("vendor/openpage/src/editor/EditorLayout.tsx");
    expect(editorLayout).toContain("MobileEditorDrawer");
    expect(editorLayout).toContain('aria-label="Mobile editor tools"');
  });
});

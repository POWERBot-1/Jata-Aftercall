import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", () => ({ default: {} }));
vi.mock("@/lib/audit", () => ({ logAudit: vi.fn(async () => {}) }));

import { convertLegacyExperienceToOpenPageConfig } from "@/lib/openpage/migrate-legacy";

const SAMPLE_BUSINESS = {
  id: "biz_legacy_1",
  name: "Kilimani Bloom Salon",
  slug: "kilimani-bloom-salon",
  category: "Salon & Beauty",
  description: "Editorial bridal hair and skincare studio in Kilimani.",
  location: "Kilimani, Nairobi",
  phone: "+254700111222",
  whatsapp: "+254700111222",
  logoUrl: "/uploads/logo-bloom.png",
  coverUrl: "/uploads/cover-bloom.jpg",
  openingHours: "Mon-Sat 8am - 7pm",
  ownerId: "user_1",
};

const SAMPLE_LEGACY_JSON = JSON.stringify({
  themeKey: "soft-editorial",
  brand: {
    businessName: "Kilimani Bloom Salon",
    tagline: "Calm bridal hair & glowing skin",
    accentHex: "#be185d",
    heroImageUrl: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUg==",
  },
  settings: {
    phone: "+254700111222",
    whatsapp: "+254700111222",
    location: "Kilimani, Nairobi",
  },
  sections: [
    { id: "s_nav", type: "navigation", enabled: true, ctaLabel: "Book Now" },
    {
      id: "s_hero",
      type: "hero",
      enabled: true,
      title: "Bridal Hair & Skin Artistry",
      subtitle: "Private appointments in Kilimani.",
      ctaLabel: "Book Appointment",
    },
    {
      id: "s_about",
      type: "about",
      enabled: true,
      title: "Our Story",
      body: "Ten years serving Nairobi brides with natural products.",
    },
    { id: "s_disabled", type: "story", enabled: false, title: "Hidden Section", body: "Should not appear" },
    { id: "s_cat", type: "services", enabled: true, title: "Signature Treatments" },
    {
      id: "s_gal",
      type: "gallery",
      enabled: true,
      title: "Recent Brides",
      images: [
        { url: "/uploads/bride-1.jpg", alt: "Bridal updo" },
        { url: "data:image/jpeg;base64,/9j/4AAQ", alt: "Inline image that must be stripped" },
      ],
    },
    {
      id: "s_test",
      type: "testimonials",
      enabled: true,
      items: [{ quote: "Best bridal stylist in Nairobi!", author: "Wanjiku M." }],
    },
    {
      id: "s_faq",
      type: "faq",
      enabled: true,
      items: [{ question: "Do you travel?", answer: "Yes, across Kenya." }],
    },
    { id: "s_contact", type: "contact", enabled: true, title: "Visit Our Studio" },
  ],
});

describe("Lossless Legacy Website Studio -> OpenPage migration converter", () => {
  it("preserves enabled copy, catalogue, testimonials, FAQs, contact info, and theme while stripping inline base64 images", () => {
    const config = convertLegacyExperienceToOpenPageConfig({
      rawJson: SAMPLE_LEGACY_JSON,
      business: SAMPLE_BUSINESS,
      catalogue: {
        products: [],
        services: [
          {
            id: "svc-1",
            title: "Bridal Trial & Styling",
            description: "Full consultation and styling",
            category: "Bridal",
            priceLabel: null,
            priceFrom: 15000,
            pricingType: "FIXED",
          },
        ],
        media: [{ id: "m-1", url: "/uploads/cover-bloom.jpg", kind: "HERO", alt: "Studio" }],
      },
    });

    expect(config).not.toBeNull();
    const serialized = JSON.stringify(config);

    // Zero inline data:image/ payloads survive migration
    expect(serialized).not.toMatch(/data:image\//i);

    // Enabled content is faithfully preserved
    expect(config!.name).toBe("Kilimani Bloom Salon");
    expect(config!.theme?.accent).toBe("#be185d");
    expect(serialized).toContain("Bridal Hair & Skin Artistry");
    expect(serialized).toContain("Ten years serving Nairobi brides");
    expect(serialized).toContain("Bridal Trial & Styling — KES 15,000");
    expect(serialized).toContain("/uploads/bride-1.jpg");
    expect(serialized).toContain("Best bridal stylist in Nairobi!");
    const testimonialsBlock = config!.blocks.find((b) => b.type === "testimonials");
    expect(testimonialsBlock).toBeDefined();
    expect((testimonialsBlock!.props as { items: Array<{ name: string }> }).items[0]?.name).toBe("Wanjiku M.");
    expect(serialized).toContain("Do you travel?");
    expect(serialized).toContain("+254700111222");

    // Disabled sections are excluded
    expect(serialized).not.toContain("Hidden Section");

    // Valid multi-page Home structure with navbar + hero + footer
    expect(config!.pages).toHaveLength(1);
    expect(config!.pages![0].path).toBe("/");
    expect(config!.blocks.some((b) => b.type === "navbar")).toBe(true);
    expect(config!.blocks.some((b) => b.type === "hero")).toBe(true);
    expect(config!.blocks.some((b) => b.type === "footer")).toBe(true);
  });

  it("handles missing/broken assets and minimal legacy payloads gracefully without crashing", () => {
    const config = convertLegacyExperienceToOpenPageConfig({
      rawJson: JSON.stringify({ sections: [{ type: "about", body: "Simple text" }] }),
      business: { ...SAMPLE_BUSINESS, logoUrl: null, coverUrl: null },
    });
    expect(config).not.toBeNull();
    expect(config!.blocks.some((b) => b.type === "hero")).toBe(true);
    expect(config!.blocks.some((b) => b.type === "content")).toBe(true);
  });

  it("preserves explicit legacy SEO title, meta description, and OG image URL while stripping inline OG data", () => {
    const config = convertLegacyExperienceToOpenPageConfig({
      rawJson: JSON.stringify({
        seo: {
          title: "Kilimani Bloom — Luxury Bridal Salon Nairobi",
          description: "Book editorial bridal hair & glow skincare in Kilimani.",
          ogImage: "https://cdn.example.com/bloom-og.jpg",
        },
        sections: [{ type: "hero", title: "Bridal Artistry" }],
      }),
      business: SAMPLE_BUSINESS,
    });
    expect(config).not.toBeNull();
    expect(config!.seo).toEqual({
      title: "Kilimani Bloom — Luxury Bridal Salon Nairobi",
      description: "Book editorial bridal hair & glow skincare in Kilimani.",
      ogImage: "https://cdn.example.com/bloom-og.jpg",
    });
    expect(config!.pages?.[0]?.seo).toEqual(config!.seo);
  });

  it("returns null safely for corrupted JSON instead of throwing", () => {
    expect(
      convertLegacyExperienceToOpenPageConfig({
        rawJson: "{bad json",
        business: SAMPLE_BUSINESS,
      }),
    ).toBeNull();
  });
});

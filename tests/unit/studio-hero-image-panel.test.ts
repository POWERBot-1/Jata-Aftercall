import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import {
  applyHeroImageToSiteConfig,
  extractHeroImageFromSiteConfig,
} from "@/lib/openpage/hero-image";
import type { SiteConfig } from "@/vendor/openpage/src/blocks/types";

describe("StudioHeroImagePanel & PhotosPage — canonical Website Studio Gallery", () => {
  it("applies and clears hero image across blocks, primary page, and SEO ogImage", () => {
    const existing: SiteConfig = {
      name: "Nyumbani Kitchen",
      blocks: [
        { id: "h1", type: "hero", variant: "centered", props: { headline: "Nyumbani", image: "/old.jpg" } },
        { id: "f1", type: "features", variant: "grid", props: { title: "Menu" } },
      ],
      pages: [
        {
          id: "home",
          name: "Home",
          path: "/",
          blocks: [
            { id: "h1", type: "hero", variant: "centered", props: { headline: "Nyumbani", image: "/old.jpg" } },
          ],
        },
      ],
      seo: { title: "Nyumbani" },
    };

    const updated = applyHeroImageToSiteConfig(existing, "Nyumbani Kitchen", "/category/food-1.jpg", "Kenyan kitchen");
    expect(updated.blocks[0].props.imageUrl).toBe("/category/food-1.jpg");
    expect(updated.blocks[0].props.image).toBe("/category/food-1.jpg");
    expect(updated.pages?.[0].blocks[0].props.imageUrl).toBe("/category/food-1.jpg");
    expect(updated.seo?.ogImage).toBe("/category/food-1.jpg");
    expect(extractHeroImageFromSiteConfig(JSON.stringify(updated))).toBe("/category/food-1.jpg");

    const cleared = applyHeroImageToSiteConfig(updated, "Nyumbani Kitchen", "", "");
    expect(cleared.blocks[0].props.imageUrl).toBeUndefined();
    expect(cleared.blocks[0].props.image).toBeUndefined();
    expect(cleared.seo?.ogImage).toBeUndefined();
    expect(extractHeroImageFromSiteConfig(JSON.stringify(cleared))).toBeNull();
  });

  it("initializes a minimal valid Website Studio SiteConfig when no draft exists yet", () => {
    const seeded = applyHeroImageToSiteConfig(null, "Kilimani Salon", "/category/salon-1.jpg", "Salon interior");
    expect(seeded.name).toBe("Kilimani Salon");
    expect(seeded.blocks).toHaveLength(1);
    expect(seeded.blocks[0].type).toBe("hero");
    expect(seeded.blocks[0].props.imageUrl).toBe("/category/salon-1.jpg");
  });

  it("never calls retired /api/experience and keeps PhotosPage strictly read-only on SSR", () => {
    const panelSource = readFileSync("components/dashboard/StudioHeroImagePanel.tsx", "utf8");
    const pageSource = readFileSync("app/dashboard/businesses/[id]/photos/page.tsx", "utf8");
    const pickerSource = readFileSync("components/media/CategoryImagePicker.tsx", "utf8");

    expect(panelSource).not.toContain("/api/experience");
    expect(panelSource).toContain("/api/studio/openpage/document");
    expect(pageSource).not.toContain("/api/experience");
    expect(pageSource).not.toMatch(/prisma\.\w+\.(create|update|upsert|delete)\(/);
    expect(pickerSource).toContain('aria-label="Upload your own photo"');
    expect(pickerSource).toContain("uploadPreparedImage");
  });
});

import { beforeEach, describe, expect, it, vi } from "vitest";

const { findBusiness, findStudioWebsite, findExperience } = vi.hoisted(() => ({
  findBusiness: vi.fn(),
  findStudioWebsite: vi.fn(),
  findExperience: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  default: {
    business: { findUnique: findBusiness },
    studioWebsite: { findFirst: findStudioWebsite },
    businessExperience: { findUnique: findExperience },
  },
  prisma: {
    business: { findUnique: findBusiness },
    studioWebsite: { findFirst: findStudioWebsite },
    businessExperience: { findUnique: findExperience },
  },
}));

import { createExperienceDocument } from "@/lib/experience/document";
import { loadPublishedShop } from "@/lib/storefront-checkout";

describe("loadPublishedShop — canonical Website Studio & legacy compatibility", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    findBusiness.mockResolvedValue({
      id: "biz_1",
      slug: "nairobi-shop",
      name: "Nairobi Shop",
      ownerId: "owner_1",
      category: "retail",
      isPublished: true,
      status: "ACTIVE",
      whatsapp: "0700111222",
      phone: "0700111222",
      location: "Westlands",
      description: "Curated goods",
      openingHours: "8am-6pm",
      logoUrl: "",
      coverUrl: "",
    });
  });

  it("authorizes a published canonical Website Studio shop even when no legacy BusinessExperience exists", async () => {
    findExperience.mockResolvedValue(null);
    findStudioWebsite.mockResolvedValue({
      id: "site_1",
      status: "PUBLISHED",
      openPageDocument: {
        publishedVersion: 1,
        publishedJson: JSON.stringify({ name: "Nairobi Shop", blocks: [] }),
      },
    });

    const shop = await loadPublishedShop("nairobi-shop");
    expect(shop).not.toBeNull();
    expect(shop!.business.id).toBe("biz_1");
    expect(shop!.document.categoryKey).toBe("retail");
    expect(shop!.document.settings.pickupEnabled).not.toBe(false);
  });

  it("refuses an unpublished Website Studio shop when no legacy published experience exists", async () => {
    findExperience.mockResolvedValue(null);
    findStudioWebsite.mockResolvedValue(null);

    const shop = await loadPublishedShop("nairobi-shop");
    expect(shop).toBeNull();
  });

  it("refuses a Website Studio shop with publishedVersion=0", async () => {
    findExperience.mockResolvedValue(null);
    findStudioWebsite.mockResolvedValue({
      id: "site_1",
      status: "PUBLISHED",
      openPageDocument: { publishedVersion: 0, publishedJson: null },
    });

    const shop = await loadPublishedShop("nairobi-shop");
    expect(shop).toBeNull();
  });

  it("preserves legacy published BusinessExperience settings when present", async () => {
    findStudioWebsite.mockResolvedValue(null);
    const legacyDoc = createExperienceDocument({ categoryKey: "food", businessName: "Nairobi Kitchen" });
    legacyDoc.settings.deliveryEnabled = false;
    findExperience.mockResolvedValue({
      status: "PUBLISHED",
      categoryKey: "food",
      publishedJson: JSON.stringify(legacyDoc),
    });

    const shop = await loadPublishedShop("nairobi-shop");
    expect(shop).not.toBeNull();
    expect(shop!.document.categoryKey).toBe("food");
    expect(shop!.document.settings.deliveryEnabled).toBe(false);
  });
});

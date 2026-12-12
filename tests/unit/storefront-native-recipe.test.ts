import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", () => ({ default: {} }));

import { buildNativeStorefrontDocument } from "@/lib/experience/storefront";
import { normalizeExperienceDocument } from "@/lib/experience/document";
import { documentBusinessRecipe } from "@/lib/experience/businessRecipes";

describe("buildNativeStorefrontDocument — native Website Studio storefront recipes", () => {
  const cases: Array<{ inputCategory: string; expectedCategory: string; expectedRecipeKey: string }> = [
    { inputCategory: "retail", expectedCategory: "retail", expectedRecipeKey: "retail-stock" },
    { inputCategory: "food", expectedCategory: "food", expectedRecipeKey: "food-menu" },
    { inputCategory: "salon", expectedCategory: "salon", expectedRecipeKey: "salon-booking" },
    { inputCategory: "professional", expectedCategory: "professional", expectedRecipeKey: "professional-enquiry" },
    { inputCategory: "technical", expectedCategory: "technical", expectedRecipeKey: "technical-enquiry" },
    { inputCategory: "farm", expectedCategory: "farm", expectedRecipeKey: "farm-produce" },
    // Registered aliases persisted on Business.category
    { inputCategory: "Restaurant", expectedCategory: "food", expectedRecipeKey: "food-menu" },
    { inputCategory: "Salon", expectedCategory: "salon", expectedRecipeKey: "salon-booking" },
    { inputCategory: "General Shop", expectedCategory: "retail", expectedRecipeKey: "retail-stock" },
    { inputCategory: "Professional Services", expectedCategory: "professional", expectedRecipeKey: "professional-enquiry" },
    { inputCategory: "Home Services", expectedCategory: "technical", expectedRecipeKey: "technical-enquiry" },
    { inputCategory: "Farm Produce", expectedCategory: "farm", expectedRecipeKey: "farm-produce" },
  ];

  for (const { inputCategory, expectedCategory, expectedRecipeKey } of cases) {
    it(`synthesizes v2 document with ${expectedRecipeKey} recipe for category "${inputCategory}" and survives normalization`, () => {
      const synthesized = buildNativeStorefrontDocument({
        name: "Nairobi Test Co",
        category: inputCategory,
        description: "Quality local business",
        phone: "0700111222",
        whatsapp: "0700111222",
        location: "Nairobi",
      });
      const roundTripped = normalizeExperienceDocument(JSON.parse(JSON.stringify(synthesized)));
      expect(roundTripped.version).toBe(2);
      expect(roundTripped.categoryKey).toBe(expectedCategory);
      expect(roundTripped.artDirection?.version).toBe(1);
      const recipe = documentBusinessRecipe(roundTripped);
      expect(recipe).not.toBeNull();
      expect(recipe?.key).toBe(expectedRecipeKey);
    });
  }

  it("propagates optional OpenPage motionPreference ('lite' / 'motion') into renderPreference read-only", () => {
    const liteDoc = normalizeExperienceDocument(
      buildNativeStorefrontDocument(
        { name: "Beauty Co", category: "beauty" },
        JSON.stringify({ name: "Beauty Co", blocks: [], motionPreference: "lite" }),
      ),
    );
    expect(liteDoc.renderPreference).toBe("lite");

    const motionDoc = normalizeExperienceDocument(
      buildNativeStorefrontDocument(
        { name: "Beauty Co", category: "beauty" },
        JSON.stringify({ name: "Beauty Co", blocks: [], motionPreference: "motion" }),
      ),
    );
    expect(motionDoc.renderPreference).toBe("motion");
  });
});

import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", () => ({ default: {} }));

import { resolveOpenPagePublicConfig, validateStoredOpenPageDraft } from "@/lib/openpage/public-site";

describe("Legacy Website Studio retirement & Preview-Before-Payment contract", () => {
  it("confirms every obsolete legacy Website Studio API route, UI component, and library is physically deleted", () => {
    const retiredPaths = [
      // Legacy API routes
      "app/api/experience/route.ts",
      "app/api/experience/publish/route.ts",
      "app/api/experience/history/route.ts",
      "app/api/experience/variant/route.ts",
      "app/api/experience/versions/route.ts",
      "app/api/experience/assist/route.ts",
      "app/api/studio/copilot/route.ts",
      "app/api/studio/creative/route.ts",
      "app/api/studio/health/route.ts",
      "app/api/studio/websites/route.ts",
      "app/api/studio/websites/content/route.ts",
      "app/api/studio/websites/publish/route.ts",
      "app/api/studio/websites/revisions/route.ts",
      "app/api/studio/websites/rollback/route.ts",
      "app/api/studio/openpage/generate/route.ts",
      "app/api/studio/openpage/refine/route.ts",
      "app/api/studio/openpage/understand/route.ts",
      // Legacy UI components
      "components/dashboard/CreateExperienceForm.tsx",
      "components/dashboard/HeroImagePanel.tsx",
      "components/dashboard/LayoutVariantPanel.tsx",
      "components/dashboard/PublishPanel.tsx",
      "components/dashboard/StudioCopilot.tsx",
      "components/dashboard/StudioHistory.tsx",
      "components/dashboard/ThemeOption.ts",
      "components/dashboard/WebsiteHealth.tsx",
      "components/studio/openpage/StudioCanvasToolbar.tsx",
      "components/studio/openpage/StudioJsonDrawer.tsx",
      "components/studio/openpage/StudioPreview.tsx",
      "components/studio/openpage/StudioShortcuts.tsx",
      "components/studio/openpage/StudioVersionHistory.tsx",
      // Legacy libs
      "lib/studio/canvas.ts",
      "lib/studio/copilot.ts",
      "lib/studio/health.ts",
      "lib/openpage/adapter.ts",
      "lib/openpage/generate.ts",
      "lib/openpage/refine.ts",
      "lib/openpage/siteConfig.ts",
    ];
    for (const file of retiredPaths) {
      expect(existsSync(file), `Legacy file must be retired: ${file}`).toBe(false);
    }
  });

  it("confirms canonical OpenPage Studio & moved shared AI assist endpoints exist", () => {
    const canonicalPaths = [
      "app/api/studio/openpage/document/route.ts",
      "app/api/studio/openpage/native-generate/route.ts",
      "app/api/studio/openpage/publish/route.ts",
      "app/api/studio/openpage/rollback/route.ts",
      "app/api/studio/ai/assist/route.ts",
      "app/api/studio/ai/image/route.ts",
      "app/api/studio/ai/enhance/route.ts",
      "lib/openpage/migrate-legacy.ts",
      "scripts/migrate-legacy-studio-to-openpage.ts",
    ];
    for (const file of canonicalPaths) {
      expect(existsSync(file), `Canonical file must exist: ${file}`).toBe(true);
    }
  });

  it("verifies unpaid draft/generate routes no longer return 402 while publish & live rollback remain strictly payment-gated", () => {
    const docRoute = readFileSync("app/api/studio/openpage/document/route.ts", "utf8");
    const genRoute = readFileSync("app/api/studio/openpage/native-generate/route.ts", "utf8");
    const pubRoute = readFileSync("app/api/studio/openpage/publish/route.ts", "utf8");
    const rollbackRoute = readFileSync("app/api/studio/openpage/rollback/route.ts", "utf8");
    const studioPage = readFileSync("app/dashboard/businesses/[id]/studio/page.tsx", "utf8");
    const previewClient = readFileSync("components/dashboard/PreviewClient.tsx", "utf8");

    expect(docRoute).not.toContain("status: 402");
    expect(genRoute).not.toContain("status: 402");
    expect(studioPage).toContain("<OpenPageEditor");
    expect(studioPage).not.toContain("Website Studio is locked");

    // Publish and live publication rollback MUST remain payment-gated with 403 + upgradeUrl
    expect(pubRoute).toContain("getInteractiveEntitlement");
    expect(pubRoute).toContain("status: 403");
    expect(pubRoute).toContain("upgradeUrl");
    expect(rollbackRoute).toContain("getInteractiveEntitlement");
    expect(rollbackRoute).toContain("status: 403");
    expect(rollbackRoute).toContain("upgradeUrl");

    // PreviewClient must not call legacy /api/experience/versions
    expect(previewClient).not.toContain("/api/experience/versions");
    expect(previewClient).toContain("/api/studio/openpage/document");
    expect(previewClient).toContain("/api/studio/openpage/rollback");

    // Zero silent migration writes on GET endpoints or customer SSR page loads
    const previewPage = readFileSync("app/dashboard/businesses/[id]/preview/page.tsx", "utf8");
    expect(docRoute).not.toContain("ensureMigratedOpenPageDocument");
    expect(studioPage).not.toContain("ensureMigratedOpenPageDocument");
    expect(previewPage).not.toContain("ensureMigratedOpenPageDocument");
    expect(previewPage).not.toContain("ensureDefaultStudioWebsite");
  });

  it("detects malformed saved OpenPage drafts cleanly without crashing and isolates drafts from public visitors", () => {
    expect(validateStoredOpenPageDraft("{bad json")).toEqual({
      valid: false,
      error: "Saved draft contains unreadable JSON.",
    });
    expect(validateStoredOpenPageDraft(JSON.stringify({ name: "Missing blocks" }))).toEqual({
      valid: false,
      error: "Saved draft is missing its website blocks array.",
    });
    expect(validateStoredOpenPageDraft(JSON.stringify({ name: "Valid", blocks: [] }))).toEqual({
      valid: true,
      error: null,
    });

    const malformedSite = {
      websiteId: "w-bad",
      slug: "default",
      status: "DRAFT",
      draftJson: "{bad json",
      publishedJson: null,
      draftVersion: 1,
      publishedVersion: 0,
    };
    expect(resolveOpenPagePublicConfig(malformedSite, { allowDraft: true, preferDraft: true })).toBeNull();
    expect(resolveOpenPagePublicConfig(malformedSite, { allowDraft: false, preferDraft: true })).toBeNull();
  });
});

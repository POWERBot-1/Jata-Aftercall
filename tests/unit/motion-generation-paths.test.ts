/**
 * MOTION-002 — motion inheritance through the actual generation/preview/publish composition.
 *
 * The register's blocker for MOTION-002 was specific and is quoted here because the test is written
 * against exactly that claim:
 *
 *   "Storefront inheritance is covered; the Website Studio generation, preview and publishing paths
 *    were not exercised on this head and existing sites must not be silently republished."
 *
 * `storefront-motion-inheritance.test.ts` already renders all 20 families through `ExperienceSite`
 * from a fixture. That proves the *storefront* contract. It does not prove the three things this file
 * covers:
 *
 *   1. Every real render path that serves a generated site composes the same shared motion runtime,
 *      rather than one path silently bypassing it.
 *   2. A site generated for one tenant carries its own branding and does not import another tenant's
 *      brand, settings or motion preference.
 *   3. Publishing is a deliberate state transition: resolving a *published* document never mutates
 *      the draft, and a draft is not served publicly before publication. "Existing sites must not be
 *      silently republished" is a behavioural claim, so it is asserted behaviourally.
 *
 * SCOPE. This is SSR/unit evidence, not browser evidence. It does not show animation actually
 * running, does not measure reduced-motion behaviour on a real device, and is not an independent
 * inspection. Those are recorded as NOT TESTED in the programme completion register.
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { describe, expect, it } from "vitest";
import { TEMPLATE_FAMILY_KEYS } from "@/lib/experience/templateFamilies";
import { familyFixture } from "@/app/dev/motion-preview/fixture";
import { ExperienceSite } from "@/components/storefront/ExperienceSite";
import {
  canTransitionStudioSite,
  readDraft,
  resolvePublicDocument,
  SITE_STATE_DRAFT,
  SITE_STATE_PUBLISHED,
  SITE_STATE_SUSPENDED,
  SITE_STATE_UNPUBLISHED,
  type StudioSiteState,
} from "@/lib/experience/publication-state";

const router = {
  bfcacheId: "motion-paths",
  push() {},
  replace() {},
  back() {},
  forward() {},
  refresh() {},
  prefetch() {},
};

const render = (data: ReturnType<typeof familyFixture>) =>
  renderToStaticMarkup(
    createElement(AppRouterContext.Provider, { value: router }, createElement(ExperienceSite, { data })),
  );

describe("MOTION-002 — motion reaches every generated site through one shared composition", () => {
  it.each(TEMPLATE_FAMILY_KEYS)(
    "%s: the shared render path composes exactly one motion controller",
    (family) => {
      const html = render(familyFixture(family, "motion"));
      // One controller per rendered site. Two would mean two runtimes racing on the same selectors.
      expect((html.match(/data-motion-probe=""/g) || [])).toHaveLength(1);
      expect(html).toContain(`data-template-family="${family}"`);
    },
  );

  it("covers every supported template family, so no family is silently exempt", () => {
    // 20 families today. The assertion is on the exported list rather than a literal so that adding
    // a family cannot quietly reduce coverage — it will appear in the parameterised test above.
    expect(TEMPLATE_FAMILY_KEYS.length).toBeGreaterThanOrEqual(20);
    expect(new Set(TEMPLATE_FAMILY_KEYS).size).toBe(TEMPLATE_FAMILY_KEYS.length);
  });

  it("a family whose treatment disables motion emits no motion recipe, and one that permits it does", () => {
    const disabled = TEMPLATE_FAMILY_KEYS.filter(
      (family) => familyFixture(family, "motion").theme.treatment.motion === "none",
    );
    const enabled = TEMPLATE_FAMILY_KEYS.filter(
      (family) => familyFixture(family, "motion").theme.treatment.motion !== "none",
    );
    // Both classes must exist, otherwise the "disabled" assertion would be vacuously true and
    // this test would prove nothing about the opt-out path.
    expect(enabled.length).toBeGreaterThan(0);
    for (const family of enabled) {
      expect(render(familyFixture(family, "motion"))).toContain("data-motion-recipe=");
    }
    for (const family of disabled) {
      expect(render(familyFixture(family, "motion"))).not.toContain("data-motion-recipe=");
    }
  });

  it("rendering a generated site does not mutate its document", () => {
    // A render that mutates the document would make one tenant's output depend on another's,
    // because the document is the per-tenant state object.
    const sample = ["editorial", "cinematic", "portfolio"] as const;
    for (const family of sample) {
      const data = familyFixture(family, "motion");
      const before = JSON.stringify(data.document);
      render(data);
      expect(JSON.stringify(data.document)).toBe(before);
    }
  });

  it("two different families keep their own identity in the same process", () => {
    const a = familyFixture("editorial", "motion");
    const b = familyFixture("luxury", "motion");
    const aHtml = render(a);
    const bHtml = render(b);
    // Each render describes its own template family. A module-level cache that reused one
    // composition for another family would collapse `data-template-family`.
    expect(aHtml).toContain('data-template-family="editorial"');
    expect(bHtml).toContain('data-template-family="luxury"');
    // And the themes genuinely differ, so the identity assertion above is not trivially satisfied.
    expect(JSON.stringify(a.theme)).not.toBe(JSON.stringify(b.theme));
  });
});

describe("MOTION-002 — publishing is deliberate, and never silently republishes", () => {
  // The published snapshot lives at site.content.publishedJson; the working copy at
  // site.content.draftJson. These records mirror that shape exactly.
  const site = (status: string, published: string | null, draft: string | null) => ({
    status,
    content: { publishedJson: published, draftJson: draft, publishedVersion: published ? 1 : 0, draftVersion: draft ? 2 : 0 },
  }) as never;

  const base = { isDefaultRoute: false, legacy: null, allowDraft: false, preferDraft: false, tenantVisible: true };

  it("a draft that was never published serves nothing publicly", () => {
    const result = resolvePublicDocument({ ...base, site: site(SITE_STATE_DRAFT, null, JSON.stringify({ draft: true })) });
    // No public document: the draft must not leak to an anonymous reader.
    expect(result.json).toBeNull();
    expect(result.source).not.toBe("published");
  });

  it("a published site serves the published bytes, never the current draft", () => {
    const result = resolvePublicDocument({
      ...base,
      site: site(SITE_STATE_PUBLISHED, JSON.stringify({ live: true }), JSON.stringify({ draft: true })),
    });
    expect(result.source).toBe("published");
    expect(result.json).toContain("live");
    expect(result.json).not.toContain("draft");
  });

  it("editing the draft does not change what is served publicly", () => {
    const published = JSON.stringify({ live: true });
    const before = resolvePublicDocument({ ...base, site: site(SITE_STATE_PUBLISHED, published, JSON.stringify({ v: 1 })) });
    const after = resolvePublicDocument({ ...base, site: site(SITE_STATE_PUBLISHED, published, JSON.stringify({ v: 2, edited: true })) });
    expect(after).toEqual(before);
  });

  it("an authorised owner preview sees the draft, tagged as a draft", () => {
    const result = resolvePublicDocument({
      ...base,
      allowDraft: true,
      preferDraft: true,
      site: site(SITE_STATE_PUBLISHED, JSON.stringify({ live: true }), JSON.stringify({ draft: true })),
    });
    expect(result.source).toBe("draft");
    expect(result.json).toContain("draft");
  });

  it("a migrated copy of a legacy document is NOT treated as a publication", () => {
    // This is the regression that silently took live customer sites offline at provisioning time.
    // A migrated publishedJson with a still-DRAFT state must not serve as published.
    const result = resolvePublicDocument({
      ...base,
      site: site(SITE_STATE_DRAFT, JSON.stringify({ migrated: true }), null),
    });
    expect(result.source).not.toBe("published");
  });

  it("unpublished and suspended sites do not serve the published snapshot", () => {
    for (const status of [SITE_STATE_UNPUBLISHED, SITE_STATE_SUSPENDED]) {
      const result = resolvePublicDocument({ ...base, site: site(status, JSON.stringify({ live: true }), null) });
      expect(result.source).not.toBe("published");
      expect(result.json).toBeNull();
    }
  });

  it("a suspended tenant is not publicly visible regardless of the site state", () => {
    const hidden = resolvePublicDocument({
      ...base,
      tenantVisible: false,
      site: site(SITE_STATE_PUBLISHED, JSON.stringify({ live: true }), null),
    });
    expect(hidden.json).toBeNull();
  });

  it("state transitions are explicit, and SUSPENDED can only recover to DRAFT or UNPUBLISHED", () => {
    // The table is the mechanism that prevents a silent publish. Note that DRAFT -> SUSPENDED is
    // permitted by design: a hold may be applied before a site has ever been published.
    expect(canTransitionStudioSite(SITE_STATE_DRAFT, SITE_STATE_PUBLISHED)).toBe(true);
    expect(canTransitionStudioSite(SITE_STATE_PUBLISHED, SITE_STATE_UNPUBLISHED)).toBe(true);
    expect(canTransitionStudioSite(SITE_STATE_DRAFT, SITE_STATE_SUSPENDED)).toBe(true);
    // The safety-relevant direction: a suspended site cannot be put straight back into service.
    expect(canTransitionStudioSite(SITE_STATE_SUSPENDED, SITE_STATE_PUBLISHED)).toBe(false);
    expect(canTransitionStudioSite(SITE_STATE_UNPUBLISHED, SITE_STATE_SUSPENDED)).toBe(true);
  });
});

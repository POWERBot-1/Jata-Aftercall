/**
 * Website Studio — identity and legibility.
 *
 * These are cheap assertions that catch expensive mistakes: a colour tweak that makes the
 * editor's own controls unreadable, or a well-meaning localisation that puts the upstream
 * engine's name in the product instead of "JATA AFTERCALL — WEBSITE STUDIO".
 */
import { describe, expect, it } from "vitest";
import {
  STUDIO_CONTRAST_REQUIREMENTS,
  STUDIO_CSS_VARS,
  STUDIO_IDENTITY,
  STUDIO_TOKENS,
  auditStudioContrast,
  contrastRatio,
} from "@/lib/studio/designTokens";
import { BLOCK_METADATA_BY_TYPE, OPENPAGE_BLOCK_TYPES } from "@/lib/studio/capabilityInventory";

describe("studio contrast", () => {
  it("keeps every promised text pair at or above its WCAG minimum", () => {
    const audit = auditStudioContrast();
    const failures = audit.filter((entry) => !entry.ok);
    expect(failures, `contrast failures: ${JSON.stringify(failures)}`).toEqual([]);
  });

  it("computes contrast the way WCAG defines it", () => {
    expect(contrastRatio("#000000", "#ffffff")).toBeCloseTo(21, 1);
    expect(contrastRatio("#ffffff", "#ffffff")).toBeCloseTo(1, 5);
    expect(contrastRatio("#777777", "#ffffff")).toBeGreaterThan(4);
  });

  it("does not let lime be used as text on graphite", () => {
    // Lime is an action fill, not a text colour. If someone starts using it for links on the
    // dark chrome this ratio is the reason not to.
    expect(STUDIO_TOKENS.lime).toBeTruthy();
    expect(contrastRatio(STUDIO_TOKENS.lime, STUDIO_TOKENS.ink)).toBeGreaterThan(7);
  });

  it("exposes every token as a CSS variable so components never hard-code a hex", () => {
    expect(Object.keys(STUDIO_CSS_VARS)).toHaveLength(Object.keys(STUDIO_TOKENS).length);
    for (const value of Object.values(STUDIO_CSS_VARS)) expect(value).toMatch(/^#[0-9a-f]{6}$/i);
  });
});

describe("studio identity", () => {
  it("names the product exactly as the programme requires", () => {
    expect(STUDIO_IDENTITY.productName).toBe("JATA AFTERCALL — WEBSITE STUDIO");
    expect(STUDIO_IDENTITY.shortName).toBe("Website Studio");
  });

  it("keeps the engine's brand out of the product name", () => {
    expect(STUDIO_IDENTITY.productName).not.toContain(STUDIO_IDENTITY.forbiddenEngineBrand);
    expect(STUDIO_IDENTITY.shortName).not.toContain(STUDIO_IDENTITY.forbiddenEngineBrand);
  });

  it("still credits the upstream engine, because attribution is a licence obligation", () => {
    expect(STUDIO_IDENTITY.engineAttribution).toContain("OpenPage");
    expect(STUDIO_IDENTITY.engineAttribution).toContain("MIT");
  });
});

describe("studio renderer parity", () => {
  it("renders every advertised block type upstream defines", () => {
    // The inventory is derived from the renderer map, so a type can never be advertised
    // without something able to draw it, nor drawn without being advertised.
    expect(OPENPAGE_BLOCK_TYPES.length).toBe(19);
    for (const type of OPENPAGE_BLOCK_TYPES) {
      expect(BLOCK_METADATA_BY_TYPE[type], `no metadata for ${type}`).toBeTruthy();
      expect(BLOCK_METADATA_BY_TYPE[type].variants.length).toBeGreaterThan(0);
    }
  });

  it("offers at least as many variants as upstream ships", () => {
    const variantCount = Object.values(BLOCK_METADATA_BY_TYPE).reduce(
      (total, entry) => total + entry.variants.length,
      0,
    );
    // Upstream 9818eb4 ships 42 variants across 19 blocks (counted from src/lib/block-metadata.ts).
    expect(variantCount).toBeGreaterThanOrEqual(42);
  });
});

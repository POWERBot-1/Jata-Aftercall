#!/usr/bin/env node
/**
 * MOTION baseline capture — six owner-mandated viewports, every supported template family.
 *
 * WHY THIS EXISTS
 * ---------------
 * MOTION-003/004/017 were blocked because no baseline for *this head* existed, and MOTION-012/013
 * because no authoritative capture set had been established. The programme completion register
 * records a documented selection process; this script is the capture half of it.
 *
 * It captures a **server-rendered** document per family per viewport. That is a real browser
 * rendering real application markup through the real storefront composition — not a screenshot of a
 * mock. What it is NOT: an authenticated journey, a recording, or an independent inspection. Those
 * are separate requirements and are marked NOT TESTED in the register.
 *
 * HONESTY RULES ENFORCED HERE
 * ---------------------------
 *   1. Every capture records the exact commit it was taken from. A capture whose commit cannot be
 *      resolved is an error, not a blank field.
 *   2. Captures are dated and labelled generated evidence. Nothing produced here may be described as
 *      a historical baseline; the register says so explicitly and the manifest carries `generatedAt`.
 *   3. A missing browser exits 2 (NOT RUN). It never exits 0 having captured nothing.
 *   4. If a viewport produces no image, that is a failure, not a skipped row.
 *
 * USAGE
 *   CHROME_PATH=/path/to/chrome node scripts/browser/motion-family-baseline.check.mjs
 *   SHOT_DIR=docs/agents/evidence/motion-baseline-2026-12-09 \
 *   CHROME_LIBS=/tmp/chromium-libs/lib  (optional; prepended to LD_LIBRARY_PATH)
 *
 * EXIT CODES
 *   0  every family captured at every viewport
 *   1  a capture failed after the browser started
 *   2  NOT RUN — no usable browser
 */
import puppeteer from "puppeteer-core";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** Owner-mandated viewports, verbatim from the register (§032 "Required application viewport tests"). */
export const VIEWPORTS = [
  { name: "320x568", width: 320, height: 568 },
  { name: "360x800", width: 360, height: 800 },
  { name: "390x844", width: 390, height: 844 },
  { name: "430x932", width: 430, height: 932 },
  { name: "768x1024", width: 768, height: 1024 },
  { name: "1366x768", width: 1366, height: 768 },
];

const executablePath = process.env.CHROME_PATH;
if (!executablePath || !existsSync(executablePath)) {
  console.error("Browser missing: motion baseline capture NOT RUN. Set CHROME_PATH to a real Chrome/Chromium.");
  process.exit(2);
}

const shotDir = process.env.SHOT_DIR;
if (!shotDir) {
  console.error("SHOT_DIR is required so evidence is never silently discarded.");
  process.exit(2);
}

if (process.env.CHROME_LIBS) {
  process.env.LD_LIBRARY_PATH = [process.env.CHROME_LIBS, process.env.LD_LIBRARY_PATH].filter(Boolean).join(":");
}

function gitCommit() {
  try {
    return execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();
  } catch {
    return null;
  }
}

const commit = gitCommit();
if (!commit) {
  // A capture that cannot name its commit cannot be compared to anything later.
  console.error("Cannot resolve the commit being captured (git rev-parse HEAD failed). Refusing to write unattributable evidence.");
  process.exit(2);
}

mkdirSync(shotDir, { recursive: true });

async function main(): Promise<void> {
  const { TEMPLATE_FAMILY_KEYS } = await import("@/lib/experience/templateFamilies").catch(async () => {
    // Fall back to reading the exported list without a TS loader.
    const { readFileSync } = await import("node:fs");
    const source = readFileSync("lib/experience/templateFamilies.ts", "utf8");
    const match = source.match(/TEMPLATE_FAMILY_KEYS\s*=\s*\[([\s\S]*?)\]/);
    return { TEMPLATE_FAMILY_KEYS: match ? [...match[1].matchAll(/"([a-z0-9-]+)"/g)].map((m) => m[1]) : [] };
  });

  if (!TEMPLATE_FAMILY_KEYS.length) {
    console.error("No template families resolved. Refusing to claim coverage of an empty set.");
    process.exit(1);
  }

  /**
   * Render one family to static markup through the real composition.
   *
   * Deliberately uses react-dom/server rather than a live server: `next build` cannot run in this
   * environment (fail-closed prisma generate needs an unreachable engine host), but the composition
   * itself is pure and renders identically. The limitation is recorded in the manifest.
   */
  async function renderFamily(family: string) {
    const { createElement } = await import("react");
    const { renderToStaticMarkup } = await import("react-dom/server");
    const { AppRouterContext } = await import("next/dist/shared/lib/app-router-context.shared-runtime");
    const { familyFixture } = await import("@/app/dev/motion-preview/fixture");
    const { ExperienceSite } = await import("@/components/storefront/ExperienceSite");
    const router = { bfcacheId: "capture", push() {}, replace() {}, back() {}, forward() {}, refresh() {}, prefetch() {} };
    const data = familyFixture(family as never, "motion");
    const html = renderToStaticMarkup(
      createElement(AppRouterContext.Provider, { value: router }, createElement(ExperienceSite, { data })),
    );
    return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${family} — motion baseline</title><style>html,body{margin:0;padding:0}img{max-width:100%}</style></head><body>${html}</body></html>`;
  }

  const browser = await puppeteer.launch({
    executablePath,
    headless: true,
    args: [
      "--no-sandbox",
      "--disable-gpu",
      "--disable-dev-shm-usage",
      "--disable-setuid-sandbox",
      "--disable-crash-reporter",
      "--font-render-hinting=none",
    ],
  });

  const manifest: {
    kind: string;
    generatedAt: string;
    commit: string | null;
    historical: boolean;
    viewports: typeof VIEWPORTS;
    families: string[];
    captures: Array<Record<string, unknown>>;
    limitations: string[];
    summary?: Record<string, number>;
  } = {
    kind: "motion-family-baseline",
    generatedAt: new Date().toISOString(),
    commit,
    /** Explicitly NOT a historical baseline. The register forbids representing new evidence as old. */
    historical: false,
    viewports: VIEWPORTS,
    families: [],
    captures: [],
    limitations: [
      "Server-rendered document captured in a real browser; not an authenticated journey.",
      "Not a recording; the register's recording requirement is NOT TESTED by this harness.",
      "Produced by the implementation author; this is evidence, not independent inspection.",
      "Chromium/Chrome from @sparticuz/chromium 158 when run in the authoring sandbox; CI uses its own Chrome.",
    ],
  };

  let failures = 0;
  try {
    const page = await browser.newPage();
    for (const family of TEMPLATE_FAMILY_KEYS) {
      manifest.families.push(family);
      const html = await renderFamily(family);
      for (const viewport of VIEWPORTS) {
        await page.setViewport({ width: viewport.width, height: viewport.height, deviceScaleFactor: 1 });
        // `setContent` replaces the document; `load` guarantees layout has run before the capture.
        await page.setContent(html, { waitUntil: "load" });
        const file = `${family}-${viewport.name}.jpg`;
        const path = join(shotDir, file);
        try {
          await page.screenshot({ path, type: "jpeg", quality: 82, fullPage: true });
          const overflow = await page.evaluate(() => ({
            scrollWidth: document.documentElement.scrollWidth,
            clientWidth: document.documentElement.clientWidth,
            motion: document.querySelectorAll("[data-motion-probe]").length,
            recipes: document.querySelectorAll("[data-motion-recipe]").length,
            recipeNames: [...document.querySelectorAll("[data-motion-recipe]")].slice(0, 12).map(
              (node) => node.getAttribute("data-motion-recipe"),
            ),
          }));
          manifest.captures.push({
            family,
            viewport: viewport.name,
            file,
            horizontalOverflow: overflow.scrollWidth - overflow.clientWidth,
            motionProbes: overflow.motion,
            motionRecipes: overflow.recipes,
            recipeNames: overflow.recipeNames,
          });
        } catch (error) {
          failures += 1;
          manifest.captures.push({ family, viewport: viewport.name, file: null, error: String(error.message).slice(0, 300) });
        }
      }
    }
  } finally {
    await browser.close();
  }

  const summary: Record<string, number> = {
    families: manifest.families.length,
    viewports: VIEWPORTS.length,
    expectedCaptures: manifest.families.length * VIEWPORTS.length,
    captured: manifest.captures.filter((c) => c.file).length,
    failed: failures,
    /** A viewport where the document is wider than the window is a layout regression, not a preference. */
    horizontalOverflowCaptures: manifest.captures.filter((c) => Number(c.horizontalOverflow ?? 0) > 0).length,
    capturesWithNoMotionController: manifest.captures.filter((c) => c.file && c.motionProbes === 0).length,
  };
  manifest.summary = summary;

  writeFileSync(join(shotDir, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`);
  writeFileSync(
    join(shotDir, "summary.log"),
    [
      `motion baseline — commit ${commit}`,
      `generatedAt ${manifest.generatedAt} (newly generated; NOT a historical baseline)`,
      `families ${manifest.summary.families}, viewports ${summary.viewports}`,
      `captured ${summary.captured}/${summary.expectedCaptures}, failed ${summary.failed}`,
      `captures with horizontal overflow: ${summary.horizontalOverflowCaptures}`,
      `captures with no motion controller: ${summary.capturesWithNoMotionController}`,
      "",
    ].join("\n"),
  );

  console.log(
    `captured ${summary.captured}/${summary.expectedCaptures} ` +
      `(${manifest.summary.families} families x ${summary.viewports} viewports), failed ${summary.failed}`,
  );

  // A capture run is only a PASS when it actually captured the whole matrix.
  if (failures || summary.captured !== summary.expectedCaptures) process.exit(1);
}

main().catch((error: unknown) => {
  console.error(`motion baseline capture failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
});

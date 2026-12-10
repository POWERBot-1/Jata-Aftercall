/**
 * JATA BOS PRO (`ERP_PRO`) in the public catalogue — homepage, /pricing and the shared helpers.
 *
 * The homepage keeps the seven helper-managed offers in their established order and appends
 * MJENGO OS as the eighth display-only card. The /pricing catalogue remains the seven offers:
 *   1. JATA Monthly — KES 149        5. Business POS — KES 499/month
 *   2. JATA Annual — KES 999         6. JATA BOS PRO — KES 3,000 per 30 days
 *   3. AI Business Front Desk        7. JATA Autopilot — KES 2,499/month
 *   4. Website Studio — KES 999        8. MJENGO OS — KES 2,000/month
 *
 * These tests pin that order (which is also the mobile reading order, since the grid is a single
 * column on phones), that MJENGO OS is eighth on the homepage but absent from /pricing's
 * helper-managed grid, and that BOS PRO appears exactly once per view, that its card links to
 * `/products/erp-pro`, that stored `PlanConfig` prices win over the documented fallback, and that
 * showing the product never makes `ERP_PRO` a payable choice or weakens any payment or
 * entitlement control.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

const state = vi.hoisted(() => ({
  plans: null as null | Array<Record<string, unknown>>,
  fail: false,
}));

vi.mock("@/lib/db", () => ({
  default: {
    planConfig: {
      findMany: vi.fn(async () => {
        if (state.fail) throw new Error("offline");
        return state.plans ?? [];
      }),
    },
    business: { findMany: vi.fn(async () => []) },
  },
}));
vi.mock("@/lib/auth", () => ({
  getSession: vi.fn(async () => null),
  requireSession: vi.fn(async () => null),
  SESSION_COOKIE_NAME: "jata_session",
}));

import HomePage from "@/app/page";
import PricingPage from "@/app/pricing/page";
import {
  ERP_PRO_FALLBACK_CARD,
  HOMEPAGE_PLAN_ORDER,
  homepagePlanCards,
  planDisplayName,
  publiclyListedPlans,
} from "@/lib/pricing";
import { ERP_PRO_PLAN_CARD, PLAN_BADGES, PLAN_INCLUDES, PLAN_ICONS } from "@/lib/landing";

const root = path.resolve(__dirname, "../..");
const read = (file: string) => readFileSync(path.join(root, file), "utf8");

/** The seven helper-managed offers, before the homepage-only MJENGO eighth card. */
const REQUIRED_ORDER = [
  "MONTHLY",
  "ANNUAL",
  "AI_BUSINESS_FRONT_DESK",
  "INTERACTIVE_BUSINESS",
  "BUSINESS_POS",
  "ERP_PRO",
  "JATA_AUTOPILOT",
];
const HOMEPAGE_REQUIRED_ORDER = [...REQUIRED_ORDER, "MJENGO_OS"];

const REQUIRED_NAMES = [
  "Monthly — KES 149/month",
  "Annual — KES 999/year",
  "AI Business Front Desk — KES 499/month",
  "Website Studio — KES 999/month",
  "JATA AFTERCALL — Business POS",
  "JATA BOS PRO",
  "JATA Autopilot — KES 2,499/month",
];

/** Full active catalogue as stored — the production-shape rows plus the ERP_PRO row. */
const STORED_ROWS = [
  { id: "p1", key: "MONTHLY", name: "Monthly — KES 149/month", priceKES: 149, durationDays: 30, isActive: true },
  { id: "p2", key: "ANNUAL", name: "Annual — KES 999/year", priceKES: 999, durationDays: 365, isActive: true },
  { id: "p3", key: "AI_BUSINESS_FRONT_DESK", name: "AI Business Front Desk — KES 499/month", priceKES: 499, durationDays: 30, isActive: true },
  { id: "p4", key: "INTERACTIVE_BUSINESS", name: "Interactive Business — KES 999/month", priceKES: 999, durationDays: 30, isActive: true },
  { id: "p5", key: "BUSINESS_POS", name: "JATA AFTERCALL — Business POS — KES 499/month", priceKES: 499, durationDays: 30, isActive: true },
  { id: "p6", key: "ERP_PRO", name: "POS / ERP - PRO", priceKES: 3000, durationDays: 30, isActive: true },
  { id: "p7", key: "JATA_AUTOPILOT", name: "JATA Autopilot — KES 2,499/month", priceKES: 2499, durationDays: 30, isActive: true },
  { id: "p8", key: "MJENGO_OS", name: "MJENGO OS — Business Management — KES 2,000/month", priceKES: 2000, durationDays: 30, isActive: true },
];

const STORED_ROWS_WITH_FRONT_DESK_TIERS = [
  ...STORED_ROWS,
  { id: "p9", key: "AI_FRONT_DESK_STANDARD", name: "Front Desk Standard", priceKES: 999, durationDays: 30, isActive: true },
  { id: "p10", key: "AI_FRONT_DESK_PRO", name: "Front Desk Pro", priceKES: 1999, durationDays: 30, isActive: true },
];

const planCards = (html: string) =>
  [...html.matchAll(/<article class="lp-plan"[^>]*data-plan="([A-Z_]+)"[^>]*>([\s\S]*?)<\/article>/g)].map((match) => ({
    key: match[1],
    inner: match[2],
  }));

const renderHome = async () => renderToStaticMarkup(await HomePage());
const renderPricing = async () => renderToStaticMarkup(await PricingPage());

describe("homepage: the eight products in the exact mobile-first order", () => {
  it("renders the seven offers followed by MJENGO OS as the eighth card in one grid", async () => {
    state.fail = false;
    state.plans = STORED_ROWS;
    const html = await renderHome();
    const cards = planCards(html);

    expect(cards.map((card) => card.key)).toEqual(HOMEPAGE_REQUIRED_ORDER);
    expect(html.match(/class="lp-plans"/g)).toHaveLength(1);
    expect(html).toContain('data-plan-count="8"');
    // Names appear in the required order (first occurrence in the grid).
    const positions = REQUIRED_NAMES.map((name) => html.indexOf(name));
    expect(positions.every((index) => index >= 0)).toBe(true);
    expect(positions).toEqual([...positions].sort((a, b) => a - b));
  });

  it("keeps the same order when the database is unavailable (fallback fill)", async () => {
    state.fail = true;
    try {
      const html = await renderHome();
      expect(planCards(html).map((card) => card.key)).toEqual(HOMEPAGE_REQUIRED_ORDER);
    } finally {
      state.fail = false;
    }
  });

  it("renders MJENGO OS eighth with its construction icon, stored price and separate product CTA", async () => {
    state.fail = false;
    state.plans = STORED_ROWS;
    const html = await renderHome();
    const cards = planCards(html);
    const mjengo = cards.find((card) => card.key === "MJENGO_OS");
    expect(cards.at(-1)?.key).toBe("MJENGO_OS");
    expect(mjengo).toBeTruthy();
    expect(mjengo!.inner).toContain("MJENGO OS");
    expect(mjengo!.inner).toContain("Construction &amp; operations");
    expect(mjengo!.inner).toContain('class="lp-plan__icon"');
    expect(mjengo!.inner).toMatch(/lp-plan__icon"[^>]*>\s*<svg/);
    expect(mjengo!.inner).toContain("KES 2,000");
    expect(mjengo!.inner).toContain("per 30 days");
    expect(mjengo!.inner).toContain("Projects, jobs and materials");
    expect(mjengo!.inner).toContain("Workforce, accounting and reports");
    expect(mjengo!.inner).toContain('href="/products/mjengo-os"');
    expect(mjengo!.inner).not.toContain("/register");
    expect(mjengo!.inner).not.toContain("/checkout");
  });


  it("keeps optional Front Desk Standard/Pro tiers in their own family block, preserving MJENGO as icon eight", async () => {
    state.fail = false;
    state.plans = STORED_ROWS_WITH_FRONT_DESK_TIERS;
    const html = await renderHome();
    expect(planCards(html).map((card) => card.key)).toEqual(HOMEPAGE_REQUIRED_ORDER);
    expect(html).toContain('data-tier="AI_FRONT_DESK_STANDARD"');
    expect(html).toContain('data-tier="AI_FRONT_DESK_PRO"');
    expect(html).not.toContain('data-plan="AI_FRONT_DESK_STANDARD"');
    expect(html).not.toContain('data-plan="AI_FRONT_DESK_PRO"');
    expect(html).toContain('data-plan-count="8"');
  });
  it("is the mobile reading order: one column by default, DOM order = visual order, no CSS reordering", () => {
    const styles = read("app/globals.css");
    const gridBlock = styles.slice(styles.indexOf(".lp-pricing .lp-plans {"), styles.indexOf(".lp-plan {"));
    // Below 620px (i.e. 320/360/390/430) the grid is exactly one column.
    expect(gridBlock).toContain("grid-template-columns: minmax(0, 1fr)");
    // Two columns only from 620px, three-across only from 1080px — never below.
    expect(styles).toContain("@media (min-width: 620px) { .lp-pricing .lp-plans { grid-template-columns: repeat(2, minmax(0, 1fr)); } }");
    expect(styles).toContain("@media (min-width: 1080px) {");
    expect(styles).toContain('.lp-pricing .lp-plans[data-plan-count="8"] .lp-plan:nth-child(7)');
    expect(styles).toContain('.lp-pricing .lp-plans[data-plan-count="8"] .lp-plan:nth-child(8)');
    // No `order:` rule may reshuffle cards away from DOM order.
    expect(styles).not.toMatch(/\.lp-plan[^{]*\{\s*[^}]*\border\s*:/);
  });
});

describe("homepage: JATA BOS PRO card", () => {
  it("appears exactly once, with its own ledger icon, name and subtitle", async () => {
    state.fail = false;
    state.plans = STORED_ROWS;
    const html = await renderHome();
    const cards = planCards(html);
    const erpCards = cards.filter((card) => card.key === "ERP_PRO");
    expect(erpCards).toHaveLength(1);
    const erp = erpCards[0].inner;

    expect(erp).toContain("JATA BOS PRO");
    expect(erp).toContain(ERP_PRO_PLAN_CARD.subtitle);
    expect(erp).toContain("lp-plan__icon");
    expect(erp).toMatch(/lp-plan__icon"[^>]*>\s*<svg/);
    // Exactly one card is BOS PRO in the whole page.
    expect(html.match(/data-plan="ERP_PRO"/g)).toHaveLength(1);
  });

  it("links to /products/erp-pro and never to the business-page checkout", async () => {
    const html = await renderHome();
    const erp = planCards(html).find((card) => card.key === "ERP_PRO")!.inner;
    const hrefs = [...erp.matchAll(/href="([^"]*)"/g)].map((match) => match[1]);
    expect(hrefs).toEqual(["/products/erp-pro"]);
    expect(erp).toContain("Explore JATA BOS PRO");
    expect(erp).not.toContain("/checkout");
    expect(erp).not.toContain("/register");
  });

  it("shows the stored price and billing period — KES 3,000 per 30 days — and states the exclusions", async () => {
    const html = await renderHome();
    const erp = planCards(html).find((card) => card.key === "ERP_PRO")!.inner;
    expect(erp).toContain(">KES 3,000<");
    expect(erp).toContain("per 30 days");
    expect(erp).toContain("SMS and WhatsApp usage charges");
    expect(erp).toMatch(/eTIMS submission is not claimed as certified/i);
  });

  it("renames the customer-facing product even when the stored name is the legacy one", () => {
    expect(planDisplayName({ key: "ERP_PRO", name: "POS / ERP - PRO" })).toBe("JATA BOS PRO");
    expect(planDisplayName({ key: "ERP_PRO", name: "JATA BOS PRO — Business Operating System Pro" })).toBe("JATA BOS PRO");
  });
});

describe("stored catalogue pricing beats the fallback", () => {
  it("uses the stored price/duration when the ERP_PRO row exists — never the hardcoded fallback", () => {
    const stored = { key: "ERP_PRO", name: "JATA BOS PRO", priceKES: 2500, durationDays: 30 };
    const cards = homepagePlanCards([...STORED_ROWS.filter((row) => row.key !== "ERP_PRO"), stored]);
    const erp = cards.find((card) => card.key === "ERP_PRO")!;
    expect(erp.priceKES).toBe(2500);
    expect(erp).not.toMatchObject({ priceKES: ERP_PRO_FALLBACK_CARD.priceKES });
  });

  it("uses the documented KES 3,000 / 30 days fallback only when the stored row is unavailable or inactive", () => {
    // Unavailable: no ERP_PRO row in the list the pages read.
    const withoutRow = homepagePlanCards(STORED_ROWS.filter((row) => row.key !== "ERP_PRO"));
    expect(withoutRow.find((card) => card.key === "ERP_PRO")).toMatchObject({ key: "ERP_PRO", priceKES: 3000, durationDays: 30 });
    // Inactive rows are excluded by the pages' `where: { isActive: true }` read, so the list the
    // helper receives has no ERP_PRO row — the same fallback path.
    const activeOnly = STORED_ROWS.filter((row) => row.key !== "ERP_PRO");
    expect(homepagePlanCards(activeOnly).find((card) => card.key === "ERP_PRO")!.priceKES).toBe(3000);
    // BOS PRO appears exactly once whether filled from storage or from the fallback.
    expect(withoutRow.filter((card) => card.key === "ERP_PRO")).toHaveLength(1);
  });

  it("renders the stored price on the homepage when it differs from the canonical term", async () => {
    state.plans = STORED_ROWS.map((row) => (row.key === "ERP_PRO" ? { ...row, priceKES: 2750 } : row));
    const html = await renderHome();
    const erp = planCards(html).find((card) => card.key === "ERP_PRO")!.inner;
    expect(erp).toContain(">KES 2,750<");
    expect(erp).not.toContain(">KES 3,000<");
    state.plans = STORED_ROWS;
  });
});

describe("public /pricing shows every offer", () => {
  it("lists all seven offers in the marketing order, each with price, period and a details link", async () => {
    state.fail = false;
    state.plans = STORED_ROWS;
    const html = await renderPricing();

    for (const name of REQUIRED_NAMES) {
      expect(html, name).toContain(name);
    }
    // Exactly one BOS PRO card, and it points at its product page.
    expect(html.match(/data-plan="ERP_PRO"/g)).toHaveLength(1);
    expect(html).toContain('href="/products/erp-pro"');
    expect(html).toContain("KES 3,000 per 30 days");
    // Offer order in the DOM matches the required order.
    const positions = REQUIRED_ORDER.map((key) => html.indexOf(`data-plan="${key}"`));
    expect(positions.every((index) => index >= 0)).toBe(true);
    expect(positions).toEqual([...positions].sort((a, b) => a - b));
  });

  it("distinguishes ordinary subscriptions from separate products and states exclusions and activation rules", async () => {
    const html = await renderPricing();
    expect(html).toMatch(/Subscription · pay from your dashboard/);
    expect(html).toMatch(/Separate product · purchased in the Business POS workspace/);
    expect(html).toMatch(/Separate product · purchased in the ERP workspace/);
    expect(html).toContain("Showing an offer never activates it");
    expect(html).toContain("SMS and WhatsApp usage charges");
    expect(html).toContain("KRA eTIMS certification or integrator fees");
    expect(html).toMatch(/not claimed as certified or operational/i);
  });

  it("is mobile-scannable: stacked cards, no wide comparison table that needs horizontal scrolling", async () => {
    const html = await renderPricing();
    expect(html).not.toContain("mk-table");
    expect(html).toContain('class="mk-grid"');
    // Seven plan cards in the owner grid plus the four AI Front Desk 2.0 tier cards in the
    // family block (complete package family on every customer surface) — eleven stacked
    // Seven owner offer cards + four AI Front Desk tier cards + the MJENGO OS plan card;
    // all remain stacked cards, never a wide comparison table.
    expect(html.match(/class="mk-card"/g)).toHaveLength(12);
    expect(html.match(/data-plan="/g)).toHaveLength(7);
    expect(html.match(/data-tier="/g)).toHaveLength(4);
  });

  it("keeps the catalogue on one authoritative helper shared with the homepage", () => {
    expect(read("app/pricing/page.tsx")).toContain("homepagePlanCards");
    expect(read("app/products/page.tsx")).toContain("homepagePlanCards");
  });
});

describe("ERP_PRO stays out of every payable list and every purchase control stays in place", () => {
  it("is never a publicly listed (payable) plan", () => {
    expect(publiclyListedPlans(STORED_ROWS).map((plan) => plan.key)).toEqual([
      "MONTHLY",
      "ANNUAL",
      "AI_BUSINESS_FRONT_DESK",
      "INTERACTIVE_BUSINESS",
    ]);
    expect(publiclyListedPlans(STORED_ROWS).map((plan) => plan.key)).not.toContain("ERP_PRO");
  });

  it("never reaches onboarding or the subscription payable list, only the marketing catalogue", () => {
    const onboarding = read("app/onboarding/page.tsx");
    const subscription = read("app/dashboard/subscription/page.tsx");
    expect(onboarding).toContain("publiclyListedPlans");
    expect(subscription).toContain("publiclyListedPlans");
    // The payable card list comes from the filtered list; the full catalogue is a separate section.
    expect(subscription).toContain("Every JATA AFTERCALL offer");
  });

  it("checkout still validates plan pricing server-side and refuses foreign keys", () => {
    const checkout = read("app/api/checkout/route.ts");
    expect(checkout).toContain("assertPosPlanPricing");
    expect(checkout).toContain("assertAutopilotPlanPricing");
    expect(checkout).toContain("assertInteractivePlanPricing");
    expect(checkout).toContain('fail(400, "PLAN_NOT_ALLOWED"');
    // The BOS PRO card and product page never link into the business-page checkout.
    expect(read("app/page.tsx")).not.toContain("/checkout");
    expect(read("app/products/[slug]/page.tsx")).not.toContain("/checkout");
  });

  it("keeps webhook signature verification, idempotency and the ERP feature flag untouched", () => {
    const webhook = read("app/api/paystack/webhook/route.ts");
    expect(webhook).toContain("verifyWebhookSignature");
    expect(webhook).toContain("isWebhookProcessed");
    expect(webhook).toContain("activateSubscriptionForPayment");
    const entitlement = read("lib/erp/entitlement.ts");
    expect(entitlement).toContain("ERP_PRO_ENABLED");
    expect(entitlement).toContain('export const ERP_PLAN_KEY = "ERP_PRO"');
    expect(entitlement).toContain("assertErpPlanPricing");
    // The purchase flow still requires the stored plan row — the marketing fallback never feeds it.
    const actions = read("app/dashboard/erp/[businessId]/actions.ts");
    expect(actions).toContain("has not been configured on this deployment yet. Nothing was charged.");
  });
});

describe("the other products keep their prices and destinations", () => {
  it("Business POS keeps KES 499/month and /dashboard/pos; JATA Autopilot keeps KES 2,499/month and /dashboard/autopilot", async () => {
    state.plans = STORED_ROWS;
    const html = await renderHome();
    const cards = planCards(html);
    const pos = cards.find((card) => card.key === "BUSINESS_POS")!.inner;
    const autopilot = cards.find((card) => card.key === "JATA_AUTOPILOT")!.inner;

    expect(pos).toContain(">KES 499<");
    expect(pos).toContain("per 30 days");
    expect(pos).toContain('href="/dashboard/pos"');
    expect(autopilot).toContain(">KES 2,499<");
    expect(autopilot).toContain("per 30 days");
    expect(autopilot).toContain('href="/dashboard/autopilot"');
  });

  it("AI Business Front Desk and Website Studio keep their prices and /register destinations", async () => {
    const html = await renderHome();
    const cards = planCards(html);
    const ai = cards.find((card) => card.key === "AI_BUSINESS_FRONT_DESK")!.inner;
    const studio = cards.find((card) => card.key === "INTERACTIVE_BUSINESS")!.inner;

    expect(ai).toContain(">KES 499<");
    expect(ai).toContain('href="/register"');
    expect(studio).toContain(">KES 999<");
    expect(studio).toContain("Website Studio — KES 999/month");
    expect(studio).toContain('href="/register"');
  });

  it("keeps the page-plan includes and badges free of the separate products", () => {
    expect(Object.keys(PLAN_INCLUDES)).toEqual([
      "MONTHLY",
      "ANNUAL",
      "AI_BUSINESS_FRONT_DESK",
      "AI_FRONT_DESK_STANDARD",
      "AI_FRONT_DESK_PRO",
      "AI_FRONT_DESK_VOICE",
      "INTERACTIVE_BUSINESS",
    ]);
    expect(Object.keys(PLAN_BADGES)).toEqual([
      "ANNUAL",
      "AI_BUSINESS_FRONT_DESK",
      "AI_FRONT_DESK_STANDARD",
      "AI_FRONT_DESK_PRO",
      "AI_FRONT_DESK_VOICE",
      "INTERACTIVE_BUSINESS",
    ]);
    expect(Object.keys(PLAN_ICONS)).toEqual([
      "MONTHLY",
      "ANNUAL",
      "AI_BUSINESS_FRONT_DESK",
      "AI_FRONT_DESK_STANDARD",
      "AI_FRONT_DESK_PRO",
      "AI_FRONT_DESK_VOICE",
      "INTERACTIVE_BUSINESS",
    ]);
    // The separate products still never appear as page-plan copy.
    expect(Object.keys(PLAN_INCLUDES)).not.toContain("BUSINESS_POS");
    expect(Object.keys(PLAN_INCLUDES)).not.toContain("ERP_PRO");
    expect(Object.keys(PLAN_INCLUDES)).not.toContain("JATA_AUTOPILOT");
  });
});

describe("the responsive grid rules cover 320–1366 without overflow regressions", () => {
  it("defines one column on phones, two on tablets and a stable three-across desktop grid", () => {
    const styles = read("app/globals.css");
    // 320/360/390/430: single column.
    expect(styles).toContain(".lp-pricing .lp-plans {\n  display: grid;\n  grid-template-columns: minmax(0, 1fr);");
    // 768: two columns. 1366: six tracks with every card spanning two (three across).
    expect(styles).toContain("repeat(2, minmax(0, 1fr))");
    expect(styles).toContain("repeat(6, minmax(0, 1fr))");
    expect(styles).toContain('.lp-pricing .lp-plans[data-plan-count="7"] .lp-plan:nth-child(7)');
    // Cards and buttons never overflow their box: the CTA is a full-width flex row with a
    // touch-sized minimum height, and long names wrap instead of clipping.
    expect(styles).toContain("overflow-wrap: anywhere");
    expect(styles).toMatch(/\.lp-plan__cta \{[^}]*min-height: 2\.9rem/);
  });

  it("pricing offer cards stack without a horizontal-scroll container", () => {
    const styles = read("app/globals.css");
    // mk-grid collapses to one column on narrow screens (minmax(min(100%, …))).
    expect(styles).toContain("grid-template-columns: repeat(auto-fit, minmax(min(100%, 15rem), 1fr))");
  });
});

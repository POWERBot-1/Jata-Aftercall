/**
 * Website Studio homepage visibility contract.
 *
 * Ensures Website Studio is discoverable across the public homepage surfaces:
 *   1. Main desktop and mobile navigation ("WEBSITE STUDIO" with icon → /products/website-studio).
 *   2. Dedicated Website Studio product card in the homepage catalogue section with
 *      "Open Website Studio" (→ /dashboard/studio) and "Explore Showcase"
 *      (→ /products/website-studio/showcase).
 *   3. Homepage footer Product navigation ("Website Studio" → /products/website-studio).
 *   4. Existing authentication/authorization guards, MJENGO OS, AI Front Desk, and the
 *      eight-card homepage pricing grid remain completely intact.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", () => ({
  default: {
    planConfig: {
      findMany: vi.fn(async () => [
        { id: "p1", key: "MONTHLY", name: "Monthly — KES 149/month", priceKES: 149, durationDays: 30, isActive: true },
        { id: "p2", key: "ANNUAL", name: "Annual — KES 999/year", priceKES: 999, durationDays: 365, isActive: true },
        { id: "p3", key: "AI_BUSINESS_FRONT_DESK", name: "AI Business Front Desk — KES 499/month", priceKES: 499, durationDays: 30, isActive: true },
        { id: "p4", key: "INTERACTIVE_BUSINESS", name: "Interactive Business — KES 999/month", priceKES: 999, durationDays: 30, isActive: true },
        { id: "p5", key: "BUSINESS_POS", name: "JATA AFTERCALL — Business POS — KES 499/month", priceKES: 499, durationDays: 30, isActive: true },
        { id: "p6", key: "ERP_PRO", name: "POS / ERP - PRO", priceKES: 3000, durationDays: 30, isActive: true },
        { id: "p7", key: "JATA_AUTOPILOT", name: "JATA Autopilot — KES 2,499/month", priceKES: 2499, durationDays: 30, isActive: true },
        { id: "p8", key: "MJENGO_OS", name: "MJENGO OS — Business Management — KES 2,000/month", priceKES: 2000, durationDays: 30, isActive: true },
      ]),
    },
    business: {
      findMany: vi.fn(async () => []),
    },
  },
}));

vi.mock("@/lib/auth", () => ({
  getSession: vi.fn(async () => null),
  requireSession: vi.fn(async () => null),
  SESSION_COOKIE_NAME: "jata_session",
}));

import HomePage from "@/app/page";
import { Navbar } from "@/components/Navbar";
import { LandingFooter } from "@/components/landing/FaqAndFooter";

const root = path.resolve(__dirname, "../..");
const read = (file: string) => readFileSync(path.join(root, file), "utf8");

describe("Website Studio homepage visibility", () => {
  it("renders WEBSITE STUDIO with an icon in both desktop and mobile homepage navigation", () => {
    for (const session of [null, { email: "owner@example.com", role: "USER" }]) {
      const html = renderToStaticMarkup(createElement(Navbar, { session }));
      const desktopMatch = html.match(/<div class="lp-nav__links">([\s\S]*?)<\/div>/);
      const mobileMatch = html.match(/<div class="lp-nav__panel">([\s\S]*?)<\/div>/);
      expect(desktopMatch, "desktop nav container").toBeTruthy();
      expect(mobileMatch, "mobile nav container").toBeTruthy();

      for (const [label, chunk] of [
        ["desktop", desktopMatch![1]],
        ["mobile", mobileMatch![1]],
      ] as const) {
        expect(chunk, `${label} WEBSITE STUDIO href`).toContain('href="/products/website-studio"');
        expect(chunk, `${label} WEBSITE STUDIO label`).toContain("WEBSITE STUDIO");
        expect(chunk, `${label} WEBSITE STUDIO icon`).toMatch(
          /href="\/products\/website-studio"[^>]*><span class="lp-nav__icon" aria-hidden="true"><svg[\s\S]*?<\/svg><\/span><span>WEBSITE STUDIO<\/span>/,
        );
        // Existing product navigation remains untouched.
        expect(chunk, `${label} Products`).toContain('href="/products"');
        expect(chunk, `${label} MJENGO OS`).toContain('href="/products/mjengo-os"');
      }
    }
  });

  it("renders the dedicated Website Studio product card with verified entry and showcase CTAs", async () => {
    const html = renderToStaticMarkup(await HomePage());
    const studioMatch = html.match(
      /<article class="lp-studio-card" data-product="WEBSITE_STUDIO"[^>]*>([\s\S]*?)<\/article>/,
    );
    expect(studioMatch, "dedicated Website Studio product card").toBeTruthy();
    const card = studioMatch![1];

    expect(card).toContain('id="website-studio-title"');
    expect(card).toContain("Website Studio");
    expect(card).toContain("multi-page business website");
    expect(card).toMatch(/lp-studio-card__icon" aria-hidden="true"><svg/);
    expect(card).toContain('href="/dashboard/studio"');
    expect(card).toContain("Open Website Studio");
    expect(card).toContain('href="/products/website-studio/showcase"');
    expect(card).toContain("Explore Showcase");

    // MJENGO OS, AI Front Desk, and the 8-card pricing grid stay intact.
    expect(html).toContain('data-product="MJENGO_OS"');
    expect(html).toContain('href="/products/mjengo-os"');
    expect(html).toContain('id="ai-front-desk-tiers"');
    expect(html).toContain('href="/products/ai-front-desk"');
    expect(html.match(/class="lp-plan"/g)).toHaveLength(8);
  });

  it("adds Website Studio to the homepage footer Product navigation without disturbing MJENGO OS", () => {
    const html = renderToStaticMarkup(createElement(LandingFooter, { availableDemoSlugs: [] }));
    const productNav = html.match(/<nav class="lp-footer__col" aria-label="Product">([\s\S]*?)<\/nav>/);
    expect(productNav, "Product footer navigation").toBeTruthy();
    expect(productNav![1]).toContain('<a href="/products/website-studio">Website Studio</a>');
    expect(productNav![1]).toContain('<a href="/products/mjengo-os">MJENGO OS</a>');
  });

  it("preserves authentication and authorization guards on the Website Studio entry route", () => {
    const dashboardLayout = read("app/dashboard/layout.tsx");
    const studioIndex = read("app/dashboard/studio/page.tsx");
    expect(dashboardLayout).toContain('if (!session) redirect("/login")');
    expect(studioIndex).toContain("if (!session) return null");
    expect(studioIndex).toContain('session.role === "ADMIN" ? {} : { ownerId: session.userId }');
  });
});

import { createElement } from "react";
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import AgentsPage from "@/app/agents/page";

describe("agent programme public entry", () => {
  it("links to the programme near the end of the homepage", () => {
    const home = readFileSync("app/page.tsx", "utf8");
    expect(home).toContain('href="/agents"');
    expect(home.indexOf('href="/agents"')).toBeGreaterThan(home.indexOf('id="pricing"'));
  });

  it("distinguishes implemented-but-disabled capabilities from unavailable sales and payouts", () => {
    const html = renderToStaticMarkup(createElement(AgentsPage));
    expect(html).toContain("Existing-account applications are available");
    expect(html).toContain("Phone ownership verification and administrator activation controls have been implemented");
    expect(html).toContain("Consent-based referral links and application attribution are also implemented behind disabled controls");
    expect(html).toContain("not referred business sales, verified payments or commission eligibility");
    expect(html).toContain("A full sales and earnings dashboard, verified commission accrual and payouts are not available");
    expect(html).toContain('href="/agents/apply"');
    expect(html).toContain('href="/privacy"');
    expect(html).toContain('href="/contact"');
  });
});

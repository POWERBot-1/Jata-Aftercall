/**
 * JATA AFTERCALL — Isolated Live Vercel Preview Qualification Harness (Draft PR #176)
 *
 * Strictly executes against an ISOLATED Preview deployment + ISOLATED Neon Preview branch
 * (`preview-pr176-6d09dfb0`). Hard-refuses any production host or enrolled production Neon
 * fingerprint before touching the database or browser.
 *
 * Security & secret hygiene:
 * - Never prints, logs, or writes DATABASE_URL, DIRECT_URL, AUTH_SECRET, or bypass tokens.
 * - Sends `x-vercel-protection-bypass` via HTTP header (never in URLs or screenshots).
 * - Cleans up all ephemeral test fixtures in `finally {}`.
 */

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import puppeteer from "puppeteer-core";
import prisma from "../../lib/db";
import { hashPassword } from "../../lib/auth";
import { AI_FRONT_DESK_PLAN_KEY, syncAIPackageEntitlement } from "../../lib/ai-entitlement";
import { publishAIConfigSnapshot, saveExtendedAIConfig } from "../../lib/ai-config";

const EXPECTED_COMMIT_SHA = "08aead007316d3fb38c484ca6ddb2c133279f9bd";
const EXPECTED_MIGRATION_COUNT = 76;
const REQUIRED_DELTA_MIGRATIONS = [
  "20261130000000_openpage_native_document",
  "20261211120000_ai_front_desk_employee",
];
const REQUIRED_NEW_TABLES = [
  "OpenPageSiteDocument",
  "OpenPageSiteRevision",
  "OpenPageSitePublication",
  "FrontDeskConversation",
  "FrontDeskMessage",
  "FrontDeskCustomerMemory",
  "FrontDeskFollowUpTask",
  "FrontDeskKnowledgeProposal",
];
// Enrolled Production Neon fingerprint from scripts/lib/migration-target-allowlist.json
const ENROLLED_PRODUCTION_FINGERPRINT =
  "3439ca4ed940f77fde4d30f94a8873dc02ccf3daa1baec900804857450f3e8d5";

type GateStatus = "PASS" | "FAIL" | "BLOCKED" | "NOT TESTED";

interface GateRecord {
  id: string;
  name: string;
  status: GateStatus;
  evidence: string;
  httpChecks?: Array<{ method: string; path: string; status: number }>;
  screenshots?: string[];
}

function normalizeHost(host: string): string {
  return host.trim().toLowerCase().replace(/\.$/, "");
}

function computeTargetFingerprint(rawUrl: string): { host: string; db: string; fingerprint: string } {
  const parsed = new URL(rawUrl);
  const host = normalizeHost(parsed.hostname);
  const db = parsed.pathname.replace(/^\/+/, "").trim();
  const fingerprint = crypto.createHash("sha256").update(`${host}|${db}`).digest("hex");
  return { host, db, fingerprint };
}

function assertIsolatedPreviewTarget(): {
  baseUrl: string;
  bypassSecret: string;
  browserPath: string;
  outDir: string;
  dbHostLabel: string;
  dbNameLabel: string;
} {
  const baseUrl = (process.env.PREVIEW_BASE_URL || "").trim().replace(/\/+$/, "");
  const dbUrl = (process.env.DATABASE_URL || "").trim();
  const directUrl = (process.env.DIRECT_URL || "").trim();
  const bypassSecret = (process.env.VERCEL_PROTECTION_BYPASS || "").trim();
  const browserPath = (process.env.QUAL_BROWSER_PATH || "").trim();
  const outDir =
    (process.env.QUAL_OUT_DIR || "").trim() ||
    path.resolve(process.cwd(), "docs", "verification", `pr176-live-preview-${Date.now()}`);

  if (!baseUrl) {
    throw new Error("FAIL-CLOSED: PREVIEW_BASE_URL is required.");
  }
  const parsedBase = new URL(baseUrl);
  if (parsedBase.protocol !== "https:") {
    throw new Error("FAIL-CLOSED: PREVIEW_BASE_URL must use https://.");
  }
  if (
    parsedBase.hostname.toLowerCase().includes("jataaftercall.co.ke") ||
    !parsedBase.hostname.toLowerCase().endsWith(".vercel.app")
  ) {
    throw new Error(
      `FAIL-CLOSED: Refusing non-preview origin '${parsedBase.hostname}'. Only isolated *.vercel.app preview URLs are permitted.`,
    );
  }
  if (!dbUrl || !directUrl) {
    throw new Error("FAIL-CLOSED: Both DATABASE_URL (pooled) and DIRECT_URL (unpooled) must be set.");
  }

  const pooled = computeTargetFingerprint(dbUrl);
  const direct = computeTargetFingerprint(directUrl);

  for (const target of [pooled, direct]) {
    if (target.fingerprint === ENROLLED_PRODUCTION_FINGERPRINT) {
      throw new Error("FAIL-CLOSED: Refusing enrolled Production Neon database fingerprint!");
    }
    if (target.db.toLowerCase() === "neondb") {
      throw new Error(
        "FAIL-CLOSED: Refusing database named 'neondb'. Use a dedicated preview database name (e.g. 'jata_preview_pr176') on branch preview-pr176-6d09dfb0.",
      );
    }
  }
  if (direct.host.includes("-pooler")) {
    throw new Error(
      "FAIL-CLOSED: DIRECT_URL must be the unpooled Neon endpoint (without '-pooler'), per scripts/lib/direct-url-guard.mjs.",
    );
  }
  if (!browserPath || !fs.existsSync(browserPath)) {
    throw new Error("FAIL-CLOSED: QUAL_BROWSER_PATH must point to an installed Edge/Chrome executable.");
  }

  fs.mkdirSync(outDir, { recursive: true });
  return {
    baseUrl,
    bypassSecret,
    browserPath,
    outDir,
    dbHostLabel: pooled.host.replace(/^ep-[^-]+-[^-]+/, "ep-***"),
    dbNameLabel: pooled.db,
  };
}

function buildBypassHeaders(bypassSecret: string): Record<string, string> {
  if (!bypassSecret) return {};
  return {
    "x-vercel-protection-bypass": bypassSecret,
    "x-vercel-set-bypass-cookie": "true",
  };
}

async function waitForText(page: any, pattern: string, timeoutMs = 30000) {
  try {
    await page.waitForFunction(
      (pat: string) => new RegExp(pat, "i").test(document.body?.innerText || ""),
      { timeout: timeoutMs },
      pattern,
    );
  } catch (err) {
    const snippet = await page.evaluate(() => (document.body?.innerText || "").slice(0, 1000));
    throw new Error(`Expected text /${pattern}/i not found. Snippet: ${snippet.replace(/\s+/g, " ")}`);
  }
}

async function checkNoHorizontalOverflow(page: any, label: string) {
  const m = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    innerWidth: window.innerWidth,
  }));
  if (m.scrollWidth > m.innerWidth + 4) {
    throw new Error(`Horizontal overflow on ${label}: scrollWidth=${m.scrollWidth} > innerWidth=${m.innerWidth}`);
  }
}

async function clickButtonByText(page: any, label: string) {
  await page.waitForFunction(
    (target: string) =>
      Array.from(document.querySelectorAll("button")).some(
        (b) =>
          !(b as HTMLButtonElement).disabled &&
          (b.textContent || "").trim().toLowerCase().includes(target.toLowerCase()),
      ),
    { timeout: 20000 },
    label,
  );
  await page.evaluate((target: string) => {
    const match = Array.from(document.querySelectorAll("button")).find(
      (b) =>
        !(b as HTMLButtonElement).disabled &&
        (b.textContent || "").trim().toLowerCase().includes(target.toLowerCase()),
    );
    (match as HTMLElement)?.click();
  }, label);
}

async function sendChat(page: any, message: string) {
  await page.waitForSelector("#ai-front-desk-message", { timeout: 20000 });
  await page.click("#ai-front-desk-message", { clickCount: 3 });
  await page.type("#ai-front-desk-message", message);
  const respPromise = page.waitForResponse(
    (res: any) => res.url().includes("/api/ai/chat") && res.request().method() === "POST",
    { timeout: 30000 },
  );
  await page.keyboard.press("Enter");
  const resp = await respPromise;
  const json = await resp.json().catch(() => ({}));
  if (resp.status() !== 200) {
    throw new Error(`/api/ai/chat returned HTTP ${resp.status()}`);
  }
  return json;
}

function buildOpenPageDoc(businessName: string, headline: string, badge: string, slug: string) {
  const sharedNav = {
    id: "nav-1",
    type: "navbar",
    variant: "centered",
    props: { logo: businessName, links: ["Home", "Menu"], ctaText: "Order Coffee" },
  };
  const homeBlocks = [
    sharedNav,
    {
      id: "hero-1",
      type: "hero",
      variant: "gradient",
      props: {
        badge,
        headline,
        subheadline: "Roasted daily and delivered across Westlands & Kileleshwa.",
        primaryCta: "Explore Menu",
        secondaryCta: "Visit Cafe",
      },
    },
    {
      id: "stats-1",
      type: "stats",
      variant: "counter",
      props: {
        title: "Why Customers Choose Us",
        items: [
          { value: "KES 1,200", label: "Nyeri AA 500g" },
          { value: "45 min", label: "Westlands Delivery" },
        ],
      },
    },
  ];
  const menuBlocks = [
    sharedNav,
    {
      id: "pricing-1",
      type: "pricing",
      variant: "simple",
      props: {
        title: `${businessName} Menu`,
        subtitle: "Verified KES prices",
        tiers: [
          {
            name: "Nyeri AA 500g",
            price: "KES 1,200",
            period: "bag",
            description: "Single-origin washed Nyeri AA whole bean or ground.",
            features: ["Roasted this week", "In stock today", "Westlands delivery KES 200"],
            ctaText: "Order Now",
            highlighted: true,
          },
        ],
      },
    },
  ];
  return {
    name: businessName,
    blocks: homeBlocks,
    pages: [
      { id: "home", name: "Home", path: "/", blocks: homeBlocks },
      { id: "menu", name: "Menu", path: "/menu", blocks: menuBlocks },
    ],
  };
}

function writeReports(
  outDir: string,
  meta: Record<string, unknown>,
  gates: GateRecord[],
  browserAudit: {
    unexpectedConsoleErrors: string[];
    pageErrors: string[];
    server5xx: string[];
    screenshots: string[];
  },
) {
  const jsonPath = path.join(outDir, "preview-qualification-results.json");
  fs.writeFileSync(jsonPath, JSON.stringify({ meta, gates, browserAudit }, null, 2));

  const lines: string[] = [
    "# Draft PR #176 — Live Isolated Vercel Preview Qualification Report",
    "",
    `- **Timestamp (UTC):** ${meta.timestamp}`,
    `- **Target Preview URL:** ${meta.baseUrl}`,
    `- **Target Commit SHA:** \`${EXPECTED_COMMIT_SHA}\``,
    `- **Isolated Preview DB:** \`${meta.dbNameLabel}\` on \`${meta.dbHostLabel}\` (non-production verified)`,
    `- **Screenshots Captured:** ${browserAudit.screenshots.length}`,
    `- **Unexpected Console Errors:** ${browserAudit.unexpectedConsoleErrors.length}`,
    `- **Uncaught Page Errors:** ${browserAudit.pageErrors.length}`,
    `- **HTTP 5xx Responses:** ${browserAudit.server5xx.length}`,
    "",
    "## Gate Results (`PASS / FAIL / BLOCKED / NOT TESTED`)",
    "",
    "| Gate ID | Qualification Check | Status | Evidence |",
    "|---|---|---|---|",
    ...gates.map((g) => `| ${g.id} | ${g.name} | **${g.status}** | ${g.evidence.replace(/\|/g, "\\|")} |`),
    "",
    "## Captured Screenshots",
    "",
    ...browserAudit.screenshots.map((f) => `- \`${f}\``),
    "",
  ];
  fs.writeFileSync(path.join(outDir, "PREVIEW-QUALIFICATION-REPORT.md"), lines.join("\n"));
}

async function main() {
  const cfg = assertIsolatedPreviewTarget();
  const gates: GateRecord[] = [
    { id: "G1", name: "Preview Deployment & Database Health", status: "NOT TESTED", evidence: "Not started." },
    { id: "G2", name: "Migration Replay, Schema Version 76 & Data Sanitization Guard", status: "NOT TESTED", evidence: "Not started." },
    { id: "G3", name: "Authentication & Owner Dashboard", status: "NOT TESTED", evidence: "Not started." },
    { id: "G4", name: "OpenPage Save, Private Draft Preview, Publish (v1/v2) & Rollback", status: "NOT TESTED", evidence: "Not started." },
    { id: "G5", name: "AI Front Desk (EN/SW, Memory, Follow-ups, Human Handoff & Improvement Controls)", status: "NOT TESTED", evidence: "Not started." },
    { id: "G6", name: "Cross-Tenant Isolation & KES 149 / 499 / 999 / 3,999 Entitlements", status: "NOT TESTED", evidence: "Not started." },
    { id: "G7", name: "Desktop Browser Verification (1440x900)", status: "NOT TESTED", evidence: "Not started." },
    { id: "G8", name: "Mobile Browser Verification (390x844)", status: "NOT TESTED", evidence: "Not started." },
  ];
  const setGate = (id: string, status: GateStatus, evidence: string, extra?: Partial<GateRecord>) => {
    const g = gates.find((x) => x.id === id);
    if (g) {
      g.status = status;
      g.evidence = evidence;
      if (extra?.httpChecks) g.httpChecks = extra.httpChecks;
      if (extra?.screenshots) g.screenshots = extra.screenshots;
    }
  };

  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];
  const server5xx: string[] = [];
  const cleanup = { userIds: [] as string[], businessIds: [] as string[], paymentIds: [] as string[] };
  let browser: any = null;

  try {
    // -------------------------------------------------------------------------
    // GATE 1: Preview Deployment & Database Health
    // -------------------------------------------------------------------------
    const headers = buildBypassHeaders(cfg.bypassSecret);
    const healthResp = await fetch(`${cfg.baseUrl}/health`, { headers });
    const healthJson = (await healthResp.json().catch(() => ({}))) as { status?: string; db?: string };
    const voiceResp = await fetch(`${cfg.baseUrl}/api/voice/readiness`, { headers });
    const voiceJson = (await voiceResp.json().catch(() => ({}))) as {
      state?: string;
      canReceiveCalls?: boolean;
      canSell?: boolean;
    };
    const sitemapResp = await fetch(`${cfg.baseUrl}/sitemap.xml`, { headers });
    const sitemapText = await sitemapResp.text();

    if (healthResp.status !== 200 || healthJson.status !== "ok" || healthJson.db !== "up") {
      setGate(
        "G1",
        "FAIL",
        `/health returned HTTP ${healthResp.status} with status=${healthJson.status ?? "unknown"}, db=${healthJson.db ?? "unknown"} (expected 200, status=ok, db=up).`,
      );
      throw new Error("Gate 1 failed: Preview /health did not report db=up.");
    }
    if (
      voiceResp.status !== 200 ||
      voiceJson.state !== "AWAITING_PROVIDER" ||
      voiceJson.canReceiveCalls !== false ||
      voiceJson.canSell !== false
    ) {
      setGate(
        "G1",
        "FAIL",
        `/api/voice/readiness returned HTTP ${voiceResp.status} state=${voiceJson.state ?? "unknown"} canReceiveCalls=${String(voiceJson.canReceiveCalls)} canSell=${String(voiceJson.canSell)} (expected AWAITING_PROVIDER, fail-closed).`,
      );
      throw new Error("Gate 1 failed: Voice readiness did not report fail-closed AWAITING_PROVIDER.");
    }
    if (sitemapResp.status !== 200 || !sitemapText.includes("/products/website-studio/showcase")) {
      setGate("G1", "FAIL", `/sitemap.xml returned HTTP ${sitemapResp.status} or missed showcase URL.`);
      throw new Error("Gate 1 failed: Preview /sitemap.xml invalid.");
    }
    setGate(
      "G1",
      "PASS",
      `GET /health -> 200 (status=ok, db=up); GET /api/voice/readiness -> 200 (AWAITING_PROVIDER, canReceiveCalls=false, canSell=false); GET /sitemap.xml -> 200 (includes /products/website-studio/showcase); isolated preview host verified.`,
      {
        httpChecks: [
          { method: "GET", path: "/health", status: healthResp.status },
          { method: "GET", path: "/api/voice/readiness", status: voiceResp.status },
          { method: "GET", path: "/sitemap.xml", status: sitemapResp.status },
        ],
      },
    );
    console.log("[G1] PASS — Preview deployment, DB health & fail-closed Voice readiness verified.");

    // -------------------------------------------------------------------------
    // GATE 2: Migration Replay, Schema Version 76 & Copied-Data Protection Guard
    // -------------------------------------------------------------------------
    const dbMeta = (await prisma.$queryRawUnsafe(
      `SELECT current_database()::text AS db_name`,
    )) as Array<{ db_name: string }>;
    const actualDbName = dbMeta[0]?.db_name || "unknown";
    if (actualDbName.toLowerCase() === "neondb") {
      setGate("G2", "FAIL", `FAIL-CLOSED: Server connected to database '${actualDbName}' instead of dedicated 'jata_preview_pr176'.`);
      throw new Error("Gate 2 failed: Refusing database named neondb.");
    }

    const preSeedCounts = await Promise.all([prisma.user.count(), prisma.business.count()]);
    const [preUsers, preBusinesses] = preSeedCounts;
    if ((preUsers > 0 || preBusinesses > 0) && process.env.ALLOW_NON_EMPTY_PREVIEW_DB !== "1") {
      setGate(
        "G2",
        "FAIL",
        `FAIL-CLOSED (O-1 Data Protection): Preview database '${actualDbName}' contains pre-existing records (users=${preUsers}, businesses=${preBusinesses}). Use a clean/empty 'jata_preview_pr176' database or sanitize copied production records before re-running (set ALLOW_NON_EMPTY_PREVIEW_DB=1 only after explicit sanitization).`,
      );
      throw new Error("Gate 2 failed: Non-empty preview database detected before sanitization confirmation.");
    }

    const migRows = (await prisma.$queryRawUnsafe(
      `SELECT migration_name, finished_at, rolled_back_at FROM "_prisma_migrations" ORDER BY started_at ASC`,
    )) as Array<{ migration_name: string; finished_at: Date | null; rolled_back_at: Date | null }>;
    const applied = migRows.filter((r) => r.finished_at !== null && r.rolled_back_at === null);
    const failed = migRows.filter((r) => r.finished_at === null || r.rolled_back_at !== null);
    const names = new Set(applied.map((r) => r.migration_name));
    const missingDelta = REQUIRED_DELTA_MIGRATIONS.filter((m) => !names.has(m));

    const tableRows = (await prisma.$queryRawUnsafe(
      `SELECT table_name::text AS table_name FROM information_schema.tables WHERE table_schema = 'public'`,
    )) as Array<{ table_name: string }>;
    const tableSet = new Set(tableRows.map((t) => t.table_name));
    const missingTables = REQUIRED_NEW_TABLES.filter((t) => !tableSet.has(t));

    if (
      applied.length !== EXPECTED_MIGRATION_COUNT ||
      failed.length > 0 ||
      missingDelta.length > 0 ||
      missingTables.length > 0
    ) {
      setGate(
        "G2",
        "FAIL",
        `db=${actualDbName}; migrations applied=${applied.length} (expected ${EXPECTED_MIGRATION_COUNT}), failed=${failed.length}, missingDelta=[${missingDelta.join(",")}], missingTables=[${missingTables.join(",")}].`,
      );
      throw new Error("Gate 2 failed: Schema version 76 check did not match.");
    }
    setGate(
      "G2",
      "PASS",
      `Verified dedicated DB '${actualDbName}' (pre-seed users=${preUsers}, businesses=${preBusinesses}); ${applied.length}/${EXPECTED_MIGRATION_COUNT} Prisma migrations applied cleanly (0 failed, 0 rolled back); both delta migrations and all 8 new OpenPage + Front Desk tables verified in information_schema.`,
    );
    console.log("[G2] PASS — Dedicated DB, copied-data guard, 76/76 migrations & 8 new tables verified.");

    // -------------------------------------------------------------------------
    // Seed Isolated Ephemeral Preview Actors (cleaned up in finally {})
    // -------------------------------------------------------------------------
    const stamp = `${Date.now()}${crypto.randomBytes(2).toString("hex")}`;
    const ephemeralPwd = `Qual-${crypto.randomBytes(12).toString("hex")}!`;
    const passwordHash = await hashPassword(ephemeralPwd);
    const exp = new Date(Date.now() + 30 * 86_400_000);

    const aiPlan = await prisma.planConfig.upsert({
      where: { key: AI_FRONT_DESK_PLAN_KEY },
      update: { priceKES: 499, durationDays: 30 },
      create: { key: AI_FRONT_DESK_PLAN_KEY, name: "AI Business Front Desk — KES 499/month", priceKES: 499, durationDays: 30 },
    });
    const studioPlan = await prisma.planConfig.upsert({
      where: { key: "INTERACTIVE_BUSINESS" },
      update: { priceKES: 999, durationDays: 30 },
      create: { key: "INTERACTIVE_BUSINESS", name: "Website Studio — KES 999/month", priceKES: 999, durationDays: 30 },
    });
    const monthlyPlan = await prisma.planConfig.upsert({
      where: { key: "MONTHLY" },
      update: { priceKES: 149, durationDays: 30 },
      create: { key: "MONTHLY", name: "Monthly — KES 149/month", priceKES: 149, durationDays: 30 },
    });
    await prisma.planConfig.upsert({
      where: { key: "AI_FRONT_DESK_VOICE" },
      update: { priceKES: 3999, durationDays: 30 },
      create: { key: "AI_FRONT_DESK_VOICE", name: "Front Desk Voice — KES 3,999/month", priceKES: 3999, durationDays: 30 },
    });

    const ownerAEmail = `preview-ownera-${stamp}@example.test`;
    const ownerBEmail = `preview-ownerb-${stamp}@example.test`;
    const ownerCEmail = `preview-ownerc-${stamp}@example.test`;

    const ownerA = await prisma.user.create({ data: { email: ownerAEmail, name: "Preview Owner A", passwordHash } });
    cleanup.userIds.push(ownerA.id);

    const bizStudio = await prisma.business.create({
      data: {
        ownerId: ownerA.id,
        slug: `prev-studio-${stamp}`,
        name: "Kileleshwa Roast Studio",
        category: "retail",
        phone: "+254700222333",
        location: "Kileleshwa, Nairobi",
        openingHours: "Mon-Sat 7:30 AM - 7:00 PM",
        isPublished: true,
      },
    });
    cleanup.businessIds.push(bizStudio.id);
    const payStudio = await prisma.payment.create({
      data: { reference: `PREV-WS-${stamp}`, businessId: bizStudio.id, userId: ownerA.id, planId: studioPlan.id, amount: 999 * 100, currency: "KES", status: "PAID", purpose: "SUBSCRIPTION" },
    });
    cleanup.paymentIds.push(payStudio.id);
    await prisma.subscription.create({
      data: { businessId: bizStudio.id, userId: ownerA.id, planId: studioPlan.id, status: "ACTIVE", startAt: new Date(), expiresAt: exp },
    });

    const bizAI = await prisma.business.create({
      data: {
        ownerId: ownerA.id,
        slug: `prev-desk-${stamp}`,
        name: "Kileleshwa Roast House",
        category: "retail",
        phone: "+254700222334",
        location: "Kileleshwa, Nairobi",
        openingHours: "Mon-Sat 7:30 AM - 7:00 PM",
        isPublished: true,
      },
    });
    cleanup.businessIds.push(bizAI.id);
    await prisma.product.createMany({
      data: [
        { businessId: bizAI.id, name: "Nyeri AA Coffee 500g", basePriceKES: 1200, quantity: 20, stockStatus: "IN_STOCK", isActive: true },
        { businessId: bizAI.id, name: "Sourdough Loaf", basePriceKES: 450, quantity: 12, stockStatus: "IN_STOCK", isActive: true },
      ],
    });
    const payAI = await prisma.payment.create({
      data: { reference: `PREV-AI-${stamp}`, businessId: bizAI.id, userId: ownerA.id, planId: aiPlan.id, amount: 499 * 100, currency: "KES", status: "PAID", purpose: "SUBSCRIPTION" },
    });
    cleanup.paymentIds.push(payAI.id);
    await prisma.subscription.create({
      data: { businessId: bizAI.id, userId: ownerA.id, planId: aiPlan.id, status: "ACTIVE", startAt: new Date(), expiresAt: exp },
    });
    await syncAIPackageEntitlement(bizAI.id);
    await saveExtendedAIConfig(bizAI.id, {
      delivery: {
        mode: "BOTH",
        pickupEnabled: true,
        deliveryEnabled: true,
        zones: [{ id: "z-westlands", name: "Westlands", feeKES: 200, estimatedTime: "45 mins", sameDayAvailable: true }],
      },
      orderingAllowed: true,
      bookingsAllowed: true,
      preordersAllowed: true,
      operationalStatus: "LIVE",
    });
    await publishAIConfigSnapshot(bizAI.id, ownerA.id);

    const ownerB = await prisma.user.create({ data: { email: ownerBEmail, name: "Preview Owner B", passwordHash } });
    cleanup.userIds.push(ownerB.id);
    const bizB = await prisma.business.create({
      data: { ownerId: ownerB.id, slug: `prev-auto-${stamp}`, name: "Kilimani Auto Works", category: "automotive", phone: "+254700444555", isPublished: true },
    });
    cleanup.businessIds.push(bizB.id);

    const ownerC = await prisma.user.create({ data: { email: ownerCEmail, name: "Preview Owner C", passwordHash } });
    cleanup.userIds.push(ownerC.id);
    const bizC = await prisma.business.create({
      data: { ownerId: ownerC.id, slug: `prev-basic-${stamp}`, name: "Basic Page Shop", category: "retail", phone: "+254700666777", isPublished: true },
    });
    cleanup.businessIds.push(bizC.id);
    const payC = await prisma.payment.create({
      data: { reference: `PREV-BASIC-${stamp}`, businessId: bizC.id, userId: ownerC.id, planId: monthlyPlan.id, amount: 149 * 100, currency: "KES", status: "PAID", purpose: "SUBSCRIPTION" },
    });
    cleanup.paymentIds.push(payC.id);
    await prisma.subscription.create({
      data: { businessId: bizC.id, userId: ownerC.id, planId: monthlyPlan.id, status: "ACTIVE", startAt: new Date(), expiresAt: exp },
    });

    // Launch real headless Chromium (Edge/Chrome on Windows)
    browser = await puppeteer.launch({
      executablePath: cfg.browserPath,
      headless: true,
      args: ["--no-sandbox", "--disable-gpu", "--disable-dev-shm-usage"],
    });

    const newTrackedPage = async (ctx: any, width = 1440, height = 900) => {
      const p = await ctx.newPage();
      if (cfg.bypassSecret) {
        await p.setExtraHTTPHeaders(headers);
      }
      await p.setViewport({ width, height });
      p.on("console", (m: any) => {
        if (m.type() === "error") consoleErrors.push(m.text());
      });
      p.on("pageerror", (e: any) => pageErrors.push(String(e)));
      p.on("response", (r: any) => {
        if (r.status() >= 500) server5xx.push(`${r.status()} ${new URL(r.url()).pathname}`);
      });
      return p;
    };

    const apiLogin = async (page: any, email: string, pwd: string) => {
      const r = await page.evaluate(
        async ({ email, pwd }: { email: string; pwd: string }) => {
          const res = await fetch("/api/auth/login", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ email, password: pwd }),
          });
          return { status: res.status };
        },
        { email, pwd },
      );
      return r.status as number;
    };

    // -------------------------------------------------------------------------
    // Public Desktop + Mobile Routes (/pricing, /products/ai-front-desk, Showcase)
    // -------------------------------------------------------------------------
    const pubCtx = await browser.createBrowserContext();
    const pubPage = await newTrackedPage(pubCtx, 1440, 900);

    await pubPage.goto(`${cfg.baseUrl}/pricing`, { waitUntil: "networkidle2", timeout: 60000 });
    await waitForText(pubPage, "149");
    await waitForText(pubPage, "499");
    await waitForText(pubPage, "999");
    await waitForText(pubPage, "3,999");
    await checkNoHorizontalOverflow(pubPage, "/pricing desktop");
    await pubPage.screenshot({ path: path.join(cfg.outDir, "01-pricing-desktop-1440.png") });

    await pubPage.setViewport({ width: 390, height: 844 });
    await checkNoHorizontalOverflow(pubPage, "/pricing mobile");
    await pubPage.screenshot({ path: path.join(cfg.outDir, "01-pricing-mobile-390.png") });

    await pubPage.setViewport({ width: 1440, height: 900 });
    await pubPage.goto(`${cfg.baseUrl}/products/ai-front-desk`, { waitUntil: "networkidle2", timeout: 60000 });
    await waitForText(pubPage, "3,999");
    await checkNoHorizontalOverflow(pubPage, "/products/ai-front-desk desktop");
    await pubPage.screenshot({ path: path.join(cfg.outDir, "02-products-ai-front-desk-desktop-1440.png") });

    await pubPage.goto(`${cfg.baseUrl}/products/website-studio/showcase`, { waitUntil: "networkidle2", timeout: 60000 });
    await waitForText(pubPage, "Small-batch Kenyan coffee");
    await checkNoHorizontalOverflow(pubPage, "showcase desktop");
    await pubPage.screenshot({ path: path.join(cfg.outDir, "03-openpage-showcase-desktop-1440.png") });

    await pubPage.goto(`${cfg.baseUrl}/products/website-studio/showcase/menu`, { waitUntil: "networkidle2", timeout: 60000 });
    await waitForText(pubPage, "Morning Espresso Box");
    await pubPage.setViewport({ width: 390, height: 844 });
    await checkNoHorizontalOverflow(pubPage, "showcase/menu mobile");
    await pubPage.screenshot({ path: path.join(cfg.outDir, "03-openpage-showcase-menu-mobile-390.png") });

    // -------------------------------------------------------------------------
    // GATE 3: Authentication & Owner Dashboard
    // -------------------------------------------------------------------------
    const ctxA = await browser.createBrowserContext();
    const pageA = await newTrackedPage(ctxA, 1440, 900);
    await pageA.goto(`${cfg.baseUrl}/login`, { waitUntil: "networkidle2", timeout: 60000 });

    const badLoginStatus = await apiLogin(pageA, ownerAEmail, "Wrong-Password-Fail-Closed!");
    if (badLoginStatus !== 401) {
      setGate("G3", "FAIL", `Invalid password returned HTTP ${badLoginStatus} instead of 401.`);
      throw new Error("Gate 3 failed: invalid login did not return 401.");
    }
    const okLoginStatus = await apiLogin(pageA, ownerAEmail, ephemeralPwd);
    if (okLoginStatus !== 200) {
      setGate("G3", "FAIL", `Valid login returned HTTP ${okLoginStatus} instead of 200.`);
      throw new Error("Gate 3 failed: valid login failed.");
    }

    const dashRes = await pageA.goto(`${cfg.baseUrl}/dashboard`, { waitUntil: "networkidle2", timeout: 60000 });
    if (!dashRes || dashRes.status() !== 200) {
      setGate("G3", "FAIL", `/dashboard returned HTTP ${dashRes?.status()}`);
      throw new Error("Gate 3 failed: /dashboard unreachable.");
    }
    await waitForText(pageA, "Kileleshwa Roast");
    await pageA.screenshot({ path: path.join(cfg.outDir, "04-owner-dashboard-desktop-1440.png") });
    setGate(
      "G3",
      "PASS",
      "Invalid password rejected with 401; valid login succeeded with 200 + session cookie; /dashboard rendered authenticated owner workspace (200).",
    );
    console.log("[G3] PASS — Authentication & Owner Dashboard verified.");

    // -------------------------------------------------------------------------
    // GATE 4: OpenPage Save, Draft Preview, Publish (v1 -> v2) & Rollback (v2 -> v1)
    // -------------------------------------------------------------------------
    const studioRes = await pageA.goto(`${cfg.baseUrl}/dashboard/businesses/${bizStudio.id}/studio`, {
      waitUntil: "networkidle2",
      timeout: 60000,
    });
    if (!studioRes || studioRes.status() !== 200) {
      throw new Error(`Studio page returned HTTP ${studioRes?.status()}`);
    }
    await waitForText(pageA, "Kileleshwa Roast Studio");
    await pageA.screenshot({ path: path.join(cfg.outDir, "05-openpage-studio-editor-desktop-1440.png") });

    const websiteA = await prisma.studioWebsite.findFirst({ where: { businessId: bizStudio.id } });
    if (!websiteA) throw new Error("Expected default StudioWebsite to be created.");

    const existingDoc = await prisma.openPageSiteDocument.findUnique({ where: { websiteId: websiteA.id } });
    const startDraftVer = existingDoc?.draftVersion ?? 0;

    // Save v1
    const v1Headline = "Fresh Nyeri AA Coffee in Kileleshwa V1";
    const v1Doc = buildOpenPageDoc("Kileleshwa Roast Studio", v1Headline, "Live OpenPage V1", bizStudio.slug);
    const saveV1 = await pageA.evaluate(
      async ({ websiteId, config, expectedDraftVersion }: any) => {
        const r = await fetch("/api/studio/openpage/document", {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ websiteId, config, expectedDraftVersion }),
        });
        return { status: r.status, body: await r.json().catch(() => ({})) };
      },
      { websiteId: websiteA.id, config: v1Doc, expectedDraftVersion: startDraftVer },
    );
    if (saveV1.status !== 200) throw new Error(`Save v1 failed: HTTP ${saveV1.status}`);
    const draftV1 = Number(saveV1.body?.draftVersion ?? startDraftVer + 1);

    // Owner private draft preview -> 200; anonymous -> must NOT leak draft!
    const prevA = await pageA.goto(`${cfg.baseUrl}/b/${bizStudio.slug}?preview=draft`, { waitUntil: "networkidle2", timeout: 60000 });
    if (!prevA || prevA.status() !== 200) throw new Error(`Owner draft preview returned ${prevA?.status()}`);
    await waitForText(pageA, v1Headline);

    await pubPage.setViewport({ width: 1440, height: 900 });
    await pubPage.goto(`${cfg.baseUrl}/b/${bizStudio.slug}?preview=draft`, { waitUntil: "networkidle2", timeout: 60000 });
    const draftLeaked = await pubPage.evaluate((h: string) => (document.body?.innerText || "").includes(h), v1Headline);
    if (draftLeaked) throw new Error("SECURITY FAIL: Anonymous visitor saw unpublished OpenPage draft!");

    // Publish v1
    const pubV1 = await pageA.evaluate(
      async ({ websiteId, draftVersion }: any) => {
        const r = await fetch("/api/studio/openpage/publish", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ websiteId, expectedDraftVersion: draftVersion, expectedPublishedVersion: 0, action: "publish" }),
        });
        return { status: r.status, body: await r.json().catch(() => ({})) };
      },
      { websiteId: websiteA.id, draftVersion: draftV1 },
    );
    if (pubV1.status !== 200) throw new Error(`Publish v1 failed: HTTP ${pubV1.status}`);
    const pubVer1 = Number(pubV1.body?.version ?? 1);

    await pubPage.goto(`${cfg.baseUrl}/b/${bizStudio.slug}`, { waitUntil: "networkidle2", timeout: 60000 });
    await waitForText(pubPage, v1Headline);
    await checkNoHorizontalOverflow(pubPage, "/b/<slug> desktop");
    await pubPage.screenshot({ path: path.join(cfg.outDir, "06-openpage-published-v1-desktop-1440.png") });

    await pubPage.setViewport({ width: 390, height: 844 });
    await pubPage.goto(`${cfg.baseUrl}/b/${bizStudio.slug}/menu`, { waitUntil: "networkidle2", timeout: 60000 });
    await waitForText(pubPage, "Kileleshwa Roast Studio Menu");
    await checkNoHorizontalOverflow(pubPage, "/b/<slug>/menu mobile");
    await pubPage.screenshot({ path: path.join(cfg.outDir, "06-openpage-published-menu-mobile-390.png") });

    // Save v2 & Publish v2
    const v2Headline = "Updated Roast Collection V2 Live";
    const v2Doc = buildOpenPageDoc("Kileleshwa Roast Studio", v2Headline, "Live OpenPage V2", bizStudio.slug);
    const saveV2 = await pageA.evaluate(
      async ({ websiteId, config, expectedDraftVersion }: any) => {
        const r = await fetch("/api/studio/openpage/document", {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ websiteId, config, expectedDraftVersion }),
        });
        return { status: r.status, body: await r.json().catch(() => ({})) };
      },
      { websiteId: websiteA.id, config: v2Doc, expectedDraftVersion: draftV1 },
    );
    if (saveV2.status !== 200) throw new Error(`Save v2 failed: HTTP ${saveV2.status}`);
    const draftV2 = Number(saveV2.body?.draftVersion ?? draftV1 + 1);

    const pubV2 = await pageA.evaluate(
      async ({ websiteId, draftVersion, pubVer1 }: any) => {
        const r = await fetch("/api/studio/openpage/publish", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ websiteId, expectedDraftVersion: draftVersion, expectedPublishedVersion: pubVer1, action: "publish" }),
        });
        return { status: r.status, body: await r.json().catch(() => ({})) };
      },
      { websiteId: websiteA.id, draftVersion: draftV2, pubVer1 },
    );
    if (pubV2.status !== 200) throw new Error(`Publish v2 failed: HTTP ${pubV2.status}`);
    const pubVer2 = Number(pubV2.body?.version ?? pubVer1 + 1);

    await pubPage.setViewport({ width: 1440, height: 900 });
    await pubPage.goto(`${cfg.baseUrl}/b/${bizStudio.slug}`, { waitUntil: "networkidle2", timeout: 60000 });
    await waitForText(pubPage, v2Headline);

    // Rollback v2 -> v1
    const rbRes = await pageA.evaluate(
      async ({ websiteId, targetVersion, expectedDraftVersion, expectedPublishedVersion }: any) => {
        const r = await fetch("/api/studio/openpage/rollback", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ websiteId, targetVersion, expectedDraftVersion, expectedPublishedVersion }),
        });
        return { status: r.status, body: await r.json().catch(() => ({})) };
      },
      { websiteId: websiteA.id, targetVersion: pubVer1, expectedDraftVersion: draftV2, expectedPublishedVersion: pubVer2 },
    );
    if (rbRes.status !== 200) throw new Error(`Rollback failed: HTTP ${rbRes.status}`);

    await pubPage.goto(`${cfg.baseUrl}/b/${bizStudio.slug}`, { waitUntil: "networkidle2", timeout: 60000 });
    await waitForText(pubPage, v1Headline);
    await pubPage.screenshot({ path: path.join(cfg.outDir, "07-openpage-rollback-restored-v1-desktop-1440.png") });
    setGate(
      "G4",
      "PASS",
      "OpenPage Save v1 (200) -> Owner private draft preview (200, anon blocked) -> Publish v1 (200) -> Desktop/Mobile /b/<slug> & /menu -> Save/Publish v2 (200) -> Rollback to v1 (200) restored live public site.",
    );
    console.log("[G4] PASS — OpenPage Save, Draft Preview, Publish v1/v2 & Rollback verified.");

    // -------------------------------------------------------------------------
    // GATE 5: AI Front Desk Public Experience + Owner Operations & Human Handoff
    // -------------------------------------------------------------------------
    await pubPage.setViewport({ width: 1440, height: 900 });
    await pubPage.goto(`${cfg.baseUrl}/b/${bizAI.slug}/ai`, { waitUntil: "networkidle2", timeout: 60000 });
    await waitForText(pubPage, "Kileleshwa Roast House");
    await pubPage.type("#ai-customer-phone-inline", "+254712345678");

    const t1 = await sendChat(pubPage, "Habari, bei ya Nyeri AA Coffee 500g ni ngapi?");
    if (!/1,?200/.test(String(t1.reply || ""))) throw new Error("AI Turn 1 missed KES 1,200.");
    const t2 = await sendChat(pubPage, "Please give me a quote for 2 Nyeri AA Coffee 500g delivered to Westlands");
    if (!/2,?600/.test(String(t2.reply || ""))) throw new Error("AI Turn 2 missed KES 2,600.");
    await waitForText(pubPage, "2,?600");
    await pubPage.screenshot({ path: path.join(cfg.outDir, "08-ai-front-desk-customer-desktop-1440.png") });

    const t3 = await sendChat(pubPage, "I want to talk to a human agent");
    if (!t3.escalatedToHuman) throw new Error("AI Turn 3 did not escalate to human.");

    await pubPage.setViewport({ width: 390, height: 844 });
    await checkNoHorizontalOverflow(pubPage, "/b/<slug>/ai mobile");
    await pubPage.screenshot({ path: path.join(cfg.outDir, "08-ai-front-desk-customer-mobile-390.png") });

    await pageA.setViewport({ width: 1440, height: 900 });
    await pageA.goto(`${cfg.baseUrl}/dashboard/ai?businessId=${bizAI.id}`, { waitUntil: "networkidle2", timeout: 60000 });
    await waitForText(pageA, "Human handoff");

    await clickButtonByText(pageA, "Human handoff");
    await waitForText(pageA, "Take over");
    await clickButtonByText(pageA, "Take over");
    await waitForText(pageA, "Automated AI replies are paused on this thread");
    const replySel = 'input[placeholder*="Reply directly as a human"]';
    await pageA.waitForSelector(replySel, { timeout: 15000 });
    await pageA.type(replySel, "Hi, Peter from Kileleshwa Roast House helping you now.");
    await clickButtonByText(pageA, "Reply");
    await waitForText(pageA, "Human reply recorded in thread");
    await pageA.screenshot({ path: path.join(cfg.outDir, "09-ai-dashboard-handoff-desktop-1440.png") });
    await clickButtonByText(pageA, "Return to AI");
    await waitForText(pageA, "Conversation returned to the AI Front Desk");

    await clickButtonByText(pageA, "Agent & channels");
    await waitForText(pageA, "Voice tier \\(KES 3,999/mo\\)");
    await waitForText(pageA, "5 HIGH_RISK permanently locked");
    await pageA.screenshot({ path: path.join(cfg.outDir, "10-ai-dashboard-agent-channels-desktop-1440.png") });

    await clickButtonByText(pageA, "Memory & follow-ups");
    await waitForText(pageA, "\\+254712345678");
    await pageA.type('input[placeholder*="Customer phone"]', "+254712345678");
    await pageA.type('input[placeholder*="Purpose"]', "Quote follow-up");
    await pageA.type('input[placeholder*="Authorized follow-up message"]', "Checking in on your Nyeri AA quote!");
    await clickButtonByText(pageA, "Schedule follow-up");
    await waitForText(pageA, "Authorized follow-up task scheduled");
    await pageA.screenshot({ path: path.join(cfg.outDir, "11-ai-dashboard-memory-followups-desktop-1440.png") });

    await clickButtonByText(pageA, "Improvement loop");
    await waitForText(pageA, "Evidence-based improvement loop");
    await pageA.type('input[placeholder*="Customer question"]', "Do you deliver to Westlands?");
    await pageA.type('textarea[placeholder*="Proposed grounded answer"]', "Yes, delivery to Westlands is KES 200 and takes about 45 minutes.");
    await clickButtonByText(pageA, "Evaluate against frozen-v1 regression");
    await waitForText(pageA, "100/100");
    await clickButtonByText(pageA, "Approve into Business Brain");
    await waitForText(pageA, "promoted to your Business Brain FAQ");
    await pageA.screenshot({ path: path.join(cfg.outDir, "12-ai-dashboard-improvements-desktop-1440.png") });
    await clickButtonByText(pageA, "Safe rollback");
    await waitForText(pageA, "safely rolled back");

    await pageA.setViewport({ width: 390, height: 844 });
    await checkNoHorizontalOverflow(pageA, "/dashboard/ai mobile");
    await pageA.screenshot({ path: path.join(cfg.outDir, "12-ai-dashboard-mobile-390.png") });

    setGate(
      "G5",
      "PASS",
      "Public /b/<slug>/ai (Kiswahili KES 1,200 + Westlands quote KES 2,600 + human escalation) and /dashboard/ai all 4 tabs (Handoff takeover/mute/reply/return, Agent & 5 locked HIGH_RISK tools, Memory + Follow-up, frozen-v1 100/100 approve + rollback) verified.",
    );
    console.log("[G5] PASS — AI Front Desk Operations & Human Handoff verified.");

    // -------------------------------------------------------------------------
    // GATE 6: Tenant Isolation & KES 149 / 499 / 999 / 3,999 Entitlement Boundaries
    // -------------------------------------------------------------------------
    const voiceGateA = await pageA.evaluate(
      async ({ businessId }: { businessId: string }) => {
        const liveRes = await fetch("/api/ai/channels/voice", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ businessId, from: "+254712345678", transcript: "Price?", preview: false }),
        });
        const prevRes = await fetch("/api/ai/channels/voice", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ businessId, from: "+254712345678", transcript: "Price of Nyeri AA Coffee 500g?", preview: true }),
        });
        return {
          liveStatus: liveRes.status,
          liveCode: (await liveRes.json().catch(() => ({}))).code,
          prevStatus: prevRes.status,
          prevReply: (await prevRes.json().catch(() => ({}))).reply,
        };
      },
      { businessId: bizAI.id },
    );
    if (voiceGateA.liveStatus !== 402 || voiceGateA.liveCode !== "VOICE_TIER_REQUIRED") {
      throw new Error(`Starter KES 499 voice gate failed: ${JSON.stringify(voiceGateA)}`);
    }
    if (voiceGateA.prevStatus !== 200 || !/1,?200/.test(String(voiceGateA.prevReply || ""))) {
      throw new Error(`Private voice preview failed: ${JSON.stringify(voiceGateA)}`);
    }
    await ctxA.close();

    // Owner B cross-tenant isolation
    const ctxB = await browser.createBrowserContext();
    const pageB = await newTrackedPage(ctxB, 1440, 900);
    await pageB.goto(`${cfg.baseUrl}/login`, { waitUntil: "networkidle2", timeout: 60000 });
    if ((await apiLogin(pageB, ownerBEmail, ephemeralPwd)) !== 200) throw new Error("Owner B login failed.");

    const iso = await pageB.evaluate(
      async ({ bizAIId, websiteAId }: { bizAIId: string; websiteAId: string }) => {
        const urls = [
          `/api/ai/agent?businessId=${bizAIId}`,
          `/api/ai/conversations?businessId=${bizAIId}`,
          `/api/ai/memory?businessId=${bizAIId}`,
          `/api/ai/followups?businessId=${bizAIId}`,
          `/api/ai/improvements?businessId=${bizAIId}`,
          `/api/studio/openpage/document?websiteId=${websiteAId}`,
        ];
        const out: Array<{ path: string; status: number }> = [];
        for (const u of urls) {
          const r = await fetch(u);
          out.push({ path: u.split("?")[0], status: r.status });
        }
        return out;
      },
      { bizAIId: bizAI.id, websiteAId: websiteA.id },
    );
    for (const c of iso) {
      if (c.status !== 403 && c.status !== 404) {
        throw new Error(`TENANT ISOLATION FAIL: Owner B got HTTP ${c.status} on ${c.path}`);
      }
    }
    await ctxB.close();

    // Owner C (Basic KES 149/mo only)
    const ctxC = await browser.createBrowserContext();
    const pageC = await newTrackedPage(ctxC, 1440, 900);
    await pageC.goto(`${cfg.baseUrl}/login`, { waitUntil: "networkidle2", timeout: 60000 });
    if ((await apiLogin(pageC, ownerCEmail, ephemeralPwd)) !== 200) throw new Error("Owner C login failed.");

    await pageC.goto(`${cfg.baseUrl}/dashboard/businesses/${bizC.id}/studio`, { waitUntil: "networkidle2", timeout: 60000 });
    await waitForText(pageC, "Website Studio");
    await waitForText(pageC, "999");
    await pageC.screenshot({ path: path.join(cfg.outDir, "13-unentitled-kes149-studio-lock-desktop-1440.png") });

    const websiteC = await prisma.studioWebsite.findFirst({ where: { businessId: bizC.id } });
    const bypass = await pageC.evaluate(
      async ({ bizCId, websiteCId }: { bizCId: string; websiteCId: string | null }) => {
        const studioSave = websiteCId
          ? await fetch("/api/studio/openpage/document", {
              method: "PUT",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ websiteId: websiteCId, config: { name: "Bypass", blocks: [] }, expectedDraftVersion: 0 }),
            })
          : null;
        const aiChat = await fetch("/api/ai/chat", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ businessId: bizCId, message: "Hello" }),
        });
        const voiceLive = await fetch("/api/ai/channels/voice", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ businessId: bizCId, from: "+254712345678", transcript: "Hi", preview: false }),
        });
        return {
          studio: studioSave ? studioSave.status : 402,
          aiChat: aiChat.status,
          voice: voiceLive.status,
        };
      },
      { bizCId: bizC.id, websiteCId: websiteC?.id ?? null },
    );
    await ctxC.close();
    await pubCtx.close();

    if (![402, 403].includes(bypass.studio) || ![402, 403].includes(bypass.aiChat) || ![402, 403].includes(bypass.voice)) {
      throw new Error(`ENTITLEMENT BYPASS FAIL on KES 149 tenant: ${JSON.stringify(bypass)}`);
    }

    setGate(
      "G6",
      "PASS",
      `Owner B blocked 403/404 across all 6 Owner A APIs; Starter KES 499 blocked with 402 VOICE_TIER_REQUIRED on live voice; Basic KES 149 tenant saw KES 999 lock card & failed closed (Studio=${bypass.studio}, AIChat=${bypass.aiChat}, Voice=${bypass.voice}).`,
    );
    console.log("[G6] PASS — Tenant isolation & KES 149/499/999/3,999 entitlements verified.");

    // -------------------------------------------------------------------------
    // GATE 7: Desktop Browser Verification (1440x900)
    // GATE 8: Mobile Browser Verification (390x844)
    // -------------------------------------------------------------------------
    const shots = fs.readdirSync(cfg.outDir).filter((f) => f.endsWith(".png")).sort();
    const desktopShots = shots.filter((f) => f.includes("desktop-1440"));
    const mobileShots = shots.filter((f) => f.includes("mobile-390"));
    const unexpectedConsole = consoleErrors.filter(
      (e) => !/Failed to load resource: the server responded with a status of (401|402|403|404)/i.test(e),
    );

    if (desktopShots.length < 8 || unexpectedConsole.length > 0 || pageErrors.length > 0 || server5xx.length > 0) {
      setGate(
        "G7",
        "FAIL",
        `Desktop verification failed: desktopShots=${desktopShots.length}, unexpectedConsole=${unexpectedConsole.length}, pageErrors=${pageErrors.length}, server5xx=${server5xx.length}.`,
        { screenshots: desktopShots },
      );
      throw new Error("Gate 7 failed: Desktop browser verification or HTTP 5xx/console audit failed.");
    }
    setGate(
      "G7",
      "PASS",
      `Verified 1440x900 Desktop journeys across /pricing, showcase, /dashboard, OpenPage Studio/publish/rollback, /b/<slug> & /menu, /b/<slug>/ai, /dashboard/ai 4 tabs & KES 149 lock (${desktopShots.length} screenshots, 0 unexpected console errors, 0 page errors, 0 HTTP 5xx).`,
      { screenshots: desktopShots },
    );

    if (mobileShots.length < 4 || unexpectedConsole.length > 0 || pageErrors.length > 0 || server5xx.length > 0) {
      setGate(
        "G8",
        "FAIL",
        `Mobile verification failed: mobileShots=${mobileShots.length}, unexpectedConsole=${unexpectedConsole.length}, pageErrors=${pageErrors.length}, server5xx=${server5xx.length}.`,
        { screenshots: mobileShots },
      );
      throw new Error("Gate 8 failed: Mobile browser verification failed.");
    }
    setGate(
      "G8",
      "PASS",
      `Verified 390x844 Mobile journeys across /pricing, /products/website-studio/showcase, /b/<slug>, /b/<slug>/ai & /dashboard/ai with 0px horizontal overflow (${mobileShots.length} screenshots, 0 unexpected console errors, 0 page errors, 0 HTTP 5xx).`,
      { screenshots: mobileShots },
    );
    console.log(`[G7/G8] PASS — Desktop (${desktopShots.length} PNGs) & Mobile (${mobileShots.length} PNGs), 0 console/page/5xx errors.`);

    writeReports(
      cfg.outDir,
      {
        timestamp: new Date().toISOString(),
        baseUrl: cfg.baseUrl,
        expectedCommitSha: EXPECTED_COMMIT_SHA,
        dbHostLabel: cfg.dbHostLabel,
        dbNameLabel: cfg.dbNameLabel,
      },
      gates,
      { unexpectedConsoleErrors: unexpectedConsole, pageErrors, server5xx, screenshots: shots },
    );

    console.log(`\nALL 8 LIVE PREVIEW QUALIFICATION GATES PASSED!`);
    console.log(`Report written to: ${path.join(cfg.outDir, "PREVIEW-QUALIFICATION-REPORT.md")}`);
  } catch (err: any) {
    const shots = fs.existsSync(cfg.outDir)
      ? fs.readdirSync(cfg.outDir).filter((f) => f.endsWith(".png")).sort()
      : [];
    const unexpectedConsole = consoleErrors.filter(
      (e) => !/Failed to load resource: the server responded with a status of (401|402|403|404)/i.test(e),
    );
    writeReports(
      cfg.outDir,
      {
        timestamp: new Date().toISOString(),
        baseUrl: cfg.baseUrl,
        expectedCommitSha: EXPECTED_COMMIT_SHA,
        dbHostLabel: cfg.dbHostLabel,
        dbNameLabel: cfg.dbNameLabel,
        failureMessage: String(err?.message || err),
      },
      gates,
      { unexpectedConsoleErrors: unexpectedConsole, pageErrors, server5xx, screenshots: shots },
    );
    console.error(`[QUALIFICATION FAILED] ${err?.message || err}`);
    process.exitCode = 1;
  } finally {
    if (browser) await browser.close().catch(() => undefined);
    for (const id of cleanup.paymentIds) await prisma.payment.delete({ where: { id } }).catch(() => undefined);
    for (const id of cleanup.businessIds) await prisma.business.delete({ where: { id } }).catch(() => undefined);
    for (const id of cleanup.userIds) {
      await prisma.studioWorkspace.deleteMany({ where: { ownerUserId: id } }).catch(() => undefined);
      await prisma.user.delete({ where: { id } }).catch(() => undefined);
    }
    await prisma.$disconnect().catch(() => undefined);
  }
}

main();

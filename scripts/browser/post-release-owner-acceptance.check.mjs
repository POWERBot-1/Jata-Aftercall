#!/usr/bin/env node
/**
 * JATA AFTERCALL — Reproducible Post-Release Owner Acceptance & Isolation Harness (PR #157)
 *
 * Executes authenticated real-browser (Headless Chromium) and real-HTTP checks against a
 * production-built Next.js server (`next start`) backed by an isolated disposable PostgreSQL
 * database running the exact committed migration chain.
 *
 * Covers Directive Sections 2A (Website Studio), 2B (Automation Engine), 2C (AI Front Desk),
 * 2D (Owner-A vs Owner-B Tenant Isolation), and 2E (Exact Unauthenticated/Worker/Chat HTTP
 * Status Codes & Response Bodies).
 *
 * SAFETY:
 *   - Refuses any non-loopback or production database URL.
 *   - Refuses to run if any live external provider key is configured.
 *   - Keeps AUTOMATION_WORKER_ENABLED and AI_FRONTDESK_GRAPH unset (fail-closed).
 *   - Synthetic test data only; cleans up all created test records on exit.
 */

import puppeteer from "puppeteer-core";
import { PrismaClient } from "@prisma/client";
import { execFileSync, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

const HEAD_SHA = (() => {
  try {
    return execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();
  } catch {
    return process.env.GITHUB_SHA || "unknown";
  }
})();

const PORT = Number(process.env.ACCEPTANCE_PORT || "3199");
const ORIGIN = `http://127.0.0.1:${PORT}`;
const EVIDENCE_DIR = resolve(process.env.ACCEPTANCE_EVIDENCE_DIR || ".cache/post-release-acceptance");
const CHROME_PATH = [
  process.env.CHROME_PATH,
  "/tmp/chromium",
  "/usr/bin/google-chrome",
  "/usr/bin/google-chrome-stable",
  "/usr/bin/chromium-browser",
  "/usr/bin/chromium",
].find((p) => p && existsSync(p)) || "/tmp/chromium";

function assertSafeLocalEnv() {
  const dbUrl = process.env.DATABASE_URL || "";
  let parsed;
  try {
    parsed = new URL(dbUrl);
  } catch {
    throw new Error("DATABASE_URL is missing or invalid.");
  }
  if (!["127.0.0.1", "localhost"].includes(parsed.hostname) || parsed.pathname !== "/jata_e2e") {
    throw new Error(`Refusing non-disposable DATABASE_URL host=${parsed.hostname} path=${parsed.pathname}`);
  }
  for (const [key, val] of Object.entries(process.env)) {
    if (!val) continue;
    if (/^(PAYSTACK_|MPESA_|DARAJA_|TELNYX_|WHATSAPP_|META_WHATSAPP_|OPENAI_|GEMINI_|ANTHROPIC_|R2_|S3_|AWS_)/i.test(key)) {
      throw new Error(`Refusing to run with external provider env var set: ${key}`);
    }
  }
  if (process.env.AUTOMATION_WORKER_ENABLED === "true") {
    throw new Error("Refusing to run with AUTOMATION_WORKER_ENABLED=true (must stay fail-closed).");
  }
  if (String(process.env.AI_FRONTDESK_GRAPH || "").toLowerCase() === "true") {
    throw new Error("Refusing to run with AI_FRONTDESK_GRAPH=true (must stay fail-closed).");
  }
  if (!existsSync(CHROME_PATH)) throw new Error(`Chrome missing at ${CHROME_PATH}`);
  if (!existsSync(".next/BUILD_ID")) throw new Error("Production build .next/BUILD_ID missing.");
}

assertSafeLocalEnv();
mkdirSync(EVIDENCE_DIR, { recursive: true });

const prisma = new PrismaClient();
const stamp = randomUUID().slice(0, 8);
const password = `SynthOwner#${stamp}!2026`;

const checks = [];
const httpEvidence = [];
const screenshots = [];
const defects = [];
const createdUserIds = [];
const createdBusinessIds = [];

function record(section, name, ok, detail = "") {
  const entry = { section, name, status: ok ? "PASS" : "FAIL", detail };
  checks.push(entry);
  console.log(`${ok ? "PASS" : "FAIL"} [${section}] ${name}${detail ? ` — ${detail}` : ""}`);
  if (!ok) defects.push(entry);
}

async function rawHttp(path, { method = "GET", cookie = "", body, headers = {} } = {}) {
  const reqHeaders = { ...headers };
  if (cookie) reqHeaders.cookie = cookie;
  if (body !== undefined && !reqHeaders["content-type"]) reqHeaders["content-type"] = "application/json";
  const res = await fetch(`${ORIGIN}${path}`, {
    method,
    headers: reqHeaders,
    body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body),
    redirect: "manual",
  });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    /* non-JSON body */
  }
  const setCookies = typeof res.headers.getSetCookie === "function" ? res.headers.getSetCookie() : [];
  return {
    status: res.status,
    location: res.headers.get("location"),
    contentType: res.headers.get("content-type"),
    cacheControl: res.headers.get("cache-control"),
    setCookies,
    text,
    json,
  };
}

function extractSessionCookie(setCookies) {
  for (const raw of setCookies) {
    const match = raw.match(/jata_session=([^;]+)/);
    if (match) return match[1];
  }
  return null;
}

async function waitForServer(timeoutMs = 60_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${ORIGIN}/health`);
      if (res.ok) {
        const body = await res.json();
        if (body.status === "ok" && body.db === "up") return body;
      }
    } catch {
      /* waiting */
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error("Timed out waiting for local production Next.js server /health");
}

async function snap(page, filename) {
  const out = resolve(EVIDENCE_DIR, filename);
  await page.screenshot({ path: out, fullPage: false });
  screenshots.push(filename);
  return out;
}

const serverEnv = {
  ...process.env,
  NODE_ENV: "production",
  ERP_PRO_ENABLED: "true",
  PUBLIC_BASE_URL: ORIGIN,
  NEXTAUTH_URL: ORIGIN,
  PORT: String(PORT),
  HOSTNAME: "127.0.0.1",
};
delete serverEnv.AUTOMATION_WORKER_ENABLED;
delete serverEnv.AUTOMATION_WORKER_SECRET;
delete serverEnv.AI_FRONTDESK_GRAPH;

let serverProc = null;
let browser = null;
let serverStderr = "";

async function run() {
  console.log(`[acceptance] Starting production Next.js server on ${ORIGIN} (NODE_ENV=production, fail-closed flags unset)...`);
  serverProc = spawn("node", ["node_modules/next/dist/bin/next", "start", "-H", "127.0.0.1", "-p", String(PORT)], {
    cwd: process.cwd(),
    env: serverEnv,
    stdio: ["ignore", "pipe", "pipe"],
  });
  serverProc.stderr.on("data", (d) => {
    serverStderr += d.toString();
  });

  const health = await waitForServer();
  record("SETUP", "Production-build Next.js server healthy against real PostgreSQL", health.db === "up", JSON.stringify(health));

  // =========================================================================
  // SECTION 2E: UNAUTHENTICATED & FAIL-CLOSED EXACT HTTP VERIFICATION
  // =========================================================================
  const unauthProbes = [
    { label: "GET /health", method: "GET", path: "/health", expect: (r) => r.status === 200 && r.json?.db === "up" },
    { label: "GET /studio-preview (production disabled)", method: "GET", path: "/studio-preview", expect: (r) => r.status === 404 },
    { label: "GET /b/nyumbani-kitchen (public demo)", method: "GET", path: "/b/nyumbani-kitchen", expect: (r) => r.status === 200 },
    { label: "GET /b/nyumbani-kitchen/ai (unpaid/unpublished fail-closed)", method: "GET", path: "/b/nyumbani-kitchen/ai", expect: (r) => r.status === 404 },
    { label: "GET /b/nyumbani-kitchen/ai?preview=1 (unauth redirect)", method: "GET", path: "/b/nyumbani-kitchen/ai?preview=1", expect: (r) => [302, 307].includes(r.status) && String(r.location || "").includes("/login") },
    { label: "GET /b/nyumbani-kitchen/nonexistent-site", method: "GET", path: "/b/nyumbani-kitchen/nonexistent-site", expect: (r) => r.status === 404 },
    { label: "GET /b/nonexistent-tenant-isolation-check", method: "GET", path: "/b/nonexistent-tenant-isolation-check", expect: (r) => r.status === 404 },
    { label: "GET /dashboard (unauth redirect)", method: "GET", path: "/dashboard", expect: (r) => [302, 307].includes(r.status) && String(r.location || "").includes("/login") },
    { label: "GET /dashboard/studio (unauth redirect)", method: "GET", path: "/dashboard/studio", expect: (r) => [302, 307].includes(r.status) && String(r.location || "").includes("/login") },
    { label: "GET /dashboard/autopilot (unauth redirect)", method: "GET", path: "/dashboard/autopilot", expect: (r) => [302, 307].includes(r.status) && String(r.location || "").includes("/login") },
    { label: "GET /dashboard/ai (unauth redirect)", method: "GET", path: "/dashboard/ai", expect: (r) => [302, 307].includes(r.status) && String(r.location || "").includes("/login") },
    { label: "GET /dashboard/erp/synthetic-id/workflows (unauth redirect)", method: "GET", path: "/dashboard/erp/synthetic-id/workflows", expect: (r) => [302, 307].includes(r.status) && String(r.location || "").includes("/login") },
    { label: "GET /admin (unauth redirect)", method: "GET", path: "/admin", expect: (r) => [302, 307].includes(r.status) && String(r.location || "").includes("/login") },
    { label: "GET /api/studio/openpage/document?websiteId=x (canonical fail-closed)", method: "GET", path: "/api/studio/openpage/document?websiteId=x", expect: (r) => r.status === 401 && Boolean(r.json?.error) },
    { label: "GET /api/experience?businessId=x (retired legacy 404)", method: "GET", path: "/api/experience?businessId=x", expect: (r) => r.status === 404 },
    { label: "GET /api/studio/websites?businessId=x (retired legacy 404)", method: "GET", path: "/api/studio/websites?businessId=x", expect: (r) => r.status === 404 },
    { label: "GET /api/studio/health?businessId=x (retired legacy 404)", method: "GET", path: "/api/studio/health?businessId=x", expect: (r) => r.status === 404 },
    { label: "GET /api/automation/workflows?businessId=x", method: "GET", path: "/api/automation/workflows?businessId=x", expect: (r) => r.status === 401 },
    { label: "GET /api/automation/catalogue", method: "GET", path: "/api/automation/catalogue", expect: (r) => r.status === 401 },
    { label: "GET /api/automation/templates", method: "GET", path: "/api/automation/templates", expect: (r) => r.status === 401 },
    { label: "GET /api/automation/runs?businessId=x", method: "GET", path: "/api/automation/runs?businessId=x", expect: (r) => r.status === 401 },
    { label: "POST /api/automation/dispatch (unauth)", method: "POST", path: "/api/automation/dispatch", body: { businessId: "x" }, expect: (r) => r.status === 401 },
    { label: "GET /api/cron/automation-worker (method check)", method: "GET", path: "/api/cron/automation-worker", expect: (r) => r.status === 405 && Boolean(r.json?.error) },
    { label: "POST /api/cron/automation-worker (disabled fail-closed)", method: "POST", path: "/api/cron/automation-worker", body: {}, expect: (r) => r.status === 503 && r.json?.reason === "not_enabled" },
    { label: "POST /api/cron/automation-worker with fake Bearer (still disabled 503)", method: "POST", path: "/api/cron/automation-worker", headers: { authorization: "Bearer synthetic-not-enabled-token-1234567890" }, body: {}, expect: (r) => r.status === 503 && r.json?.reason === "not_enabled" },
    { label: "GET /api/ai/dashboard?businessId=x", method: "GET", path: "/api/ai/dashboard?businessId=x", expect: (r) => r.status === 401 },
    { label: "GET /api/ai/status?businessId=x", method: "GET", path: "/api/ai/status?businessId=x", expect: (r) => r.status === 401 },
    { label: "GET /api/ai/brain?businessId=x", method: "GET", path: "/api/ai/brain?businessId=x", expect: (r) => r.status === 401 },
    { label: "GET /api/ai/config?businessId=x", method: "GET", path: "/api/ai/config?businessId=x", expect: (r) => r.status === 401 },
    { label: "POST /api/ai/chat (unauth live on unpaid demo)", method: "POST", path: "/api/ai/chat", body: { slug: "nyumbani-kitchen", message: "What are your prices?" }, expect: (r) => [402, 404].includes(r.status) && r.json?.blocked === true },
    { label: "POST /api/ai/chat (unauth preview=true)", method: "POST", path: "/api/ai/chat", body: { slug: "nyumbani-kitchen", message: "Preview test", preview: true }, expect: (r) => r.status === 401 },
    { label: "GET /api/voice/readiness", method: "GET", path: "/api/voice/readiness", expect: (r) => [200, 401, 403].includes(r.status) },
  ];

  for (const probe of unauthProbes) {
    const res = await rawHttp(probe.path, { method: probe.method, body: probe.body, headers: probe.headers });
    const bodyPreview = res.json ? JSON.stringify(res.json) : res.text.slice(0, 140).replace(/\s+/g, " ");
    httpEvidence.push({
      group: "2E-unauth",
      label: probe.label,
      method: probe.method,
      path: probe.path,
      status: res.status,
      location: res.location,
      body: res.json ?? (res.text.length < 300 ? res.text : `<HTML ${res.text.length} bytes>`),
    });
    record("2E", probe.label, probe.expect(res), `HTTP ${res.status}${res.location ? ` -> ${res.location}` : ""} | ${bodyPreview.slice(0, 180)}`);
  }

  // =========================================================================
  // REGISTER & LOGIN SYNTHETIC TENANTS: OWNER-A, OWNER-B, AND VIEWER-A
  // =========================================================================
  const emailA = `owner-a-${stamp}@synthetic.test`;
  const emailB = `owner-b-${stamp}@synthetic.test`;
  const emailViewerA = `viewer-a-${stamp}@synthetic.test`;

  const regA = await rawHttp("/api/auth/register", {
    method: "POST",
    body: { name: "Synthetic Owner A", businessName: `Alpha Studio Kitchen ${stamp}`, category: "food", phone: "0711000101", email: emailA, password },
  });
  const regB = await rawHttp("/api/auth/register", {
    method: "POST",
    body: { name: "Synthetic Owner B", businessName: `Beta Salon Care ${stamp}`, category: "salon", phone: "0711000202", email: emailB, password },
  });
  const regViewer = await rawHttp("/api/auth/register", {
    method: "POST",
    body: { name: "Synthetic Viewer A", businessName: `Viewer Temp Biz ${stamp}`, category: "retail", phone: "0711000303", email: emailViewerA, password },
  });
  record("AUTH", "Synthetic Tenant A & B real HTTP registration", [200, 201].includes(regA.status) && [200, 201].includes(regB.status) && [200, 201].includes(regViewer.status), `regA=${regA.status} regB=${regB.status} regViewer=${regViewer.status}`);

  const userA = await prisma.user.findUnique({ where: { email: emailA } });
  const userB = await prisma.user.findUnique({ where: { email: emailB } });
  const userViewerA = await prisma.user.findUnique({ where: { email: emailViewerA } });
  const bizA = await prisma.business.findFirst({ where: { ownerId: userA.id } });
  const bizB = await prisma.business.findFirst({ where: { ownerId: userB.id } });
  const bizViewer = await prisma.business.findFirst({ where: { ownerId: userViewerA.id } });

  createdUserIds.push(userA.id, userB.id, userViewerA.id);
  createdBusinessIds.push(bizA.id, bizB.id, bizViewer.id);

  // Add Viewer-A as VIEWER member on Business A (for RBAC tests)
  await prisma.businessMember.create({
    data: { businessId: bizA.id, userId: userViewerA.id, role: "VIEWER" },
  });

  // Seed synthetic catalogue item + enquiry on Business A so Studio, AI Front Desk, and Customer Data isolation are realistic
  await prisma.product.create({
    data: {
      businessId: bizA.id,
      name: `Synthetic Pilau Platter ${stamp}`,
      description: "Synthetic test menu item for post-release acceptance",
      basePriceKES: 750,
      currency: "KES",
      stockStatus: "IN_STOCK",
    },
  });
  await prisma.customerEnquiry.create({
    data: {
      businessId: bizA.id,
      reference: `ENQ-SYNTH-${stamp}`,
      requestKey: `req-synth-${stamp}`,
      customerName: "Synthetic Customer Alpha",
      contactMethod: "PHONE",
      contactValue: "+254700000111",
      subject: `Private Enquiry Secret ${stamp}`,
      message: `Confidential Alpha enquiry ${stamp}`,
      status: "NEW",
    },
  });

  // Real HTTP logins (verify cookie-based auth)
  const loginA = await rawHttp("/api/auth/login", { method: "POST", body: { email: emailA, password } });
  const loginB = await rawHttp("/api/auth/login", { method: "POST", body: { email: emailB, password } });
  const loginViewer = await rawHttp("/api/auth/login", { method: "POST", body: { email: emailViewerA, password } });
  const tokenA = extractSessionCookie(loginA.setCookies);
  const tokenB = extractSessionCookie(loginB.setCookies);
  const tokenViewer = extractSessionCookie(loginViewer.setCookies);
  const cookieA = `jata_session=${tokenA}`;
  const cookieB = `jata_session=${tokenB}`;
  const cookieViewer = `jata_session=${tokenViewer}`;
  record("AUTH", "Real HTTP login issues HttpOnly jata_session cookies for Owner-A, Owner-B, Viewer-A", Boolean(tokenA && tokenB && tokenViewer), `loginA=${loginA.status} loginB=${loginB.status} loginViewer=${loginViewer.status}`);

  // Launch real headless Chromium 153
  browser = await puppeteer.launch({
    executablePath: CHROME_PATH,
    headless: true,
    args: ["--no-sandbox", "--disable-dev-shm-usage"],
  });

  async function browserPageWithCookie(token, viewport = { width: 1366, height: 860 }) {
    const context = await browser.createBrowserContext();
    const page = await context.newPage();
    await page.setViewport(viewport);
    page.setDefaultTimeout(30_000);
    const pageErrors = [];
    page.on("pageerror", (err) => pageErrors.push(String(err.message || err).slice(0, 220)));
    if (token) {
      await page.setCookie({ name: "jata_session", value: token, url: ORIGIN, httpOnly: true });
    }
    return { context, page, pageErrors };
  }

  // =========================================================================
  // SECTION 2A: WEBSITE STUDIO AUTHENTICATED WALKTHROUGH (UNPAID DRAFT, PREVIEW, PAYMENT GATE, LEGACY PRESERVATION, PUBLISH, ROLLBACK, MULTI-SITE)
  // =========================================================================
  function withHeroHeadline(config, headline) {
    const next = structuredClone(config);
    const updateBlocks = (blocks) => {
      if (!Array.isArray(blocks)) return;
      const hero = blocks.find((b) => b?.type === "hero") || blocks[0];
      if (hero && hero.props && typeof hero.props === "object") {
        hero.props.headline = headline;
        hero.props.title = headline;
      }
    };
    updateBlocks(next.blocks);
    if (Array.isArray(next.pages) && next.pages[0]) {
      updateBlocks(next.pages[0].blocks);
    }
    return next;
  }

  // Real Chromium walkthrough: unpaid Owner-A opens canonical Website Studio (/dashboard/businesses/[id]/studio)
  {
    const { context, page, pageErrors } = await browserPageWithCookie(tokenA);
    await page.goto(`${ORIGIN}/dashboard/businesses/${bizA.id}/studio`, { waitUntil: "networkidle2" });
    await new Promise((r) => setTimeout(r, 900));
    const studioText = await page.evaluate(() => document.body.innerText);
    const hasStudioControls = /Website Studio|Generate|Preview|Publish|Draft/i.test(studioText);
    const noOpenPageLeak = !/\bOpenPage\b/i.test(studioText);
    await snap(page, "01-studio-canvas-authenticated.png");
    record("2A", "Real Chromium: Unpaid Owner-A opens canonical Website Studio (/dashboard/businesses/[id]/studio) with zero OpenPage leak", hasStudioControls && noOpenPageLeak && pageErrors.length === 0, `errors=${pageErrors.length} noOpenPageLeak=${noOpenPageLeak} url=${page.url()}`);
    await context.close();
  }

  // Confirm retired /canvas editor route returns 404 for authenticated owner
  const retiredCanvas = await rawHttp(`/dashboard/businesses/${bizA.id}/canvas`, { cookie: cookieA });
  record("2A", "Retired legacy /dashboard/businesses/[id]/canvas returns HTTP 404 for authenticated owner", retiredCanvas.status === 404, `HTTP ${retiredCanvas.status}`);

  const defaultSiteA = await prisma.studioWebsite.findFirst({ where: { businessId: bizA.id, isDefault: true } });
  record("2A", "Default canonical StudioWebsite exists for Owner-A after opening Website Studio", Boolean(defaultSiteA?.id), `siteId=${defaultSiteA?.id}`);
  if (!defaultSiteA?.id) {
    throw new Error("Default StudioWebsite was not provisioned for Business A");
  }

  // Pure read-only GET /api/studio/openpage/document must perform ZERO database writes
  const docCountBeforeGet = await prisma.openPageSiteDocument.count({ where: { websiteId: defaultSiteA.id } });
  const contentA1 = await rawHttp(`/api/studio/openpage/document?websiteId=${encodeURIComponent(defaultSiteA.id)}`, { cookie: cookieA });
  const docCountAfterGet = await prisma.openPageSiteDocument.count({ where: { websiteId: defaultSiteA.id } });
  const initialDraftVersion = contentA1.json?.document?.draftVersion ?? 0;
  record("2A", "GET /api/studio/openpage/document is strictly read-only (HTTP 200, zero DB writes)", contentA1.status === 200 && docCountBeforeGet === 0 && docCountAfterGet === 0 && initialDraftVersion === 0, `HTTP ${contentA1.status} before=${docCountBeforeGet} after=${docCountAfterGet} draftVersion=${initialDraftVersion}`);

  // Unpaid native generation via canonical POST /api/studio/openpage/native-generate
  const generated = await rawHttp("/api/studio/openpage/native-generate", {
    method: "POST",
    cookie: cookieA,
    body: {
      websiteId: defaultSiteA.id,
      prompt: `Warm Nairobi Kenyan kitchen website for ${bizA.name} featuring pilau platters and takeaway`,
      mode: "generate",
    },
  });
  record("2A", "Unpaid Owner-A generates canonical Website Studio draft via POST /api/studio/openpage/native-generate", generated.status === 200 && Array.isArray(generated.json?.config?.blocks) && generated.json.config.blocks.length > 0, `HTTP ${generated.status} blocks=${generated.json?.config?.blocks?.length ?? 0}`);

  // Save synthetic draft V1 with unique marker via versioned PUT /api/studio/openpage/document
  const draftMarkerV1 = `SYNTH_STUDIO_V1_${stamp}`;
  const baseDraftConfig = generated.json?.config || {
    name: bizA.name,
    blocks: [{ id: "hero-1", type: "hero", variant: "centered", props: { headline: draftMarkerV1, subheadline: "Kenyan kitchen" } }],
  };
  const docV1 = withHeroHeadline(baseDraftConfig, draftMarkerV1);
  const saveV1 = await rawHttp("/api/studio/openpage/document", {
    method: "PUT",
    cookie: cookieA,
    body: {
      websiteId: defaultSiteA.id,
      expectedDraftVersion: contentA1.json?.document?.draftVersion ?? 0,
      config: docV1,
      source: "acceptance_v1",
    },
  });
  const v1DraftVer = saveV1.json?.draftVersion;
  record("2A", "Unpaid Owner-A saves synthetic Website Studio draft V1 with CAS version guard", saveV1.status === 200 && v1DraftVer === 1, `HTTP ${saveV1.status} draftVersion=${v1DraftVer} body=${JSON.stringify(saveV1.json).slice(0, 180)}`);

  // Stale CAS write must be refused (409)
  const staleSave = await rawHttp("/api/studio/openpage/document", {
    method: "PUT",
    cookie: cookieA,
    body: {
      websiteId: defaultSiteA.id,
      expectedDraftVersion: 0,
      config: docV1,
      source: "stale_edit",
    },
  });
  record("2A", "Stale draft version write refused (CAS 409)", staleSave.status === 409, `HTTP ${staleSave.status} code=${staleSave.json?.code}`);

  // Unpaid publish MUST fail closed (403 website_studio_entitlement_required) without mutating draft or publishing
  const unpaidPub = await rawHttp("/api/studio/openpage/publish", {
    method: "POST",
    cookie: cookieA,
    body: { websiteId: defaultSiteA.id, expectedDraftVersion: v1DraftVer, expectedPublishedVersion: 0 },
  });
  httpEvidence.push({ group: "2A-studio", label: "POST /api/studio/openpage/publish (unpaid fail-closed)", status: unpaidPub.status, body: unpaidPub.json });
  record("2A", "Unpaid Website Studio publish fails closed (HTTP 403 payment gate)", unpaidPub.status === 403 && unpaidPub.json?.requires === "PAYMENT", `HTTP ${unpaidPub.status} code=${unpaidPub.json?.code} requires=${unpaidPub.json?.requires}`);

  // Unauthenticated public preview parameter must NOT expose draftMarkerV1
  const anonPreviewCheck = await rawHttp(`/b/${bizA.slug}?preview=draft`);
  record("2A", "Anonymous /b/<slug>?preview=draft never exposes unpublished draft", !anonPreviewCheck.text.includes(draftMarkerV1), `HTTP ${anonPreviewCheck.status} containsMarker=${anonPreviewCheck.text.includes(draftMarkerV1)}`);

  // Real Chromium walkthrough of Unpaid Authenticated Draft Preview (strictly read-only SSR)
  {
    const { context, page, pageErrors } = await browserPageWithCookie(tokenA);
    await page.goto(`${ORIGIN}/dashboard/businesses/${bizA.id}/preview`, { waitUntil: "networkidle2" });
    await new Promise((r) => setTimeout(r, 1200));
    const previewInfo = await page.evaluate((marker) => {
      const iframe = document.querySelector('iframe[title="Draft preview"]');
      const iframeText = iframe?.contentDocument?.body?.innerText || "";
      const topText = document.body.innerText || "";
      return {
        hasIframe: Boolean(iframe),
        markerVisible: iframeText.includes(marker) || topText.includes(marker),
        noOpenPageLeak: !/\bOpenPage\b/i.test(topText) && !/\bOpenPage\b/i.test(iframeText),
        topSnippet: topText.slice(0, 140).replace(/\s+/g, " "),
      };
    }, draftMarkerV1);
    await snap(page, "02-studio-draft-preview-authenticated.png");
    record("2A", "Real Chromium: Unpaid Owner-A Draft Preview displays unpublished synthetic draft V1 without OpenPage leak", previewInfo.hasIframe && previewInfo.markerVisible && previewInfo.noOpenPageLeak && pageErrors.length === 0, JSON.stringify({ ...previewInfo, pageErrors }));
    await context.close();
  }

  // Existing legacy website preservation: reading an unmigrated legacy StudioWebsiteContent must convert read-only without mutating legacy rows or auto-creating OpenPageSiteDocument
  const legacyMarker = `SYNTH_LEGACY_PRESERVED_${stamp}`;
  const legacyDocJson = JSON.stringify({
    version: 1,
    categoryKey: "food",
    themeKey: "warm-kitchen",
    brand: { businessName: bizA.name, tagline: legacyMarker },
    settings: { phone: "0711000101" },
    sections: [{ id: "sec-hero", type: "hero", visible: true, title: legacyMarker, subtitle: "Preserved legacy subtitle" }],
    seo: { title: `Legacy SEO ${stamp}`, description: "Preserved legacy SEO description" },
  });
  const legacySiteRow = await prisma.studioWebsite.create({
    data: {
      workspaceId: defaultSiteA.workspaceId,
      businessId: bizA.id,
      name: "Legacy Preserved Site",
      slug: `legacy-${stamp}`,
      isDefault: false,
      status: "PUBLISHED",
      content: {
        create: {
          draftJson: legacyDocJson,
          publishedJson: legacyDocJson,
          draftVersion: 4,
          publishedVersion: 2,
        },
      },
    },
  });
  const legacyGet = await rawHttp(`/api/studio/openpage/document?websiteId=${encodeURIComponent(legacySiteRow.id)}`, { cookie: cookieA });
  const legacyOpenPageCount = await prisma.openPageSiteDocument.count({ where: { websiteId: legacySiteRow.id } });
  const legacyRowAfter = await prisma.studioWebsiteContent.findUnique({ where: { websiteId: legacySiteRow.id } });
  record("2A", "Legacy website preservation: GET /api/studio/openpage/document converts read-only without mutating legacy rows or writing OpenPageSiteDocument", legacyGet.status === 200 && JSON.stringify(legacyGet.json?.document?.config || {}).includes(legacyMarker) && legacyGet.json?.document?.draftVersion === 0 && legacyOpenPageCount === 0 && legacyRowAfter?.draftJson === legacyDocJson && legacyRowAfter?.publishedJson === legacyDocJson, `HTTP ${legacyGet.status} draftVer=${legacyGet.json?.document?.draftVersion} openPageCount=${legacyOpenPageCount} preservedDraft=${legacyRowAfter?.draftJson === legacyDocJson}`);

  // Grant synthetic Website Studio entitlement in LOCAL disposable PostgreSQL ONLY (never production!)
  const interactivePlan = await prisma.planConfig.findUnique({ where: { key: "INTERACTIVE_BUSINESS" } });
  await prisma.subscription.create({
    data: {
      businessId: bizA.id,
      userId: userA.id,
      planId: interactivePlan.id,
      status: "ACTIVE",
      startAt: new Date(),
      expiresAt: new Date(Date.now() + 30 * 86_400_000),
    },
  });
  await prisma.payment.create({
    data: {
      reference: `SYNTH-STUDIO-${stamp}`,
      businessId: bizA.id,
      userId: userA.id,
      planId: interactivePlan.id,
      amount: interactivePlan.priceKES * 100,
      currency: "KES",
      status: "PAID",
      purpose: "SUBSCRIPTION",
    },
  });
  await prisma.interactiveBusinessEntitlement.upsert({
    where: { businessId: bizA.id },
    create: {
      businessId: bizA.id,
      packageKey: interactivePlan.key,
      status: "ACTIVE",
      activatedAt: new Date(),
      expiresAt: new Date(Date.now() + 30 * 86_400_000),
    },
    update: { status: "ACTIVE", expiresAt: new Date(Date.now() + 30 * 86_400_000) },
  });

  // Inline data:image/ media policy guard must refuse unsafe inline image persistence
  const inlineMediaConfig = structuredClone(docV1);
  inlineMediaConfig.seo = { ...(inlineMediaConfig.seo || {}), ogImage: "data:image/png;base64,iVBORw0KGgo=" };
  const inlineMediaSave = await rawHttp("/api/studio/openpage/document", {
    method: "PUT",
    cookie: cookieA,
    body: { websiteId: defaultSiteA.id, expectedDraftVersion: v1DraftVer, config: inlineMediaConfig },
  });
  record("2A", "Inline media policy refuses data:image/ URLs on PUT /api/studio/openpage/document", [400, 422].includes(inlineMediaSave.status), `HTTP ${inlineMediaSave.status} body=${JSON.stringify(inlineMediaSave.json).slice(0, 140)}`);

  // Publish V1
  const pubV1 = await rawHttp("/api/studio/openpage/publish", {
    method: "POST",
    cookie: cookieA,
    body: { websiteId: defaultSiteA.id, expectedDraftVersion: v1DraftVer, expectedPublishedVersion: 0 },
  });
  record("2A", "Owner-A publishes Website Studio V1 with synthetic local entitlement", pubV1.status === 200 && pubV1.json?.published === true && pubV1.json?.version === 1, `HTTP ${pubV1.status} version=${pubV1.json?.version}`);

  const liveV1 = await rawHttp(`/b/${bizA.slug}`);
  record("2A", "Public storefront /b/<slugA> serves published V1 marker", liveV1.status === 200 && liveV1.text.includes(draftMarkerV1), `HTTP ${liveV1.status} containsV1=${liveV1.text.includes(draftMarkerV1)}`);

  // Save V2 without mutating live, then publish V2, then test Rollback to V1
  const draftMarkerV2 = `SYNTH_STUDIO_V2_${stamp}`;
  const docV2 = withHeroHeadline(docV1, draftMarkerV2);

  const saveV2 = await rawHttp("/api/studio/openpage/document", {
    method: "PUT",
    cookie: cookieA,
    body: { websiteId: defaultSiteA.id, expectedDraftVersion: v1DraftVer, config: docV2, source: "acceptance_v2" },
  });
  const v2DraftVer = saveV2.json?.draftVersion;
  const liveBeforeV2Pub = await rawHttp(`/b/${bizA.slug}`);
  record("2A", "Post-publish draft edit V2 does not mutate live storefront before publish", saveV2.status === 200 && v2DraftVer === 2 && liveBeforeV2Pub.text.includes(draftMarkerV1) && !liveBeforeV2Pub.text.includes(draftMarkerV2), `saveV2=${saveV2.status} draftVersion=${v2DraftVer}`);

  const pubV2 = await rawHttp("/api/studio/openpage/publish", {
    method: "POST",
    cookie: cookieA,
    body: { websiteId: defaultSiteA.id, expectedDraftVersion: v2DraftVer, expectedPublishedVersion: pubV1.json.version },
  });
  const liveV2 = await rawHttp(`/b/${bizA.slug}`);
  record("2A", "Owner-A publishes Website Studio V2 and public storefront updates cleanly", pubV2.status === 200 && pubV2.json?.version === 2 && liveV2.text.includes(draftMarkerV2), `pubV2=${pubV2.status} version=${pubV2.json?.version} containsV2=${liveV2.text.includes(draftMarkerV2)}`);

  // Rollback to V1 via canonical /api/studio/openpage/rollback
  const rollbackRes = await rawHttp("/api/studio/openpage/rollback", {
    method: "POST",
    cookie: cookieA,
    body: {
      websiteId: defaultSiteA.id,
      targetVersion: pubV1.json.version,
      expectedPublishedVersion: pubV2.json.version,
      expectedDraftVersion: v2DraftVer,
    },
  });
  const liveAfterRollback = await rawHttp(`/b/${bizA.slug}`);
  record("2A", "Owner-A rolls back published Website Studio site to V1 snapshot (monotonic V3)", rollbackRes.status === 200 && rollbackRes.json?.restored === true && rollbackRes.json?.publishedVersion === 3 && rollbackRes.json?.rolledBackTo === 1 && liveAfterRollback.text.includes(draftMarkerV1) && !liveAfterRollback.text.includes(draftMarkerV2), `HTTP ${rollbackRes.status} publishedVersion=${rollbackRes.json?.publishedVersion} rolledBackTo=${rollbackRes.json?.rolledBackTo} restoredV1=${liveAfterRollback.text.includes(draftMarkerV1)}`);

  // Create isolated secondary StudioWebsite in local disposable PG to verify multi-site route & unpublish isolation
  const site2Slug = `promo-${stamp}`;
  const site2Marker = `SYNTH_SITE2_MARKER_${stamp}`;
  const docSite2 = withHeroHeadline(docV1, site2Marker);

  const site2Row = await prisma.studioWebsite.create({
    data: {
      workspaceId: defaultSiteA.workspaceId,
      businessId: bizA.id,
      name: "Synthetic Promo Subsite",
      slug: site2Slug,
      isDefault: false,
      status: "DRAFT",
    },
  });
  const saveSite2 = await rawHttp("/api/studio/openpage/document", {
    method: "PUT",
    cookie: cookieA,
    body: { websiteId: site2Row.id, expectedDraftVersion: 0, config: docSite2, source: "promo_site_draft" },
  });
  const site2DraftVer = saveSite2.json?.draftVersion;
  const pubSite2 = await rawHttp("/api/studio/openpage/publish", {
    method: "POST",
    cookie: cookieA,
    body: { websiteId: site2Row.id, expectedDraftVersion: site2DraftVer, expectedPublishedVersion: 0 },
  });
  const liveSite1DuringMulti = await rawHttp(`/b/${bizA.slug}`);
  const liveSite2DuringMulti = await rawHttp(`/b/${bizA.slug}/${site2Slug}`);
  record("2A", "Multi-site isolation: /b/<slugA> and /b/<slugA>/<site2> serve independent published documents", pubSite2.status === 200 && liveSite1DuringMulti.text.includes(draftMarkerV1) && !liveSite1DuringMulti.text.includes(site2Marker) && liveSite2DuringMulti.status === 200 && liveSite2DuringMulti.text.includes(site2Marker) && !liveSite2DuringMulti.text.includes(draftMarkerV1), `pubSite2=${pubSite2.status} site1Status=${liveSite1DuringMulti.status} site2Status=${liveSite2DuringMulti.status}`);

  const unpubSite2 = await rawHttp("/api/studio/openpage/publish", {
    method: "POST",
    cookie: cookieA,
    body: { action: "unpublish", websiteId: site2Row.id, expectedDraftVersion: site2DraftVer, expectedPublishedVersion: pubSite2.json?.version },
  });
  const site2AfterUnpub = await rawHttp(`/b/${bizA.slug}/${site2Slug}`);
  const site1AfterUnpub = await rawHttp(`/b/${bizA.slug}`);
  record("2A", "Multi-site unpublish isolation: unpublishing Site 2 hides /b/<slugA>/<site2> (404) while default /b/<slugA> stays live (200)", unpubSite2.status === 200 && site2AfterUnpub.status === 404 && site1AfterUnpub.status === 200 && site1AfterUnpub.text.includes(draftMarkerV1), `unpub=${unpubSite2.status} site2After=${site2AfterUnpub.status} site1After=${site1AfterUnpub.status}`);

  // Also test Viewer-A cannot edit or publish Business A's Website Studio site
  const viewerEditStudio = await rawHttp("/api/studio/openpage/document", {
    method: "PUT",
    cookie: cookieViewer,
    body: { websiteId: defaultSiteA.id, expectedDraftVersion: rollbackRes.json?.draftVersion ?? 3, config: docV2 },
  });
  const viewerPublishStudio = await rawHttp("/api/studio/openpage/publish", {
    method: "POST",
    cookie: cookieViewer,
    body: { websiteId: defaultSiteA.id, expectedDraftVersion: rollbackRes.json?.draftVersion ?? 3, expectedPublishedVersion: rollbackRes.json?.publishedVersion ?? 3 },
  });
  record("2A", "RBAC: Business A VIEWER role cannot save or publish Website Studio draft (HTTP 403)", viewerEditStudio.status === 403 && viewerPublishStudio.status === 403, `edit=${viewerEditStudio.status} publish=${viewerPublishStudio.status}`);

  // =========================================================================
  // SECTION 2B: AUTOMATION ENGINE AUTHENTICATED WORKFLOW AUTHORING & VISIBILITY
  // =========================================================================
  // Grant synthetic ERP_PRO entitlement in LOCAL disposable PostgreSQL ONLY so /dashboard/erp/[bizA]/workflows is reachable
  const erpPlan = await prisma.planConfig.findUnique({ where: { key: "ERP_PRO" } });
  await prisma.erpSubscription.create({
    data: {
      businessId: bizA.id,
      userId: userA.id,
      planId: erpPlan.id,
      planKey: erpPlan.key,
      status: "ACTIVE",
      startAt: new Date(),
      expiresAt: new Date(Date.now() + 30 * 86_400_000),
    },
  });
  await prisma.erpEntitlement.upsert({
    where: { businessId: bizA.id },
    create: {
      businessId: bizA.id,
      packageKey: erpPlan.key,
      status: "ACTIVE",
      activatedAt: new Date(),
      expiresAt: new Date(Date.now() + 30 * 86_400_000),
    },
    update: { status: "ACTIVE", expiresAt: new Date(Date.now() + 30 * 86_400_000) },
  });

  let createdWorkflowId = null;
  const wfName = `Synthetic Enquiry Flow ${stamp}`;
  {
    const { context, page, pageErrors } = await browserPageWithCookie(tokenA);
    // 1. Open empty workflows list
    await page.goto(`${ORIGIN}/dashboard/erp/${bizA.id}/workflows`, { waitUntil: "networkidle2" });
    await new Promise((r) => setTimeout(r, 600));
    const listTextEmpty = await page.evaluate(() => document.body.innerText);
    record("2B", "Real Chromium: Owner-A opens Automation Workflows list (/dashboard/erp/[id]/workflows)", /Workflows/i.test(listTextEmpty) && pageErrors.length === 0, `errors=${pageErrors.length}`);

    // 2. Open New Workflow editor (/dashboard/erp/[id]/workflows/new)
    await page.goto(`${ORIGIN}/dashboard/erp/${bizA.id}/workflows/new`, { waitUntil: "networkidle2" });
    await new Promise((r) => setTimeout(r, 600));

    // Fill Name, Description, click Add step (action.notify_owner), fill Message, click Create workflow
    await page.evaluate((nameVal, descVal) => {
      const inputs = [...document.querySelectorAll(".wf-editor-head input")];
      const setNative = (el, val) => {
        const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), "value")?.set;
        setter?.call(el, val);
        el.dispatchEvent(new Event("input", { bubbles: true }));
        el.dispatchEvent(new Event("change", { bubbles: true }));
      };
      if (inputs[0]) setNative(inputs[0], nameVal);
      if (inputs[1]) setNative(inputs[1], descVal);
    }, wfName, "Notify owner on synthetic enquiry");

    // Click "Add step" button to add action.notify_owner
    await page.evaluate(() => {
      const btn = [...document.querySelectorAll("button")].find((b) => /Add step/i.test(b.textContent || ""));
      btn?.click();
    });
    await new Promise((r) => setTimeout(r, 300));

    // Fill the textarea for action.notify_owner message
    await page.evaluate((s) => {
      const ta = document.querySelector(".wf-steps textarea");
      if (ta) {
        const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
        setter?.call(ta, `Synthetic enquiry received (${s}) for {{data.subjectId}}`);
        ta.dispatchEvent(new Event("input", { bubbles: true }));
        ta.dispatchEvent(new Event("change", { bubbles: true }));
      }
    }, stamp);
    await snap(page, "03-automation-workflow-editor-new.png");

    // Click "Create workflow" and wait for navigation to /workflows/<id>
    await Promise.all([
      page.waitForNavigation({ waitUntil: "networkidle2", timeout: 20_000 }).catch(() => null),
      page.evaluate(() => {
        const btn = [...document.querySelectorAll("button")].find((b) => /Create workflow/i.test(b.textContent || ""));
        btn?.click();
      }),
    ]);
    await new Promise((r) => setTimeout(r, 700));
    const afterUrl = page.url();
    const idMatch = afterUrl.match(/\/workflows\/([^/?#]+)$/);
    createdWorkflowId = idMatch && idMatch[1] !== "new" ? idMatch[1] : null;
    await snap(page, "04-automation-workflow-detail.png");
    record("2B", "Real Chromium: Owner-A creates workflow via WorkflowEditor UI and redirects to detail view", Boolean(createdWorkflowId) && pageErrors.length === 0, `url=${afterUrl} workflowId=${createdWorkflowId} errors=${pageErrors.length}`);

    // Navigate back to /workflows list to verify visibility
    await page.goto(`${ORIGIN}/dashboard/erp/${bizA.id}/workflows`, { waitUntil: "networkidle2" });
    await new Promise((r) => setTimeout(r, 600));
    const listTextAfter = await page.evaluate(() => document.body.innerText);
    await snap(page, "05-automation-workflows-list.png");
    record("2B", "Real Chromium: Created workflow appears in /dashboard/erp/[id]/workflows with status badge", listTextAfter.includes(wfName), `containsName=${listTextAfter.includes(wfName)}`);

    // Open Automation Rules view (/dashboard/erp/[id]/automation)
    await page.goto(`${ORIGIN}/dashboard/erp/${bizA.id}/automation`, { waitUntil: "networkidle2" });
    await new Promise((r) => setTimeout(r, 500));
    const rulesText = await page.evaluate(() => document.body.innerText);
    await snap(page, "06-automation-rules.png");
    record("2B", "Real Chromium: Owner-A views ERP Automation Rules & Run History", /Automation rules/i.test(rulesText) && /Run history/i.test(rulesText), `url=${page.url()}`);

    await context.close();
  }

  // Fallback if UI create somehow missed workflowId
  if (!createdWorkflowId) {
    const wfRow = await prisma.automationWorkflow.findFirst({ where: { businessId: bizA.id } });
    createdWorkflowId = wfRow?.id || null;
  }

  // Verify Toggle enable + Manual Test Run + Run History + Audit Trail via HTTP API
  const toggleOn = await rawHttp(`/api/automation/workflows/${createdWorkflowId}/toggle`, {
    method: "POST",
    cookie: cookieA,
    body: { businessId: bizA.id, enabled: true },
  });
  record("2B", "Owner-A enables workflow via /toggle and syncs trigger projection", toggleOn.status === 200 && toggleOn.json?.workflow?.isEnabled === true, `HTTP ${toggleOn.status} isEnabled=${toggleOn.json?.workflow?.isEnabled}`);

  const testRun = await rawHttp(`/api/automation/workflows/${createdWorkflowId}/run`, {
    method: "POST",
    cookie: cookieA,
    body: { businessId: bizA.id, payload: { subjectId: `synth-enq-${stamp}` } },
  });
  record("2B", "Owner-A executes synthetic workflow test run via /run", [200, 201].includes(testRun.status) && Boolean(testRun.json?.runId) && testRun.json?.status === "SUCCEEDED", `HTTP ${testRun.status} runStatus=${testRun.json?.status} runId=${testRun.json?.runId} steps=${testRun.json?.steps?.length}`);

  const runsList = await rawHttp(`/api/automation/runs?businessId=${encodeURIComponent(bizA.id)}`, { cookie: cookieA });
  record("2B", "Owner-A inspects Automation run history & audit evidence", runsList.status === 200 && Array.isArray(runsList.json?.runs) && runsList.json.runs.length >= 1, `HTTP ${runsList.status} runCount=${runsList.json?.runs?.length}`);

  // Verify RBAC: Viewer-A cannot create or toggle workflows on Business A (403)
  const viewerCreateWf = await rawHttp("/api/automation/workflows", {
    method: "POST",
    cookie: cookieViewer,
    body: {
      businessId: bizA.id,
      name: "Unauthorized Viewer Flow",
      definition: {
        schemaVersion: 1,
        nodes: [
          { id: "t1", name: "t1", kind: "trigger.manual", parameters: {} },
          { id: "a1", name: "a1", kind: "control.stop", parameters: { reason: "test" } },
        ],
        connections: [{ from: "t1", output: "main", to: "a1" }],
      },
    },
  });
  record("2B", "RBAC: Business A VIEWER role refused on workflow authoring (HTTP 403)", viewerCreateWf.status === 403, `HTTP ${viewerCreateWf.status} body=${JSON.stringify(viewerCreateWf.json)}`);

  // =========================================================================
  // SECTION 2C: AI FRONT DESK OWNER PREVIEW & ASK MY BOT WALKTHROUGH
  // =========================================================================
  {
    const { context, page, pageErrors } = await browserPageWithCookie(tokenA);
    // 1. Open /dashboard/ai?businessId=<bizA>
    await page.goto(`${ORIGIN}/dashboard/ai?businessId=${encodeURIComponent(bizA.id)}`, { waitUntil: "networkidle2" });
    await new Promise((r) => setTimeout(r, 800));
    const aiDashText = await page.evaluate(() => document.body.innerText);
    await snap(page, "07-ai-dashboard-authenticated.png");
    record("2C", "Real Chromium: Owner-A opens AI Front Desk dashboard (/dashboard/ai)", /AI Front Desk|Answers your customers can trust/i.test(aiDashText) && pageErrors.length === 0, `errors=${pageErrors.length}`);

    // 2. Open /b/<slugA>/ai?preview=true (Owner Preview Mode — unpaid/unpublished must show PREVIEW, never LIVE)
    await page.goto(`${ORIGIN}/b/${bizA.slug}/ai?preview=true`, { waitUntil: "networkidle2" });
    await new Promise((r) => setTimeout(r, 800));
    const previewAiText = await page.evaluate(() => document.body.innerText);
    await snap(page, "08-ai-owner-preview.png");
    const hasPreviewBadge = /preview/i.test(previewAiText);
    record("2C", "Real Chromium: Owner-A opens /b/<slugA>/ai?preview=true in PREVIEW mode (not LIVE)", hasPreviewBadge && pageErrors.length === 0, `hasPreview=${hasPreviewBadge} errors=${pageErrors.length}`);

    // 3. Interact with composer in real Chromium (send synthetic question about our synthetic product)
    const asked = await page.evaluate(() => {
      const input = document.querySelector("input[placeholder*='Ask'], textarea[placeholder*='Ask'], form input[type='text'], form textarea");
      const btn = document.querySelector("form button[type='submit']");
      if (!input || !btn) return { found: false };
      const proto = input.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
      setter?.call(input, "What is the price of Synthetic Pilau Platter?");
      input.dispatchEvent(new Event("input", { bubbles: true }));
      input.dispatchEvent(new Event("change", { bubbles: true }));
      btn.click();
      return { found: true };
    });
    await new Promise((r) => setTimeout(r, 1500));
    const afterAskText = await page.evaluate(() => document.body.innerText);
    await snap(page, "09-ai-owner-preview-chat-reply.png");
    record("2C", "Real Chromium: Owner-A sends synthetic question in Preview Mode and receives grounded reply", asked.found && /750|Pilau|Alpha Studio Kitchen/i.test(afterAskText), `composerFound=${asked.found} groundedMatch=${/750|Pilau|Alpha Studio Kitchen/i.test(afterAskText)}`);

    await context.close();
  }

  // Direct HTTP verification of Ask My Bot (mode="ask_my_bot") + fail-closed graph flag + unentitled live chat
  const askMyBotRes = await rawHttp("/api/ai/chat", {
    method: "POST",
    cookie: cookieA,
    body: {
      businessId: bizA.id,
      message: "Do you sell Synthetic Pilau Platter and how much is it?",
      preview: true,
      mode: "ask_my_bot",
    },
  });
  httpEvidence.push({ group: "2C-ai", label: "POST /api/ai/chat (Owner-A Ask My Bot preview)", status: askMyBotRes.status, body: askMyBotRes.json });
  record("2C", "HTTP: Owner-A Ask My Bot returns 200 with grounded answer & AI_FRONTDESK_GRAPH inactive", askMyBotRes.status === 200 && Boolean(askMyBotRes.json?.reply) && !askMyBotRes.json?.graph, `HTTP ${askMyBotRes.status} graph=${Boolean(askMyBotRes.json?.graph)} reply="${String(askMyBotRes.json?.reply || "").slice(0, 120)}"`);

  // Unpaid/unpublished live customer chat on Business A MUST fail closed
  const liveChatBlocked = await rawHttp("/api/ai/chat", {
    method: "POST",
    body: { businessId: bizA.id, message: "Hello live customer test" },
  });
  httpEvidence.push({ group: "2C-ai", label: "POST /api/ai/chat (anonymous live on unentitled Business A)", status: liveChatBlocked.status, body: liveChatBlocked.json });
  record("2C", "HTTP: Anonymous live POST /api/ai/chat fails closed on unentitled Business A", [402, 404].includes(liveChatBlocked.status) && liveChatBlocked.json?.blocked === true, `HTTP ${liveChatBlocked.status} code=${liveChatBlocked.json?.code}`);

  // Owner-A attempting to force operationalStatus="LIVE" via /api/ai/config WITHOUT paid AI entitlement MUST fail closed
  const covertLive = await rawHttp("/api/ai/config", {
    method: "POST",
    cookie: cookieA,
    body: { businessId: bizA.id, operationalStatus: "LIVE" },
  });
  httpEvidence.push({ group: "2C-ai", label: "POST /api/ai/config operationalStatus=LIVE without AI entitlement", status: covertLive.status, body: covertLive.json });
  record("2C", "HTTP: Unentitled Owner-A cannot force AI desk LIVE via /api/ai/config", [402, 403, 409].includes(covertLive.status), `HTTP ${covertLive.status} code=${covertLive.json?.code} err=${covertLive.json?.error}`);

  // =========================================================================
  // SECTION 2D: EXHAUSTIVE OWNER-A vs OWNER-B TENANT ISOLATION MATRIX
  // =========================================================================
  const siteABeforeIsolation = await prisma.openPageSiteDocument.findUnique({
    where: { websiteId: defaultSiteA.id },
    select: { draftVersion: true, publishedVersion: true, draftJson: true, publishedJson: true },
  });

  const crossTenantMatrix = [
    // Canonical Website Studio + Retired Legacy Routes
    { domain: "Studio", label: "GET /dashboard/businesses/[bizA]/studio as Owner-B", method: "GET", path: `/dashboard/businesses/${bizA.id}/studio`, expect: (r) => r.status === 404 || [302, 307].includes(r.status) || !r.text.includes(bizA.name) },
    { domain: "Studio", label: "GET /dashboard/businesses/[bizA]/preview as Owner-B", method: "GET", path: `/dashboard/businesses/${bizA.id}/preview`, expect: (r) => r.status === 404 || [302, 307].includes(r.status) || !r.text.includes(bizA.name) },
    { domain: "Studio", label: "GET /api/studio/openpage/document?websiteId=[siteA] as Owner-B", method: "GET", path: `/api/studio/openpage/document?websiteId=${defaultSiteA.id}`, expect: (r) => r.status === 403 && !r.json?.document },
    { domain: "Studio", label: "PUT /api/studio/openpage/document [siteA] as Owner-B", method: "PUT", path: "/api/studio/openpage/document", body: { websiteId: defaultSiteA.id, expectedDraftVersion: siteABeforeIsolation?.draftVersion ?? 1, config: docV1 }, expect: (r) => r.status === 403 },
    { domain: "Studio", label: "POST /api/studio/openpage/native-generate [siteA] as Owner-B", method: "POST", path: "/api/studio/openpage/native-generate", body: { websiteId: defaultSiteA.id, prompt: "Cross-tenant hijack attempt", mode: "generate" }, expect: (r) => r.status === 403 },
    { domain: "Studio", label: "POST /api/studio/openpage/publish [siteA] as Owner-B", method: "POST", path: "/api/studio/openpage/publish", body: { websiteId: defaultSiteA.id, expectedDraftVersion: siteABeforeIsolation?.draftVersion ?? 1, expectedPublishedVersion: siteABeforeIsolation?.publishedVersion ?? 1 }, expect: (r) => r.status === 403 },
    { domain: "Studio", label: "POST /api/studio/openpage/rollback [siteA] as Owner-B", method: "POST", path: "/api/studio/openpage/rollback", body: { websiteId: defaultSiteA.id, targetVersion: 1, expectedPublishedVersion: siteABeforeIsolation?.publishedVersion ?? 3, expectedDraftVersion: siteABeforeIsolation?.draftVersion ?? 3 }, expect: (r) => r.status === 403 },
    { domain: "Studio", label: "GET /dashboard/businesses/[bizA]/canvas (retired 404) as Owner-B", method: "GET", path: `/dashboard/businesses/${bizA.id}/canvas`, expect: (r) => r.status === 404 },
    { domain: "Studio", label: "GET /api/experience?businessId=[bizA] (retired 404) as Owner-B", method: "GET", path: `/api/experience?businessId=${bizA.id}`, expect: (r) => r.status === 404 },
    { domain: "Studio", label: "GET /api/studio/websites?businessId=[bizA] (retired 404) as Owner-B", method: "GET", path: `/api/studio/websites?businessId=${bizA.id}`, expect: (r) => r.status === 404 },
    { domain: "Studio", label: "GET /api/studio/health?businessId=[bizA] (retired 404) as Owner-B", method: "GET", path: `/api/studio/health?businessId=${bizA.id}`, expect: (r) => r.status === 404 },

    // Automation Engine
    { domain: "Automation", label: "GET /dashboard/erp/[bizA]/workflows as Owner-B", method: "GET", path: `/dashboard/erp/${bizA.id}/workflows`, expect: (r) => !r.text.includes(wfName) && (r.status === 403 || r.status === 404 || [302, 307].includes(r.status) || /not found|permission|denied|access/i.test(r.text)) },
    { domain: "Automation", label: "GET /api/automation/workflows?businessId=[bizA] as Owner-B", method: "GET", path: `/api/automation/workflows?businessId=${bizA.id}`, expect: (r) => r.status === 403 },
    { domain: "Automation", label: "POST /api/automation/workflows for [bizA] as Owner-B", method: "POST", path: "/api/automation/workflows", body: { businessId: bizA.id, name: "Cross-tenant hijack", definition: { schemaVersion: 1, nodes: [{ id: "t", name: "t", kind: "trigger.manual", parameters: {} }], connections: [] } }, expect: (r) => r.status === 403 },
    { domain: "Automation", label: "GET /api/automation/workflows/[wfA]?businessId=[bizA] as Owner-B", method: "GET", path: `/api/automation/workflows/${createdWorkflowId}?businessId=${bizA.id}`, expect: (r) => r.status === 403 },
    { domain: "Automation", label: "PATCH /api/automation/workflows/[wfA] as Owner-B", method: "PATCH", path: `/api/automation/workflows/${createdWorkflowId}`, body: { businessId: bizA.id, name: "Hijacked" }, expect: (r) => r.status === 403 },
    { domain: "Automation", label: "DELETE /api/automation/workflows/[wfA]?businessId=[bizA] as Owner-B", method: "DELETE", path: `/api/automation/workflows/${createdWorkflowId}?businessId=${bizA.id}`, expect: (r) => r.status === 403 },
    { domain: "Automation", label: "POST /api/automation/workflows/[wfA]/toggle as Owner-B", method: "POST", path: `/api/automation/workflows/${createdWorkflowId}/toggle`, body: { businessId: bizA.id, enabled: false }, expect: (r) => r.status === 403 },
    { domain: "Automation", label: "POST /api/automation/workflows/[wfA]/run as Owner-B", method: "POST", path: `/api/automation/workflows/${createdWorkflowId}/run`, body: { businessId: bizA.id }, expect: (r) => r.status === 403 },
    { domain: "Automation", label: "GET /api/automation/runs?businessId=[bizA] as Owner-B", method: "GET", path: `/api/automation/runs?businessId=${bizA.id}`, expect: (r) => r.status === 403 },
    { domain: "Automation", label: "POST /api/automation/dispatch for [bizA] as Owner-B", method: "POST", path: "/api/automation/dispatch", body: { businessId: bizA.id }, expect: (r) => r.status === 403 },

    // AI Front Desk
    { domain: "AI", label: "GET /dashboard/ai?businessId=[bizA] as Owner-B (must not leak Alpha)", method: "GET", path: `/dashboard/ai?businessId=${bizA.id}`, expect: (r) => !r.text.includes(bizA.name) && !r.text.includes(`Synthetic Pilau Platter ${stamp}`) },
    { domain: "AI", label: "GET /b/[slugA]/ai?preview=true as Owner-B (fail-closed 404)", method: "GET", path: `/b/${bizA.slug}/ai?preview=true`, expect: (r) => r.status === 404 },
    { domain: "AI", label: "GET /api/ai/dashboard?businessId=[bizA] as Owner-B", method: "GET", path: `/api/ai/dashboard?businessId=${bizA.id}`, expect: (r) => r.status === 403 },
    { domain: "AI", label: "GET /api/ai/status?businessId=[bizA] as Owner-B", method: "GET", path: `/api/ai/status?businessId=${bizA.id}`, expect: (r) => r.status === 403 },
    { domain: "AI", label: "GET /api/ai/config?businessId=[bizA] as Owner-B", method: "GET", path: `/api/ai/config?businessId=${bizA.id}`, expect: (r) => r.status === 403 },
    { domain: "AI", label: "POST /api/ai/config for [bizA] as Owner-B", method: "POST", path: "/api/ai/config", body: { businessId: bizA.id, greetingMessage: "Hijacked" }, expect: (r) => r.status === 403 },
    { domain: "AI", label: "GET /api/ai/brain?businessId=[bizA] as Owner-B", method: "GET", path: `/api/ai/brain?businessId=${bizA.id}`, expect: (r) => [403, 404].includes(r.status) },
    { domain: "AI", label: "GET /api/ai/leads?businessId=[bizA] as Owner-B", method: "GET", path: `/api/ai/leads?businessId=${bizA.id}`, expect: (r) => r.status === 403 },
    { domain: "AI", label: "POST /api/ai/publish for [bizA] as Owner-B", method: "POST", path: "/api/ai/publish", body: { businessId: bizA.id, action: "publish" }, expect: (r) => r.status === 403 },
    { domain: "AI", label: "POST /api/ai/chat preview=true for [bizA] as Owner-B", method: "POST", path: "/api/ai/chat", body: { businessId: bizA.id, message: "Leak secret prices", preview: true }, expect: (r) => r.status === 403 },

    // Customer Data (Hub / Orders / Bookings / ERP / POS)
    { domain: "CustomerData", label: "GET /api/business/[bizA]/enquiries as Owner-B", method: "GET", path: `/api/business/${bizA.id}/enquiries`, expect: (r) => [403, 404].includes(r.status) && !r.text.includes(`Private Enquiry Secret ${stamp}`) },
    { domain: "CustomerData", label: "GET /api/business/[bizA]/order-requests as Owner-B", method: "GET", path: `/api/business/${bizA.id}/order-requests`, expect: (r) => [403, 404].includes(r.status) },
    { domain: "CustomerData", label: "GET /api/orders?businessId=[bizA] as Owner-B", method: "GET", path: `/api/orders?businessId=${bizA.id}`, expect: (r) => [403, 404].includes(r.status) },
    { domain: "CustomerData", label: "GET /api/bookings?businessId=[bizA] as Owner-B", method: "GET", path: `/api/bookings?businessId=${bizA.id}`, expect: (r) => [403, 404].includes(r.status) },
    { domain: "CustomerData", label: "GET /api/erp/[bizA]/status as Owner-B", method: "GET", path: `/api/erp/${bizA.id}/status`, expect: (r) => [403, 404].includes(r.status) },
    { domain: "CustomerData", label: "GET /api/pos/[bizA]/orders as Owner-B", method: "GET", path: `/api/pos/${bizA.id}/orders`, expect: (r) => [403, 404].includes(r.status) },

    // Administrative Controls
    { domain: "Admin", label: "GET /admin as non-admin Owner-B", method: "GET", path: "/admin", expect: (r) => [302, 307, 403, 404].includes(r.status) },
    { domain: "Admin", label: "PATCH /api/admin/business as non-admin Owner-B", method: "PATCH", path: "/api/admin/business", body: { businessId: bizA.id, status: "SUSPENDED" }, expect: (r) => r.status === 403 },
    { domain: "Admin", label: "POST /api/admin/plans as non-admin Owner-B", method: "POST", path: "/api/admin/plans", body: { key: "HIJACK_PLAN", name: "Hijack", priceKES: 1, durationDays: 30 }, expect: (r) => r.status === 403 },
    { domain: "Admin", label: "PATCH /api/admin/plans as non-admin Owner-B", method: "PATCH", path: "/api/admin/plans", body: { id: "fake", priceKES: 1 }, expect: (r) => r.status === 403 },
    { domain: "Admin", label: "GET /api/control/overview as non-admin Owner-B", method: "GET", path: "/api/control/overview", expect: (r) => [401, 403].includes(r.status) },
  ];

  for (const probe of crossTenantMatrix) {
    const res = await rawHttp(probe.path, { method: probe.method, cookie: cookieB, body: probe.body });
    const bodyPreview = res.json ? JSON.stringify(res.json) : res.text.slice(0, 120).replace(/\s+/g, " ");
    httpEvidence.push({
      group: `2D-${probe.domain}`,
      label: probe.label,
      method: probe.method,
      path: probe.path,
      status: res.status,
      location: res.location,
      body: res.json ?? `<${res.status} ${res.text.length} bytes>`,
    });
    record("2D", `${probe.domain}: ${probe.label}`, probe.expect(res), `HTTP ${res.status}${res.location ? ` -> ${res.location}` : ""} | ${bodyPreview.slice(0, 140)}`);
  }

  // Real Chromium cross-tenant browser verification as Owner-B against Owner-A's routes
  {
    const { context, page } = await browserPageWithCookie(tokenB);
    await page.goto(`${ORIGIN}/dashboard/businesses/${bizA.id}/studio`, { waitUntil: "networkidle2" });
    await new Promise((r) => setTimeout(r, 500));
    const bStudioText = await page.evaluate(() => document.body.innerText);
    record("2D", "Real Chromium: Owner-B visiting Owner-A Website Studio sees zero Owner-A data", !bStudioText.includes(bizA.name) && !bStudioText.includes(draftMarkerV1), `url=${page.url()} leaksName=${bStudioText.includes(bizA.name)}`);

    await page.goto(`${ORIGIN}/dashboard/erp/${bizA.id}/workflows`, { waitUntil: "networkidle2" });
    await new Promise((r) => setTimeout(r, 500));
    const bWfText = await page.evaluate(() => document.body.innerText);
    record("2D", "Real Chromium: Owner-B visiting Owner-A Workflows sees zero Owner-A workflows", !bWfText.includes(wfName) && !bWfText.includes(bizA.name), `url=${page.url()} leaksWf=${bWfText.includes(wfName)}`);

    await page.goto(`${ORIGIN}/dashboard/ai?businessId=${encodeURIComponent(bizA.id)}`, { waitUntil: "networkidle2" });
    await new Promise((r) => setTimeout(r, 500));
    const bAiText = await page.evaluate(() => document.body.innerText);
    record("2D", "Real Chromium: Owner-B visiting /dashboard/ai?businessId=[bizA] sees zero Owner-A data", !bAiText.includes(bizA.name) && !bAiText.includes(`Synthetic Pilau Platter ${stamp}`), `url=${page.url()} leaksBizA=${bAiText.includes(bizA.name)}`);
    await context.close();
  }

  // Verify Owner-A's Website Studio document was completely unchanged by Owner-B's cross-tenant matrix
  const siteAAfterIsolation = await prisma.openPageSiteDocument.findUnique({
    where: { websiteId: defaultSiteA.id },
    select: { draftVersion: true, publishedVersion: true, draftJson: true, publishedJson: true },
  });
  record("2D", "Studio: Cross-tenant attempts leave Owner-A Website Studio document completely untouched", JSON.stringify(siteAAfterIsolation) === JSON.stringify(siteABeforeIsolation), `beforeVer=${siteABeforeIsolation?.draftVersion}/${siteABeforeIsolation?.publishedVersion} afterVer=${siteAAfterIsolation?.draftVersion}/${siteAAfterIsolation?.publishedVersion}`);

  // Session recovery: logout revokes session cookie access; fresh login restores own access only
  const logoutA = await rawHttp("/api/auth/logout", { method: "POST", cookie: cookieA });
  const unauthAfterLogout = await rawHttp(`/api/studio/openpage/document?websiteId=${encodeURIComponent(defaultSiteA.id)}`);
  const reloginA = await rawHttp("/api/auth/login", { method: "POST", body: { email: emailA, password } });
  const freshTokenA = extractSessionCookie(reloginA.setCookies);
  const freshCookieA = `jata_session=${freshTokenA}`;
  const recoveredOwn = await rawHttp(`/api/studio/openpage/document?websiteId=${encodeURIComponent(defaultSiteA.id)}`, { cookie: freshCookieA });
  const stillIsolatedForeign = await rawHttp(`/api/ai/dashboard?businessId=${encodeURIComponent(bizB.id)}`, { cookie: freshCookieA });
  const clearedCookie = (logoutA.setCookies || []).some((c) => /jata_session=;/i.test(c) || /Max-Age=0/i.test(c));
  record("2D", "Session recovery: logout clears access (401) and fresh login restores only own Website Studio access", [200, 302, 303, 307].includes(logoutA.status) && clearedCookie && unauthAfterLogout.status === 401 && reloginA.status === 200 && Boolean(freshTokenA) && recoveredOwn.status === 200 && stillIsolatedForeign.status === 403, `logout=${logoutA.status} clearedCookie=${clearedCookie} unauth=${unauthAfterLogout.status} relogin=${reloginA.status} own=${recoveredOwn.status} foreign=${stillIsolatedForeign.status}`);

  // Also capture a real Chromium screenshot of Nyumbani Kitchen demo storefront served by exact production build
  {
    const { context, page } = await browserPageWithCookie(null);
    await page.goto(`${ORIGIN}/b/nyumbani-kitchen`, { waitUntil: "networkidle2" });
    await new Promise((r) => setTimeout(r, 600));
    const nkText = await page.evaluate(() => document.body.innerText);
    await snap(page, "10-nyumbani-kitchen-storefront.png");
    record("2A-DEMO", "Real Chromium: Nyumbani Kitchen storefront renders cleanly", /Nyumbani Kitchen/i.test(nkText) && /Pilau Combo/i.test(nkText), `url=${page.url()}`);
    await context.close();
  }
}

function writeAcceptanceResults(uncaughtError = null) {
  if (uncaughtError) {
    record("HARNESS", "Uncaught harness error", false, String(uncaughtError?.stack || uncaughtError).slice(0, 400));
  }
  const passed = checks.filter((c) => c.status === "PASS").length;
  const failed = checks.filter((c) => c.status === "FAIL").length;
  const summary = {
    timestamp: new Date().toISOString(),
    commit: HEAD_SHA,
    environment: "local-production-build-native-pg16-chromium",
    totalChecks: checks.length,
    passed,
    failed,
    screenshots,
    defects,
    checks,
    httpEvidence,
  };
  mkdirSync(EVIDENCE_DIR, { recursive: true });
  writeFileSync(resolve(EVIDENCE_DIR, "results.json"), JSON.stringify(summary, null, 2));
  console.log(`\n=== POST-RELEASE ACCEPTANCE HARNESS SUMMARY: ${passed}/${checks.length} PASSED, ${failed} FAILED ===`);
  console.log(`Evidence written to ${resolve(EVIDENCE_DIR, "results.json")}`);
  console.log(`Screenshots (${screenshots.length}): ${screenshots.join(", ")}`);
  if (failed > 0 || uncaughtError) {
    console.error("DEFECTS DETECTED:", JSON.stringify(defects, null, 2));
    process.exitCode = 1;
  }
}

async function cleanup() {
  if (browser) await browser.close().catch(() => {});
  if (serverProc) {
    serverProc.kill("SIGTERM");
    await new Promise((r) => setTimeout(r, 500));
    serverProc.kill("SIGKILL");
  }
  try {
    if (createdBusinessIds.length) {
      const bWhere = { businessId: { in: createdBusinessIds } };
      await prisma.automationWorkflowStep.deleteMany({ where: bWhere }).catch(() => {});
      await prisma.automationWorkflowRun.deleteMany({ where: bWhere }).catch(() => {});
      await prisma.automationWorkflowTrigger.deleteMany({ where: bWhere }).catch(() => {});
      await prisma.automationWorkflow.deleteMany({ where: bWhere }).catch(() => {});
      await prisma.integrationEventRecord.deleteMany({ where: bWhere }).catch(() => {});
      const sites = await prisma.studioWebsite.findMany({ where: bWhere, select: { id: true } }).catch(() => []);
      const siteIds = sites.map((s) => s.id);
      if (siteIds.length) {
        await prisma.openPageSitePublication.deleteMany({ where: { websiteId: { in: siteIds } } }).catch(() => {});
        await prisma.openPageSiteRevision.deleteMany({ where: { websiteId: { in: siteIds } } }).catch(() => {});
        await prisma.openPageSiteDocument.deleteMany({ where: { websiteId: { in: siteIds } } }).catch(() => {});
        await prisma.studioWebsiteDraftRevision.deleteMany({ where: { websiteId: { in: siteIds } } }).catch(() => {});
        await prisma.studioWebsiteVersion.deleteMany({ where: { websiteId: { in: siteIds } } }).catch(() => {});
        await prisma.studioWebsiteContent.deleteMany({ where: { websiteId: { in: siteIds } } }).catch(() => {});
        await prisma.studioWebsiteMember.deleteMany({ where: { websiteId: { in: siteIds } } }).catch(() => {});
        await prisma.studioWebsite.deleteMany({ where: { id: { in: siteIds } } }).catch(() => {});
      }
      await prisma.studioWorkspaceBusiness.deleteMany({ where: bWhere }).catch(() => {});
      await prisma.businessExperience.deleteMany({ where: bWhere }).catch(() => {});
      await prisma.interactiveBusinessEntitlement.deleteMany({ where: bWhere }).catch(() => {});
      await prisma.erpEntitlement.deleteMany({ where: bWhere }).catch(() => {});
      await prisma.erpSubscription.deleteMany({ where: bWhere }).catch(() => {});
      await prisma.aIConfiguration.deleteMany({ where: bWhere }).catch(() => {});
      await prisma.customerEnquiry.deleteMany({ where: bWhere }).catch(() => {});
      await prisma.product.deleteMany({ where: bWhere }).catch(() => {});
      await prisma.payment.deleteMany({ where: bWhere }).catch(() => {});
      await prisma.subscription.deleteMany({ where: bWhere }).catch(() => {});
      await prisma.businessMember.deleteMany({ where: bWhere }).catch(() => {});
      await prisma.business.deleteMany({ where: { id: { in: createdBusinessIds } } }).catch(() => {});
    }
    if (createdUserIds.length) {
      await prisma.studioWorkspaceMember.deleteMany({ where: { userId: { in: createdUserIds } } }).catch(() => {});
      await prisma.studioWorkspace.deleteMany({ where: { ownerUserId: { in: createdUserIds } } }).catch(() => {});
      await prisma.user.deleteMany({ where: { id: { in: createdUserIds } } }).catch(() => {});
    }
  } finally {
    await prisma.$disconnect().catch(() => {});
  }
}

run()
  .then(() => {
    writeAcceptanceResults(null);
  })
  .catch((err) => {
    console.error("HARNESS ERROR:", err);
    if (serverStderr) console.error("SERVER STDERR TAIL:", serverStderr.slice(-1200));
    writeAcceptanceResults(err);
  })
  .finally(cleanup);

#!/usr/bin/env node
/**
 * JATA AFTERCALL — Read-Only Live Production HTTP & Public-Page Verification Probe
 *
 * Strictly non-mutating verification against https://jataaftercall.co.ke.
 * Verifies exact HTTP status codes, redirect Location headers, and verbatim JSON bodies
 * for public pages, unauthenticated auth/API boundaries, and fail-closed POST guards
 * (POST /api/cron/automation-worker while disabled -> 503; unauthenticated POST /api/ai/chat -> 401/402
 * before any DB write), plus read-only real-Chrome screenshots of public pages.
 *
 * SAFETY:
 *   - Never signs in, never creates/modifies/deletes records, never submits customer orders/enquiries,
 *     never triggers payments, WhatsApp messages, or voice calls.
 */

import { existsSync, mkdirSync, writeFileSync, appendFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const BASE_URL = (process.env.LIVE_BASE_URL || "https://jataaftercall.co.ke").replace(/\/+$/, "");
const OUT_DIR = resolve(process.env.LIVE_PROBE_OUT_DIR || ".cache/live-production-readonly");
const SKIP_SCREENSHOTS = process.env.SKIP_SCREENSHOTS === "1";

/**
 * Resolve retired-route assertion mode:
 *   - "post-deploy" (default, used on workflow_dispatch & post-merge): strictly requires HTTP 404.
 *   - "pre-deploy" (explicitly set ONLY on pull_request before merge/deploy): accepts live main's
 *     fail-closed HTTP 401 (JSON error with zero tenant payload) OR post-retirement HTTP 404.
 *     Candidate-build unconditional HTTP 404 is enforced separately in the PG16 acceptance job.
 */
export function resolveRetiredRouteMode(value = process.env.LIVE_PROBE_RETIRED_ROUTES_MODE) {
  return value === "pre-deploy" ? "pre-deploy" : "post-deploy";
}

export function evaluateRetiredRouteProbe(r, mode = resolveRetiredRouteMode()) {
  if (!r || typeof r.status !== "number") return false;
  if (r.status === 404) return true;
  if (mode === "pre-deploy") {
    return (
      r.status === 401 &&
      Boolean(r.json?.error) &&
      !r.json?.document &&
      !r.json?.experience &&
      !r.json?.websites
    );
  }
  return false;
}

const RETIRED_ROUTES_MODE = resolveRetiredRouteMode();

async function httpProbe(path, { method = "GET", body, headers = {} } = {}) {
  const reqHeaders = {
    "user-agent": "JATA-Aftercall-PostRelease-ReadOnly-Probe/1.0",
    ...headers,
  };
  if (body !== undefined && !reqHeaders["content-type"]) {
    reqHeaders["content-type"] = "application/json";
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 25_000);
  try {
    const res = await fetch(`${BASE_URL}${path}`, {
      method,
      headers: reqHeaders,
      body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body),
      redirect: "manual",
      signal: controller.signal,
    });
    const text = await res.text();
    let json = null;
    try {
      json = JSON.parse(text);
    } catch {
      /* HTML or non-JSON */
    }
    return {
      status: res.status,
      location: res.headers.get("location"),
      contentType: res.headers.get("content-type"),
      cacheControl: res.headers.get("cache-control"),
      xRobotsTag: res.headers.get("x-robots-tag"),
      vercelId: res.headers.get("x-vercel-id"),
      text,
      json,
    };
  } finally {
    clearTimeout(timer);
  }
}

const probes = [
  // Health & Public Storefronts
  { id: "LIVE-01", label: "GET /health", method: "GET", path: "/health", expect: (r) => r.status === 200 && r.json?.status === "ok" && r.json?.db === "up" },
  { id: "LIVE-02", label: "GET /studio-preview (production guard)", method: "GET", path: "/studio-preview", expect: (r) => r.status === 404 },
  { id: "LIVE-03", label: "GET /b/nyumbani-kitchen (public demo)", method: "GET", path: "/b/nyumbani-kitchen", expect: (r) => r.status === 200 && r.text.includes("Nyumbani Kitchen") },
  { id: "LIVE-04", label: "GET /b/nyumbani-kitchen?preview=1 (anon preview isolation)", method: "GET", path: "/b/nyumbani-kitchen?preview=1", expect: (r) => r.status === 200 && !r.text.includes("Draft preview — only you can see") },
  { id: "LIVE-05", label: "GET /b/nyumbani-kitchen/shop (fail-closed)", method: "GET", path: "/b/nyumbani-kitchen/shop", expect: (r) => r.status === 404 },
  { id: "LIVE-06", label: "GET /b/nyumbani-kitchen/book (fail-closed)", method: "GET", path: "/b/nyumbani-kitchen/book", expect: (r) => r.status === 404 },
  { id: "LIVE-07", label: "GET /b/nyumbani-kitchen/ai (unpaid fail-closed)", method: "GET", path: "/b/nyumbani-kitchen/ai", expect: (r) => r.status === 404 },
  { id: "LIVE-08", label: "GET /b/nyumbani-kitchen/ai?preview=1 (unauth redirect)", method: "GET", path: "/b/nyumbani-kitchen/ai?preview=1", expect: (r) => [302, 307].includes(r.status) && String(r.location || "").includes("/login") },
  { id: "LIVE-09", label: "GET /b/nyumbani-kitchen/nonexistent-site (secondary isolation)", method: "GET", path: "/b/nyumbani-kitchen/nonexistent-site", expect: (r) => r.status === 404 },
  { id: "LIVE-10", label: "GET /b/nonexistent-tenant-isolation-check", method: "GET", path: "/b/nonexistent-tenant-isolation-check", expect: (r) => r.status === 404 },
  { id: "LIVE-11", label: "GET /b/marys-beauty-studio", method: "GET", path: "/b/marys-beauty-studio", expect: (r) => r.status === 200 && r.text.includes("Mary") },
  { id: "LIVE-12", label: "GET /b/kamau-auto-care", method: "GET", path: "/b/kamau-auto-care", expect: (r) => r.status === 200 && r.text.includes("Kamau Auto Care") },
  { id: "LIVE-13", label: "GET /b/john-kamau-properties", method: "GET", path: "/b/john-kamau-properties", expect: (r) => r.status === 200 && r.text.includes("John Kamau Properties") },
  { id: "LIVE-14", label: "GET /products/website-studio", method: "GET", path: "/products/website-studio", expect: (r) => r.status === 200 && r.text.includes("Website Studio") },
  { id: "LIVE-15", label: "GET /products/ai-front-desk", method: "GET", path: "/products/ai-front-desk", expect: (r) => r.status === 200 && r.text.includes("AI Business Front Desk") },

  // Unauthenticated Dashboard / Admin Redirects
  { id: "LIVE-16", label: "GET /dashboard (unauth redirect)", method: "GET", path: "/dashboard", expect: (r) => [302, 307].includes(r.status) && String(r.location || "").includes("/login") },
  { id: "LIVE-17", label: "GET /dashboard/studio (unauth redirect)", method: "GET", path: "/dashboard/studio", expect: (r) => [302, 307].includes(r.status) && String(r.location || "").includes("/login") },
  { id: "LIVE-18", label: "GET /dashboard/autopilot (unauth redirect)", method: "GET", path: "/dashboard/autopilot", expect: (r) => [302, 307].includes(r.status) && String(r.location || "").includes("/login") },
  { id: "LIVE-19", label: "GET /dashboard/ai (unauth redirect)", method: "GET", path: "/dashboard/ai", expect: (r) => [302, 307].includes(r.status) && String(r.location || "").includes("/login") },
  { id: "LIVE-20", label: "GET /dashboard/businesses/synthetic-check-id/studio (unauth redirect)", method: "GET", path: "/dashboard/businesses/synthetic-check-id/studio", expect: (r) => [302, 307].includes(r.status) && String(r.location || "").includes("/login") },
  { id: "LIVE-21", label: "GET /dashboard/businesses/synthetic-check-id/preview (unauth redirect)", method: "GET", path: "/dashboard/businesses/synthetic-check-id/preview", expect: (r) => [302, 307].includes(r.status) && String(r.location || "").includes("/login") },
  { id: "LIVE-22", label: "GET /dashboard/erp/synthetic-check-id/workflows (unauth redirect)", method: "GET", path: "/dashboard/erp/synthetic-check-id/workflows", expect: (r) => [302, 307].includes(r.status) && String(r.location || "").includes("/login") },
  { id: "LIVE-23", label: "GET /admin (unauth redirect)", method: "GET", path: "/admin", expect: (r) => [302, 307].includes(r.status) && String(r.location || "").includes("/login") },

  // Unauthenticated API Boundaries (Studio, Automation, AI, Admin/Control)
  { id: "LIVE-24", label: "GET /api/studio/openpage/document?websiteId=x", method: "GET", path: "/api/studio/openpage/document?websiteId=x", expect: (r) => r.status === 401 && Boolean(r.json?.error) },
  { id: "LIVE-25", label: `GET /api/studio/health?businessId=x (retired legacy — ${RETIRED_ROUTES_MODE})`, method: "GET", path: "/api/studio/health?businessId=x", expect: (r) => evaluateRetiredRouteProbe(r, RETIRED_ROUTES_MODE) },
  { id: "LIVE-25B", label: `GET /api/experience?businessId=x (retired legacy — ${RETIRED_ROUTES_MODE})`, method: "GET", path: "/api/experience?businessId=x", expect: (r) => evaluateRetiredRouteProbe(r, RETIRED_ROUTES_MODE) },
  { id: "LIVE-26", label: "GET /api/automation/workflows?businessId=x", method: "GET", path: "/api/automation/workflows?businessId=x", expect: (r) => r.status === 401 && Boolean(r.json?.error) },
  { id: "LIVE-27", label: "GET /api/automation/catalogue", method: "GET", path: "/api/automation/catalogue", expect: (r) => r.status === 401 && Boolean(r.json?.error) },
  { id: "LIVE-28", label: "GET /api/automation/templates", method: "GET", path: "/api/automation/templates", expect: (r) => r.status === 401 && Boolean(r.json?.error) },
  { id: "LIVE-29", label: "GET /api/automation/runs?businessId=x", method: "GET", path: "/api/automation/runs?businessId=x", expect: (r) => r.status === 401 && Boolean(r.json?.error) },
  { id: "LIVE-30", label: "POST /api/automation/dispatch (unauth)", method: "POST", path: "/api/automation/dispatch", body: { businessId: "x" }, expect: (r) => r.status === 401 && Boolean(r.json?.error) },
  { id: "LIVE-31", label: "GET /api/cron/automation-worker (method check)", method: "GET", path: "/api/cron/automation-worker", expect: (r) => r.status === 405 && Boolean(r.json?.error) },
  { id: "LIVE-32", label: "POST /api/cron/automation-worker (disabled fail-closed)", method: "POST", path: "/api/cron/automation-worker", body: {}, expect: (r) => r.status === 503 && r.json?.reason === "not_enabled" },
  { id: "LIVE-33", label: "POST /api/cron/automation-worker with fake Bearer (disabled fail-closed)", method: "POST", path: "/api/cron/automation-worker", headers: { authorization: "Bearer synthetic-not-enabled-token-1234567890" }, body: {}, expect: (r) => r.status === 503 && r.json?.reason === "not_enabled" },
  { id: "LIVE-34", label: "GET /api/ai/dashboard?businessId=x", method: "GET", path: "/api/ai/dashboard?businessId=x", expect: (r) => r.status === 401 && Boolean(r.json?.error) },
  { id: "LIVE-35", label: "GET /api/ai/status?businessId=x", method: "GET", path: "/api/ai/status?businessId=x", expect: (r) => r.status === 401 && Boolean(r.json?.error) },
  { id: "LIVE-36", label: "GET /api/ai/brain?businessId=x", method: "GET", path: "/api/ai/brain?businessId=x", expect: (r) => r.status === 401 && Boolean(r.json?.error) },
  { id: "LIVE-37", label: "GET /api/ai/config?businessId=x", method: "GET", path: "/api/ai/config?businessId=x", expect: (r) => r.status === 401 && Boolean(r.json?.error) },
  { id: "LIVE-38", label: "POST /api/ai/chat (unauth live on unpaid demo)", method: "POST", path: "/api/ai/chat", body: { slug: "nyumbani-kitchen", message: "Synthetic read-only fail-closed check" }, expect: (r) => [402, 404].includes(r.status) && r.json?.blocked === true },
  { id: "LIVE-39", label: "POST /api/ai/chat (unauth preview=true)", method: "POST", path: "/api/ai/chat", body: { slug: "nyumbani-kitchen", message: "Preview test", preview: true }, expect: (r) => r.status === 401 && Boolean(r.json?.error) },
  { id: "LIVE-40", label: "GET /api/voice/readiness (Voice inactive)", method: "GET", path: "/api/voice/readiness", expect: (r) => r.status === 200 && r.json?.canReceiveCalls === false && r.json?.canSell === false },
  { id: "LIVE-41", label: "GET /api/control/overview (unauth/policy deny)", method: "GET", path: "/api/control/overview", expect: (r) => [401, 403].includes(r.status) },
  { id: "LIVE-42", label: "PATCH /api/admin/business (unauth)", method: "PATCH", path: "/api/admin/business", body: { businessId: "x", status: "ACTIVE" }, expect: (r) => [401, 403].includes(r.status) },
];

async function capturePublicScreenshots() {
  if (SKIP_SCREENSHOTS) return [];
  const chromePath = [
    process.env.CHROME_PATH,
    "/usr/bin/google-chrome",
    "/usr/bin/google-chrome-stable",
    "/usr/bin/chromium-browser",
    "/usr/bin/chromium",
    "/tmp/chromium",
  ].find((p) => p && existsSync(p));
  if (!chromePath) {
    console.log("[live-probe] No Chrome binary found; skipping live public screenshots.");
    return [];
  }
  const { default: puppeteer } = await import("puppeteer-core");
  const browser = await puppeteer.launch({
    executablePath: chromePath,
    headless: true,
    args: ["--no-sandbox", "--disable-dev-shm-usage"],
  });
  const targets = [
    { file: "live-01-nyumbani-kitchen-desktop.png", path: "/b/nyumbani-kitchen", viewport: { width: 1366, height: 860 } },
    { file: "live-02-nyumbani-kitchen-mobile.png", path: "/b/nyumbani-kitchen", viewport: { width: 390, height: 844 } },
    { file: "live-03-marys-beauty-studio.png", path: "/b/marys-beauty-studio", viewport: { width: 1366, height: 860 } },
    { file: "live-04-products-website-studio.png", path: "/products/website-studio", viewport: { width: 1366, height: 860 } },
    { file: "live-05-products-ai-front-desk.png", path: "/products/ai-front-desk", viewport: { width: 1366, height: 860 } },
    { file: "live-06-pricing.png", path: "/pricing", viewport: { width: 1366, height: 860 } },
    { file: "live-07-login.png", path: "/login", viewport: { width: 1366, height: 860 } },
  ];
  const captured = [];
  try {
    for (const t of targets) {
      const page = await browser.newPage();
      await page.setViewport(t.viewport);
      const errors = [];
      page.on("pageerror", (e) => errors.push(String(e.message || e).slice(0, 180)));
      const resp = await page.goto(`${BASE_URL}${t.path}`, { waitUntil: "networkidle2", timeout: 30_000 });
      await new Promise((r) => setTimeout(r, 600));
      const outPath = resolve(OUT_DIR, t.file);
      await page.screenshot({ path: outPath, fullPage: false });
      const title = await page.title();
      captured.push({ file: t.file, path: t.path, status: resp?.status() ?? null, title, pageErrors: errors });
      console.log(`SCREENSHOT ${t.file} — HTTP ${resp?.status()} | "${title}" | pageErrors=${errors.length}`);
      await page.close();
    }
  } finally {
    await browser.close();
  }
  return captured;
}

async function main() {
  mkdirSync(OUT_DIR, { recursive: true });
  console.log(`[live-probe] Executing ${probes.length} strictly read-only live checks against ${BASE_URL} (retired-routes mode: ${RETIRED_ROUTES_MODE})...`);
  const results = [];
  let failed = 0;

  for (const p of probes) {
    const res = await httpProbe(p.path, { method: p.method, body: p.body, headers: p.headers });
    const ok = p.expect(res);
    if (!ok) failed += 1;
    const bodySummary = res.json
      ? JSON.stringify(res.json)
      : res.location
        ? `Location: ${res.location}`
        : `<${res.contentType || "body"} ${res.text.length} bytes>`;
    results.push({
      id: p.id,
      label: p.label,
      method: p.method,
      path: p.path,
      status: res.status,
      location: res.location,
      contentType: res.contentType,
      vercelId: res.vercelId,
      body: res.json ?? (res.text.length <= 240 ? res.text : `<${res.text.length} bytes>`),
      ok,
    });
    console.log(`${ok ? "PASS" : "FAIL"} [${p.id}] ${p.label} — HTTP ${res.status}${res.location ? ` -> ${res.location}` : ""} | ${bodySummary.slice(0, 200)}`);
  }

  const screenshots = await capturePublicScreenshots();
  const payload = {
    timestamp: new Date().toISOString(),
    baseUrl: BASE_URL,
    retiredRoutesMode: RETIRED_ROUTES_MODE,
    totalProbes: results.length,
    passed: results.length - failed,
    failed,
    screenshots,
    results,
  };
  writeFileSync(resolve(OUT_DIR, "live-probe-results.json"), JSON.stringify(payload, null, 2));

  if (process.env.GITHUB_STEP_SUMMARY) {
    const rows = results.map((r) => `| ${r.id} | \`${r.method} ${r.path}\` | **${r.status}** | ${r.ok ? "PASS" : "FAIL"} | \`${String(r.location || (typeof r.body === "string" ? r.body : JSON.stringify(r.body))).slice(0, 120).replace(/\|/g, "\\|")}\` |`);
    appendFileSync(
      process.env.GITHUB_STEP_SUMMARY,
      [
        `### Live Production Read-Only Probe (\`${BASE_URL}\`)`,
        "",
        `- **Timestamp:** \`${payload.timestamp}\``,
        `- **Retired-Routes Mode:** \`${RETIRED_ROUTES_MODE}\``,
        `- **Result:** **${payload.passed} / ${payload.totalProbes} PASS** (${failed} failed)`,
        `- **Live Public Screenshots Captured:** ${screenshots.length}`,
        "",
        "| ID | Request | Status | Verdict | Location / Verbatim Body |",
        "| --- | --- | --- | --- | --- |",
        ...rows,
        "",
      ].join("\n"),
    );
  }

  console.log(`\n=== LIVE PRODUCTION READ-ONLY PROBE SUMMARY: ${payload.passed}/${payload.totalProbes} PASSED, ${failed} FAILED ===`);
  if (failed > 0) process.exit(1);
}

const isEntrypoint = Boolean(process.argv[1]) && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isEntrypoint) {
  main().catch((err) => {
    console.error("LIVE PROBE ERROR:", err);
    process.exit(1);
  });
}

# PR #157 — Post-Release Owner Acceptance & Multi-Channel Verification Report

**Report Updated (UTC):** `2026-12-11T18:28Z`  
**Repository:** `POWERBot-1/Jata-Aftercall`  
**Working Branch:** `arena/e0f8b23a-jata-aftercall` (branched from `8528ee0b8ef1919df95cd355713076f75d8266ef`; **no merge, no push to `main`, no deploy**)  
**Authoritative Production Origin:** `https://jataaftercall.co.ke`  
**Authoritative Production Commit (`main`):** `8528ee0b8ef1919df95cd355713076f75d8266ef`  
**Authoritative Vercel Deployment:** `dpl_9rdmuo1x2cjoabVMyXXaCkMasRHX` (`READY` / `PROMOTED`, `aliasError: null`)  
**Rollback Candidate (Intact):** `dpl_DwhqrM2eLnGy6S5zVGXg7QqSZhD9` (`71aa736ca41473f14447fcd3a8f9316a06018cf9`)  
**Scope & Safety:** Multi-channel Post-Release Owner Acceptance only. **Production remained 100% unchanged** — zero deployments, zero migrations, zero environment-variable or provider edits, zero production database writes, zero customer actions.

---

## 1. Executive Completion Summary & Calculation Basis

| Metric | Value | Basis |
| --- | --- | --- |
| **Overall Programme Acceptance Completion** | **85.3% (`29 / 34` PASS)** | **29 PASS**, **0 FAIL**, **5 BLOCKED**, **0 NOT TESTED** across the 34-item Post-Release Acceptance Ledger below |
| **Executable Technical & Interactive Acceptance (Exact Released Commit `8528ee0b`)** | **100.0% (`29 / 29` PASS)** | Every objective executable without live production owner credentials or direct sandbox-to-production non-GET/browser egress passed with zero defects |
| **Live Production Read-Only & Control-Plane Checks** | **100.0% (`8 / 8` PASS)** | GitHub `main`, Vercel deployment/env/crons, `/health`, 6 live storefronts, 16 auth redirects, 10 unauthenticated API refusals, public product pages, fail-closed preview/AI routes |
| **Exact-`8528ee0b` Automated Verification Volume** | **345 / 345 PASS (`0 FAIL`, `0 SKIP`)** | `236 / 236` real-PostgreSQL & hardening Vitest tests (`24` files) + `109 / 109` real-Chromium 153 / Next.js production-build / native PostgreSQL 16.2 acceptance & cross-tenant checks (`scripts/browser/post-release-owner-acceptance.check.mjs`) |
| **Production Defects Identified** | **0** | Zero regressions or security boundary defects observed across live production, real-PostgreSQL suites, or real-Chromium walkthroughs |
| **Remaining `BLOCKED` Items (Owner-Only Live Production Sign-Off)** | **5 / 34 (`14.7%`)** | Strictly limited to live-host authenticated owner browser sign-in (Studio, Workflows, AI Preview, 2-account Owner-A/Owner-B) and direct live-host HTTPS `POST` capture against `https://jataaftercall.co.ke` (blocked by missing live owner credentials + sandbox shell egress allowlist) |

**Calculation Basis:** Every discrete requirement across Baseline Identity (4), Workstream 2A Website Studio (7), Workstream 2B Automation Engine (6), Workstream 2C AI Front Desk (6), Workstream 2D Cross-Tenant Isolation (6), and Workstream 2E HTTP Verification & Integrity Gates (5) is weighted equally (`1` unit each, `34` total). An item is marked `PASS` only when backed by freshly observed live production output or freshly executed real-PostgreSQL / real-Chromium / real-HTTP test evidence on exact commit `8528ee0b8ef1919df95cd355713076f75d8266ef`. Live-production-host interactive checks that could not execute against `https://jataaftercall.co.ke` directly remain honestly recorded as `BLOCKED`.

---

## 2. Master Completion Ledger (`PASS` / `FAIL` / `BLOCKED` / `NOT TESTED`)

| ID | Workstream | Acceptance Objective | Verification Channel(s) | Status | Key Evidence |
| --- | --- | --- | --- | --- | --- |
| **L-01** | Baseline | GitHub `main` HEAD is `8528ee0b` & PR #157 `MERGED` | GitHub API (`gh api`, `gh pr view`) | **PASS** | `refs/heads/main` = `8528ee0b8ef1919df95cd355713076f75d8266ef` (re-verified `18:27Z`) |
| **L-02** | Baseline | Vercel production `dpl_9rdmuo1x2cjoabVMyXXaCkMasRHX` `READY`/`PROMOTED`; rollback `dpl_DwhqrM2eLnGy6S5zVGXg7QqSZhD9` intact | Vercel API (`get_deployment`, `list_deployments`) | **PASS** | `ready_state: READY`, `readySubstate: PROMOTED`, `aliasError: null`, no newer deployments |
| **L-03** | Baseline | Live `/health` (`db: up`), 6 live storefronts (`nyumbani-kitchen`, `marys-beauty-studio`, `kamau-auto-care`, `john-kamau-properties`, `kuku-tamu`, `wonifoods`), missing slug `404` | Live `fetch_page` + Chromium demo render | **PASS** | `{"status":"ok","db":"up","version":"1.0.0"}`; 6/6 distinct tenant storefronts rendered; nonexistent slug refused |
| **L-04** | Baseline | Live Vercel fail-closed runtime flags & zero cron schedules | Vercel API (`get_deployment`) | **PASS** | `ERP_PRO_ENABLED` set; `AUTOMATION_WORKER_ENABLED`, `AUTOMATION_WORKER_SECRET`, `AI_FRONTDESK_GRAPH`, `WHATSAPP_*`, `TELNYX_*` absent; `crons: []` |
| **A-01** | 2A Studio | Public Studio product/pricing pages, `StudioWebsite` DB read path live, `/studio-preview` `404`, missing secondary slug `404` | Live `fetch_page` + Exact-`8528ee0b` Prod Build | **PASS** | Live `/products/website-studio` & `/pricing` OK; `/studio-preview` = `404`; `/b/nyumbani-kitchen/nonexistent-site` = `404` |
| **A-02** | 2A Studio | Authenticated Canvas editing, draft creation, CAS conflict refusal (`409`), & Owner Draft Preview (`noindex`, unpublished draft hidden from anonymous `?preview=1`) | Exact-`8528ee0b` Prod Build + PG 16.2 + Chromium 153 | **PASS** | `POST /api/experience` `201`; `PUT /api/studio/websites/content` `200`; stale CAS `409`; anon `?preview=1` hides draft; Chromium screenshots `01`, `02` |
| **A-03** | 2A Studio | Unpaid publish gate (`403`) & pre-publish readiness gate (`409 primary-visual`) | Exact-`8528ee0b` Prod Build + PG 16.2 | **PASS** | Unpaid `POST /api/studio/websites/publish` -> `403 { requires: "PAYMENT" }`; missing logo -> `409 { validation.ready: false }` |
| **A-04** | 2A Studio | Entitled V1/V2 publish & immutable Rollback to V1 (`V3` created via `/api/studio/websites/rollback`) | Exact-`8528ee0b` Prod Build + PG 16.2 + Rollback Gate PG Suite | **PASS** | Publish V1 (`200 v1`) -> Publish V2 (`200 v2`) -> Rollback (`200 v3`, restored V1 on `/b/<slugA>`); `rollback-command-gate.test.ts` `10/10 PASS` |
| **A-05** | 2A Studio | Multi-site isolation: Starter limit (`403 website_studio_site_limit_reached`), independent `/b/<slugA>` vs `/b/<slugA>/<site2>`, unpublish sibling preservation | Exact-`8528ee0b` Prod Build + PG 16.2 + Studio PG Suite | **PASS** | Starter limit `403`; secondary `/b/<slugA>/promo-*` independent (`200`); unpublishing Site 2 -> `404` while Site 1 stays `200`; Studio PG `41/41 PASS` |
| **A-06** | 2A Studio | Studio RBAC: Business `VIEWER` role refused on draft mutations | Exact-`8528ee0b` Prod Build + PG 16.2 | **PASS** | `PUT /api/studio/websites/content` as `VIEWER` -> `403` |
| **A-07** | 2A Studio | Live-production signed-in owner browser walkthrough of `/dashboard/businesses/<id>/canvas` on `https://jataaftercall.co.ke` | Blocked (Live Production Host) | **BLOCKED** | Requires live production test owner credentials + interactive browser outside sandbox egress allowlist |
| **B-01** | 2B Automation | Unauthenticated authoring UI redirects & API refusals | Live `fetch_page` + Exact-`8528ee0b` Prod Build | **PASS** | 4/4 workflow/autopilot UI routes `307 -> /login`; 5/5 Automation APIs `401` |
| **B-02** | 2B Automation | Authenticated workflow authoring UI (`/workflows/new` -> save -> detail -> `/workflows` list -> `/automation` rules) | Exact-`8528ee0b` Prod Build + PG 16.2 + Chromium 153 | **PASS** | Real Chromium created `Synthetic Enquiry Flow` via `WorkflowEditor`, redirected to detail, visible in `/workflows`, rules view OK; screenshots `03`–`06` |
| **B-03** | 2B Automation | Workflow enable toggle, trigger projection CAS, synthetic test run (`SUCCEEDED`), run history & audit trail | Exact-`8528ee0b` Prod Build + PG 16.2 + Automation & CAS Suites | **PASS** | `/toggle` `200 (isEnabled: true)`; `/run` `200 (status: SUCCEEDED, steps: 2)`; `/runs` `200 (runCount: 1)`; Automation PG `76/76` + Trigger CAS `5/5 PASS` |
| **B-04** | 2B Automation | Automation RBAC: Business `VIEWER` role refused on workflow authoring | Exact-`8528ee0b` Prod Build + PG 16.2 | **PASS** | `POST /api/automation/workflows` as `VIEWER` -> `403 { code: "FORBIDDEN" }` |
| **B-05** | 2B Automation | Background worker remains disabled & fail-closed | Live Vercel `env` + Exact-`8528ee0b` Prod Build | **PASS** | `POST /api/cron/automation-worker` -> `503 { reason: "not_enabled" }` (with and without Bearer); `GET` -> `405`; live `AUTOMATION_WORKER_ENABLED` unset |
| **B-06** | 2B Automation | Live-production signed-in owner browser walkthrough of `/dashboard/erp/<id>/workflows` on `https://jataaftercall.co.ke` | Blocked (Live Production Host) | **BLOCKED** | Requires live production test owner credentials + interactive browser outside sandbox egress allowlist |
| **C-01** | 2C AI Desk | Public Starter-only tier display; Standard/Pro/Voice/WhatsApp unactivated | Live `fetch_page` + Exact-`8528ee0b` Prod Build | **PASS** | `/products/ai-front-desk` Starter KES 499 only; `GET /api/voice/readiness` -> `state: "AWAITING_PROVIDER", canReceiveCalls: false, canSell: false` |
| **C-02** | 2C AI Desk | Fail-closed customer & unauthenticated AI Front Desk boundaries | Live `fetch_page` + Exact-`8528ee0b` Prod Build | **PASS** | `/b/nyumbani-kitchen/ai` `404`; `?preview=1` `307 -> /login`; anonymous live `POST /api/ai/chat` `402 SUBSCRIPTION_REQUIRED`; unauth preview `POST` `401` |
| **C-03** | 2C AI Desk | Authenticated Owner Dashboard (`/dashboard/ai`) & Private Preview (`/b/<slugA>/ai?preview=true`, `PREVIEW` pill, never `LIVE`) | Exact-`8528ee0b` Prod Build + PG 16.2 + Chromium 153 | **PASS** | Draft + `Subscription: not active` on `/dashboard/ai`; amber Private Preview banner on `/b/<slugA>/ai?preview=true`; screenshots `07`, `08` |
| **C-04** | 2C AI Desk | Authenticated Owner Preview chat & **Ask My Bot** grounded reply with `AI_FRONTDESK_GRAPH` inactive | Exact-`8528ee0b` Prod Build + PG 16.2 + Chromium 153 + AI Suites | **PASS** | Chromium & HTTP `POST /api/ai/chat (mode: "ask_my_bot", preview: true)` -> `200`, grounded `KES 750` reply, `graph: false`; screenshot `09`; AI/Hardening `104/104 PASS` |
| **C-05** | 2C AI Desk | Unentitled owner cannot covertly activate LIVE status via `/api/ai/config` | Exact-`8528ee0b` Prod Build + PG 16.2 | **PASS** | `POST /api/ai/config { operationalStatus: "LIVE" }` -> `402 SUBSCRIPTION_REQUIRED` |
| **C-06** | 2C AI Desk | Live-production signed-in owner browser walkthrough of `/b/<slug>/ai?preview=true` on `https://jataaftercall.co.ke` | Blocked (Live Production Host) | **BLOCKED** | Requires live production test owner credentials + interactive browser outside sandbox egress allowlist |
| **D-01** | 2D Isolation | Studio Owner-A vs Owner-B cross-tenant isolation (7 APIs + Chromium `/canvas`) | Exact-`8528ee0b` Prod Build + PG 16.2 + Chromium 153 + CI `48824096494` | **PASS** | 7/7 Studio APIs `403`; Chromium Owner-B on `/dashboard/businesses/[bizA]/canvas` leaks zero Owner-A data |
| **D-02** | 2D Isolation | Automation Owner-A vs Owner-B cross-tenant isolation (9 APIs + Chromium `/workflows`) | Exact-`8528ee0b` Prod Build + PG 16.2 + Chromium 153 + CI `48824096494` | **PASS** | 9/9 Automation APIs `403 { code: "FORBIDDEN" }`; Chromium Owner-B on `/dashboard/erp/[bizA]/workflows` leaks zero workflows |
| **D-03** | 2D Isolation | AI Front Desk Owner-A vs Owner-B cross-tenant isolation (9 APIs + `/ai?preview=true` + Chromium `/dashboard/ai`) | Exact-`8528ee0b` Prod Build + PG 16.2 + Chromium 153 | **PASS** | 8/8 AI APIs `403`; `/b/[slugA]/ai?preview=true` `404`; Chromium Owner-B on `/dashboard/ai?businessId=[bizA]` leaks zero Alpha data |
| **D-04** | 2D Isolation | Customer Data Owner-A vs Owner-B isolation (enquiries, order-requests, orders, bookings, ERP status, POS orders) | Exact-`8528ee0b` Prod Build + PG 16.2 | **PASS** | 6/6 Customer Data endpoints `403` (`You don't have access to that business.`) |
| **D-05** | 2D Isolation | Administrative Controls isolation (`/admin`, `/api/admin/business`, `/api/admin/plans`, `/api/control/overview`) | Exact-`8528ee0b` Prod Build + PG 16.2 + CI `48824096444` | **PASS** | `/admin` `307 -> /dashboard`; `PATCH /api/admin/business` `403`; `POST` & `PATCH /api/admin/plans` `403`; `/api/control/overview` `403 POLICY_PENDING` |
| **D-06** | 2D Isolation | Live-production two-account Owner-A vs Owner-B negative probe on `https://jataaftercall.co.ke` | Blocked (Live Production Host) | **BLOCKED** | Requires two live production test accounts without mutating live production DB |
| **E-01** | 2E HTTP & Gates | Exact HTTP status codes, redirect headers, & JSON bodies for all 30 unauthenticated/worker/chat endpoints on exact `8528ee0b` production build | Exact-`8528ee0b` Prod Build + PG 16.2 | **PASS** | Full verbatim matrix recorded in Section 5 below (30/30 PASS) |
| **E-02** | 2E HTTP & Gates | Direct live-production HTTPS `POST` / raw non-2xx payload capture against `https://jataaftercall.co.ke` | Blocked (Live Production Host) | **BLOCKED** | Sandbox outbound allowlist restricts shell tools from `jataaftercall.co.ke`; `fetch_page` is read-only GET |
| **E-03** | 2E HTTP & Gates | Typecheck, Production Next.js Build, & Release Evidence Manifest integrity | Local exact `8528ee0b` checkout | **PASS** | `npx tsc --noEmit` (`0` errors); `next build --webpack` (`65/65` static pages); `verify-evidence-manifest.mjs` (`69/69 PASS`) |
| **E-04** | 2E HTTP & Gates | Multi-channel external discovery (GitHub Actions, Vercel, Google Drive, Gmail) | GitHub, Vercel, Google Drive, Gmail connectors | **PASS** | Unexpired CI runs/artifacts cataloged; Vercel runtime confirmed; confirmed zero live credentials stored in Drive/Gmail |
| **E-05** | 2E HTTP & Gates | Zero production changes & preservation of all prior release evidence | GitHub API, Vercel API, Git status | **PASS** | `main` unchanged (`8528ee0b`), Vercel unchanged (`dpl_9rdmuo1x2cjoabVMyXXaCkMasRHX`), `PR157_FINAL_PRODUCTION_RELEASE_VERIFICATION.md` & `EVIDENCE-MANIFEST.sha256` intact |

---

## 3. Work Completed Per Channel

### Channel 1 — Live Production Verification (`https://jataaftercall.co.ke`, Vercel API, GitHub API)
- **GitHub API (`gh api`, `gh pr view`):** Re-verified `refs/heads/main` = `8528ee0b8ef1919df95cd355713076f75d8266ef` (`PR #157 MERGED`, `PRs #171–#174 MERGED`), post-merge workflows `48824542451`, `48824096494`, `48824096444`, `48824096500` (`12/12 PASS`), and cataloged unexpired real-Chrome & PostgreSQL CI artifacts (`16543654622`, `16544826338`, `16544803513`, `16542818836`, `16543088528`, `16544182055`, `16542757481`, `16543607159`, `16541992381`).
- **Vercel API (`get_project`, `get_deployment`, `list_deployments`):** Re-verified `dpl_9rdmuo1x2cjoabVMyXXaCkMasRHX` remains the newest deployment (`READY`/`PROMOTED`, `aliasError: null`), rollback candidate `dpl_DwhqrM2eLnGy6S5zVGXg7QqSZhD9` (`71aa736c`) remains intact, `crons: []`, and `AUTOMATION_WORKER_ENABLED`, `AUTOMATION_WORKER_SECRET`, `AI_FRONTDESK_GRAPH`, `WHATSAPP_*`, and `TELNYX_*` remain absent from production runtime `env`.
- **Live HTTPS Read-Only Probes (`fetch_page`):** Verified `/health`, `/pricing`, `/products/website-studio`, `/products/ai-front-desk`, `/login`, `/register`, `/forgot-password`, 6 live storefronts (`nyumbani-kitchen`, `marys-beauty-studio`, `kamau-auto-care`, `john-kamau-properties`, `kuku-tamu`, `wonifoods`), `?preview=1` isolation, `/b/nyumbani-kitchen/{shop,book,ai,nonexistent-site}` fail-closed refusals, `/b/nyumbani-kitchen/ai?preview=1` login redirect, `/studio-preview` refusal, 16/16 dashboard/admin/agent redirects to `/login`, and 10/10 unauthenticated API refusals.

### Channel 2 — Exact-`8528ee0b` Local Production-Equivalent Stack (Native PostgreSQL 16.2 + Production Next.js 16.5.1 Build + Real Headless Chromium 153)
Built and booted the exact committed code (`8528ee0b`) with `NODE_ENV=production`, `ERP_PRO_ENABLED=true`, and fail-closed flags unset (`AUTOMATION_WORKER_ENABLED`, `AUTOMATION_WORKER_SECRET`, `AI_FRONTDESK_GRAPH`, and all external provider keys unset) against native PostgreSQL 16.2 (`127.0.0.1:5432/jata_e2e`) with all committed migrations and seeded canonical `PlanConfig` rows + 4 demo storefronts:

1. **Real-PostgreSQL & Security Hardening Vitest Suites — `236 / 236 PASS` (`24` files, `0` skips):**
   - Website Studio PostgreSQL (`vitest.website-studio-postgres.config.ts`): **4/4 files, 41/41 PASS** (publication state machine 18, multi-site API 2, per-site publication 15, tenant isolation 6).
   - Automation Engine, Worker, Trigger Projection & Authoring (`tests/integration/automation-*.test.ts`, `workflow-authoring-journey.test.ts`, `*-emits-*event.test.ts`): **8/8 files, 76/76 PASS**.
   - Native PostgreSQL Trigger Projection CAS (`vitest.trigger-cas.config.ts`): **1/1 file, 5/5 PASS**.
   - Native PostgreSQL Rollback Command Gate (`vitest.rollback-gate.config.ts` on isolated disposable DB `jata_rollback_gate`, dropped after test): **1/1 file, 10/10 PASS**.
   - AI Front Desk Lifecycle, Entitlement, Order Stage Transitions, Publish Atomicity, Graph/Agent Runtime & Studio Route Hardening: **10/10 files, 104/104 PASS**.
2. **Reproducible Post-Release Owner Acceptance Browser + HTTP + Cross-Tenant Harness (`scripts/browser/post-release-owner-acceptance.check.mjs`) — `109 / 109 PASS` (`0 FAIL` in `43.4s`):**
   - Executed real HTTP registration/login (`jata_session` HttpOnly cookies) for synthetic `Owner-A`, `Owner-B`, and `Viewer-A`.
   - Verified every workflow in **Workstreams 2A–2E** end-to-end against real `next start` + real PostgreSQL 16.2 + real headless `Chromium 153.0.8010.0`.
   - Captured and visually inspected **10 real Chromium PNG screenshots** (`.cache/post-release-acceptance/01-*.png` through `10-*.png`), confirming crisp UI rendering, accurate `Unpublished changes` / `Draft` / `PRIVATE PREVIEW` / `Subscription: not active` safety banners, grounded Ask My Bot reply (`Synthetic Pilau Platter ... KES 750`), and zero page errors.
   - Verified `scripts/browser/studio-authenticated.check.mjs` across all 5 categories (`retail`, `food`, `salon`, `professional`, `technical`) including HttpOnly/Secure/SameSite cookies, CAS conflicts, unpaid `403` publish gate, mobile/desktop noindex preview, no-JS mobile storefront, quote forged-price refusal, and cross-tenant preview isolation.
3. **Static & Integrity Gates:**
   - `npx tsc --noEmit`: **PASS (`0` errors)**.
   - `NODE_ENV=production npx next build --webpack`: **PASS (`65/65` static pages, `.next/BUILD_ID`)**.
   - `node scripts/ci/verify-evidence-manifest.mjs`: **PASS (`69/69` artifacts matched)**.

### Channel 3 — Connected Productivity Channels (Google Drive & Gmail)
- Searched Google Drive (`google_drive:search_files`) and Gmail (`gmail:list_messages`) for any owner-supplied post-release acceptance test credentials or staging access sheets. Confirmed **zero live production owner credentials exist** in connected Drive or Gmail — documenting cleanly why live-production authenticated sign-in remains an Owner-only action.

---

## 4. Exact HTTP Status Codes & Response Bodies (Workstream 2E & 2D Matrix)

Captured verbatim against the exact `8528ee0b` production build (`next start`, `NODE_ENV=production`, fail-closed flags unset) backed by real PostgreSQL 16.2:

### Unauthenticated & Fail-Closed Endpoints (Workstream 2E — 30/30 PASS)

| Method & Path | HTTP Status | Redirect / Exact JSON Response Body |
| --- | --- | --- |
| `GET /health` | `200` | `{"status":"ok","db":"up","version":"1.0.0","timestamp":"..."}` |
| `GET /studio-preview` | `404` | Production guard active (`notFound()`) |
| `GET /b/nyumbani-kitchen` | `200` | Public demo storefront HTML |
| `GET /b/nyumbani-kitchen/ai` | `404` | Fail-closed (`!publication.publiclyOperational`) |
| `GET /b/nyumbani-kitchen/ai?preview=1` | `307` | `Location: /login?callbackUrl=/b/nyumbani-kitchen/ai?preview=true` |
| `GET /b/nyumbani-kitchen/nonexistent-site` | `404` | Secondary site isolation (no fallback to default) |
| `GET /b/nonexistent-tenant-isolation-check` | `404` | Tenant isolation (no fallback) |
| `GET /dashboard`, `/dashboard/studio`, `/dashboard/autopilot`, `/dashboard/ai`, `/dashboard/erp/synthetic-id/workflows`, `/admin` | `307` | `Location: /login` (6/6 routes) |
| `GET /api/studio/websites?businessId=x` | `401` | `{"error":"Please sign in to continue."}` |
| `GET /api/studio/health?businessId=x` | `401` | `{"error":"Please sign in to continue."}` |
| `GET /api/automation/workflows?businessId=x` | `401` | `{"error":"Authentication required."}` |
| `GET /api/automation/catalogue` | `401` | `{"error":"Authentication required."}` |
| `GET /api/automation/templates` | `401` | `{"error":"Authentication required."}` |
| `GET /api/automation/runs?businessId=x` | `401` | `{"error":"Authentication required."}` |
| `POST /api/automation/dispatch` | `401` | `{"error":"Authentication required."}` |
| `GET /api/cron/automation-worker` | `405` | `{"error":"Use POST to run an automation worker pass."}` |
| `POST /api/cron/automation-worker` | `503` | `{"error":"Automation worker unavailable.","reason":"not_enabled"}` |
| `POST /api/cron/automation-worker` (with synthetic Bearer token) | `503` | `{"error":"Automation worker unavailable.","reason":"not_enabled"}` |
| `GET /api/ai/dashboard?businessId=x` | `401` | `{"error":"Authentication required."}` |
| `GET /api/ai/status?businessId=x` | `401` | `{"error":"Authentication required."}` |
| `GET /api/ai/brain?businessId=x` | `401` | `{"error":"Please sign in to continue."}` |
| `GET /api/ai/config?businessId=x` | `401` | `{"error":"Authentication required."}` |
| `POST /api/ai/chat` (anonymous live on unpaid demo) | `402` | `{"error":"This AI Front Desk is currently unavailable. Please contact the business directly.","code":"SUBSCRIPTION_REQUIRED",...,"blocked":true}` |
| `POST /api/ai/chat` (anonymous `preview: true`) | `401` | `{"error":"Authentication required for Preview Mode and Ask My Bot diagnostics."}` |
| `GET /api/voice/readiness` | `200` | `{"product":"JATA AFTERCALL Front Desk Voice","state":"AWAITING_PROVIDER","canReceiveCalls":false,"canSell":false,...}` |

### Owner-A vs Owner-B Negative Authorization Matrix (Workstream 2D — 43/43 PASS)

| Domain | Endpoints Probed With Owner-B's Real `jata_session` Cookie Against Owner-A (`bizA` / `siteA` / `wfA` / `slugA`) | Observed Result |
| --- | --- | --- |
| **Website Studio (10 checks)** | `GET/POST /api/studio/websites`, `GET/PUT /api/studio/websites/content`, `POST /api/studio/websites/{publish,rollback}`, `GET /api/studio/health`, plus `/dashboard/businesses/[bizA]/{studio,canvas}` (HTTP + real Chromium) | All 7 APIs **`403`**; Chromium `/canvas` leaks zero Owner-A data |
| **Automation Engine (11 checks)** | `GET/POST /api/automation/workflows`, `GET/PATCH/DELETE /api/automation/workflows/[wfA]`, `POST /api/automation/workflows/[wfA]/{toggle,run}`, `GET /api/automation/runs`, `POST /api/automation/dispatch`, plus `/dashboard/erp/[bizA]/workflows` (HTTP + real Chromium) | All 9 APIs **`403 {"error":"Tenant isolation: business does not belong to authenticated user","code":"FORBIDDEN"}`**; Chromium `/workflows` leaks zero workflows |
| **AI Front Desk (11 checks)** | `GET /api/ai/{dashboard,status,config,brain,leads}`, `POST /api/ai/{config,publish,chat(preview:true)}`, `GET /b/[slugA]/ai?preview=true`, plus `/dashboard/ai?businessId=[bizA]` (HTTP + real Chromium) | All 8 APIs **`403`**; `/b/[slugA]/ai?preview=true` **`404`**; Chromium `/dashboard/ai` leaks zero Owner-A data |
| **Customer Data (6 checks)** | `GET /api/business/[bizA]/{enquiries,order-requests}`, `GET /api/{orders,bookings}?businessId=[bizA]`, `GET /api/erp/[bizA]/status`, `GET /api/pos/[bizA]/orders` | All 6 endpoints **`403`** (`You don't have access to that business.`) |
| **Admin & Control (5 checks)** | `GET /admin`, `PATCH /api/admin/business`, `POST /api/admin/plans`, `PATCH /api/admin/plans`, `GET /api/control/overview` | `/admin` **`307 -> /dashboard`**; Admin APIs **`403 {"error":"Admin only"}`**; `/api/control/overview` **`403 POLICY_PENDING`** |

---

## 5. Reproducible Artifacts & Commits

- **Reproducible Acceptance Harness (added on working branch `arena/e0f8b23a-jata-aftercall`):**
  - `scripts/browser/post-release-owner-acceptance.check.mjs` — self-contained, safety-guarded (refuses non-disposable DBs, external provider keys, or enabled worker/graph flags) real-Chromium + real-PostgreSQL + real-HTTP acceptance runner (`109/109 PASS`).
  - Re-run locally against a disposable PG database with:
    ```bash
    node scripts/browser/post-release-owner-acceptance.check.mjs
    ```
- **Local Visual Inspection Captures (`.cache/post-release-acceptance/`, git-ignored):**
  - `01-studio-canvas-authenticated.png`, `02-studio-draft-preview-authenticated.png`, `03-automation-workflow-editor-new.png`, `04-automation-workflow-detail.png`, `05-automation-workflows-list.png`, `06-automation-rules.png`, `07-ai-dashboard-authenticated.png`, `08-ai-owner-preview.png`, `09-ai-owner-preview-chat-reply.png`, `10-nyumbani-kitchen-storefront.png`, plus `results.json`.
- **Unexpired GitHub Actions Evidence on Exact Released Code (`8528ee0b` / `1ee52909`):**
  - `48824542451` (`Production smoke (read-only)` — PASS)
  - `48824096494` (`Release Validation` — PASS; artifacts `16542818836`, `16543088528`, `16542558818`, `16541868993`, `16544735412`, `16544228023`)
  - `48824096444` (`Interactive Business E2E` — PASS; artifacts `16543654622`, `16544826338`, `16544803513`)
  - `48820991535` (`Premium Screenshots` — artifacts `16544182055`, `16542757481`), `48820991615` (`Website Studio 2.0` — artifacts `16543607159`, `16541992381`), `48820991555` (`Motion evidence`).

---

## 6. Defects Found & Pre-Existing Notes

- **PR #157 Defects Found:** **None (`0`).** No code patch to application logic was needed or applied.
- **Pre-existing Non-PR #157 Observation:** Live tenant `/b/kuku-tamu` stores literal `"null"` in 3 pre-existing product description rows (merchant data hygiene only, not a PR #157 regression).
- **Governance Carry-Forward:** Independent second-person review was not recorded on PR #157 prior to merge (carried transparently from pre-release record).

---

## 7. Remaining Owner-Only Actions (To Close Final 5 `BLOCKED` Live-Host Checks)

Only the Platform Owner (using a real browser with live test-owner credentials on `https://jataaftercall.co.ke`) can execute the remaining 5 live-host checks without violating non-modification / credential-isolation boundaries:

1. **Live Studio Canvas (`A-07`):** Sign in at `https://jataaftercall.co.ke/login` as a test owner, open `/dashboard/businesses/<testBizId>/canvas`, save a synthetic draft edit (do not publish live merchant data), and confirm `/b/<slug>` stays unchanged until published.
2. **Live Automation Workflows (`B-06`):** Open `/dashboard/erp/<testBizId>/workflows`, verify workflow list & editor render scoped to `<testBizId>` only.
3. **Live AI Owner Preview (`C-06`):** Open `/b/<testBizSlug>/ai?preview=true`, verify amber `PRIVATE PREVIEW` banner (never `LIVE` without entitlement), and send one synthetic Ask My Bot prompt.
4. **Live Owner-A vs Owner-B Probe (`D-06`):** Signed in as a second test account, confirm `/api/studio/websites?businessId=<bizA>` and `/api/automation/workflows?businessId=<bizA>` return `403`.
5. **Direct Live HTTPS `POST` Probe (`E-02`):** From any terminal outside the sandbox:
   ```bash
   curl -i -sS -X POST https://jataaftercall.co.ke/api/cron/automation-worker
   curl -i -sS -X POST -H "Content-Type: application/json" -d '{"slug":"nyumbani-kitchen","message":"Prices?"}' https://jataaftercall.co.ke/api/ai/chat
   ```
   Expected: `503 {"error":"Automation worker unavailable.","reason":"not_enabled"}` and `402 {"code":"SUBSCRIPTION_REQUIRED",...,"blocked":true}`.

---

## 8. Explicit Production Non-Modification Confirmation

- **Production remained 100% unchanged throughout this execution:**
  - `main` HEAD remains `8528ee0b8ef1919df95cd355713076f75d8266ef`.
  - Vercel production deployment remains `dpl_9rdmuo1x2cjoabVMyXXaCkMasRHX` (`READY` / `PROMOTED`); zero new deployments triggered.
  - Rollback deployment `dpl_DwhqrM2eLnGy6S5zVGXg7QqSZhD9` remains intact.
  - `AUTOMATION_WORKER_ENABLED`, `AUTOMATION_WORKER_SECRET`, `AI_FRONTDESK_GRAPH`, `WHATSAPP_*`, and `TELNYX_*` remain unset; `crons: []`.
  - Zero production migrations, zero live customer transactions, zero external provider activations.
  - Preserved artifacts verified intact: `docs/release/EVIDENCE-MANIFEST.sha256` (**69/69 PASS**), `PR157_FINAL_PRODUCTION_RELEASE_VERIFICATION.md`, `docs/agents/PR157-OWNER-ACCEPTANCE-WALKTHROUGH.md`, `docs/agents/OWNER_DECISIONS_AND_ACCEPTANCE.md`.

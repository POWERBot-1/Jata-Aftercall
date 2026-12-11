# PR #157 — Post-Release Owner Acceptance & Multi-Channel Verification Report

**Report Updated (UTC):** `2026-12-11T19:00Z`  
**Repository:** `POWERBot-1/Jata-Aftercall`  
**Authorized Documentation & Harness PR:** `#175` (`https://github.com/POWERBot-1/Jata-Aftercall/pull/175`, branch `arena/e0f8b23a-jata-aftercall` — **open for review, NOT merged, NOT deployed to production**)  
**Authoritative Production Origin:** `https://jataaftercall.co.ke`  
**Authoritative Production Commit (`main`):** `8528ee0b8ef1919df95cd355713076f75d8266ef`  
**Authoritative Vercel Production Deployment:** `dpl_9rdmuo1x2cjoabVMyXXaCkMasRHX` (`READY` / `PROMOTED`, `aliasError: null`)  
**Rollback Candidate (Intact):** `dpl_DwhqrM2eLnGy6S5zVGXg7QqSZhD9` (`71aa736ca41473f14447fcd3a8f9316a06018cf9`)  
**Authorizing Owner:** Gitanya Kariuki (Platform Owner)  
**Scope & Safeguards:** Authorized Post-Release Owner Acceptance, documentation/browser-harness PR creation, and multi-channel read-only/isolated CI verification only. **Production remained 100% unchanged** — zero production deployments, zero migrations, zero environment-variable or provider edits, zero production database writes, zero customer actions.

---

## 1. Executive Completion Summary & Calculation Basis

| Metric | Value | Basis |
| --- | --- | --- |
| **Overall Programme Acceptance Completion** | **88.2% (`30 / 34` PASS)** | **30 PASS**, **0 FAIL**, **4 BLOCKED**, **0 NOT TESTED** across the 34-item Master Completion Ledger below |
| **Executable Technical, Live Read-Only, & Exact-`8528ee0b` Interactive Acceptance** | **100.0% (`30 / 30` PASS)** | Every objective executable without live production owner test credentials passed across Live Production + GitHub Actions CI + Local Production-Build Stack |
| **Direct Live Production Verification (`https://jataaftercall.co.ke`)** | **100.0% (`9 / 9` PASS)** | GitHub `main`, Vercel production/env/crons, live `/health`, 6 live storefronts, **42/42 direct live HTTPS probes (including `POST /api/cron/automation-worker` `503` and `POST /api/ai/chat` `402`/`401`)**, and **7 live public Chromium screenshots (`0` page errors)** via GitHub Actions Run `48851669460` (`Artifact 16559655589`) |
| **Exact-`8528ee0b` Automated Verification Volume** | **387 / 387 PASS (`0 FAIL`, `0 SKIP`)** | `42/42` live production HTTPS probes (CI Run `48851669460`) + `109/109` authenticated Chromium + PG16 + Owner-A/Owner-B isolation checks (executed BOTH locally AND in CI Run `48851669460`, `Artifact 16557622679`) + `236/236` real-PostgreSQL & hardening Vitest tests (`24` files) |
| **PR #175 Defect Count** | **0** | Zero regressions, security defects, or fail-open paths found |
| **Remaining `BLOCKED` Items (Live Production Credential-Only)** | **4 / 34 (`11.8%`)** | Strictly `A-07`, `B-06`, `C-06`, `D-06` — live signed-in Owner-A / Owner-B browser sessions against `https://jataaftercall.co.ke` (zero live owner credentials exist in connected GitHub/Vercel/Google Drive/Docs/Sheets/Gmail; creating new live accounts on production `neondb` is prohibited under Production Safeguards) |

**Calculation Basis:** 34 equal-weight discrete objectives across Baseline Identity (4), Website Studio 2A (7), Automation Engine 2B (6), AI Front Desk 2C (6), Cross-Tenant Isolation 2D (6), and Live HTTP & Integrity Gates 2E (5). Every `PASS` is backed by freshly observed live production output or freshly executed real-PostgreSQL + real-Chromium + GitHub Actions CI evidence on exact commit `8528ee0b8ef1919df95cd355713076f75d8266ef`. The 4 live-credential checks remain honestly recorded as `BLOCKED`; 100% acceptance is deliberately NOT declared while those 4 live-host interactive credential checks remain pending Owner sign-in.

---

## 2. Master Completion Ledger (`PASS` / `FAIL` / `BLOCKED` / `NOT TESTED`)

| ID | Workstream | Acceptance Objective | Verification Channel(s) | Status | Key Evidence |
| --- | --- | --- | --- | --- | --- |
| **L-01** | Baseline | GitHub `main` HEAD is `8528ee0b` & PR #157 `MERGED` | GitHub API (`gh api`) | **PASS** | `refs/heads/main` = `8528ee0b8ef1919df95cd355713076f75d8266ef` |
| **L-02** | Baseline | Vercel production `dpl_9rdmuo1x2cjoabVMyXXaCkMasRHX` `READY`/`PROMOTED`; rollback `dpl_DwhqrM2eLnGy6S5zVGXg7QqSZhD9` intact | Vercel API (`get_deployment`, `list_deployments`) | **PASS** | `ready_state: READY`, `readySubstate: PROMOTED`, `aliasError: null`, rollback intact |
| **L-03** | Baseline | Live `/health` (`db: up`), 6 live storefronts (`nyumbani-kitchen`, `marys-beauty-studio`, `kamau-auto-care`, `john-kamau-properties`, `kuku-tamu`, `wonifoods`), missing slug `404` | Live `fetch_page` + GitHub Actions Run `48851669460` | **PASS** | Live `GET /health` `200 {"status":"ok","db":"up","version":"1.0.0"}`; 7 live public Chromium screenshots (`0` page errors) |
| **L-04** | Baseline | Live Vercel fail-closed runtime flags & zero cron schedules | Vercel API (`get_deployment`) | **PASS** | `ERP_PRO_ENABLED` set; `AUTOMATION_WORKER_ENABLED`, `AUTOMATION_WORKER_SECRET`, `AI_FRONTDESK_GRAPH`, `WHATSAPP_*`, `TELNYX_*` absent; `crons: []` |
| **A-01** | 2A Studio | Public Studio product/pricing pages, `StudioWebsite` DB read path live, `/studio-preview` `404`, missing secondary slug `404` | Live GitHub Actions Run `48851669460` + `fetch_page` | **PASS** | Live `LIVE-02` (`/studio-preview` `404`), `LIVE-09` (`/b/nyumbani-kitchen/nonexistent-site` `404`), `LIVE-14` (`/products/website-studio` `200`, screenshot `live-04`) |
| **A-02** | 2A Studio | Authenticated Canvas editing, draft creation, CAS conflict refusal (`409`), & Owner Draft Preview (`noindex`, anon `?preview=1` isolated) | Local + CI Run `48851669460` (PG16 + Chromium) | **PASS** | `POST /api/experience` `201`; `PUT /api/studio/websites/content` `200`; stale CAS `409`; live `LIVE-04` anon `?preview=1` hides draft; screenshots `01`, `02` |
| **A-03** | 2A Studio | Unpaid publish gate (`403`) & pre-publish readiness gate (`409 primary-visual`) | Local + CI Run `48851669460` (PG16 + Chromium) | **PASS** | Unpaid `POST /api/studio/websites/publish` -> `403 { requires: "PAYMENT" }`; missing logo -> `409 { validation.ready: false }` |
| **A-04** | 2A Studio | Entitled V1/V2 publish & immutable Rollback to V1 (`V3` created via `/api/studio/websites/rollback`) | Local + CI Run `48851669460` + Rollback Gate PG Suite | **PASS** | Publish V1 (`200 v1`) -> Publish V2 (`200 v2`) -> Rollback (`200 v3`, restored V1 on `/b/<slugA>`); `rollback-command-gate.test.ts` `10/10 PASS` |
| **A-05** | 2A Studio | Multi-site isolation: Starter limit (`403 website_studio_site_limit_reached`), independent `/b/<slugA>` vs `/b/<slugA>/<site2>`, unpublish sibling preservation | Local + CI Run `48851669460` + Studio PG Suite | **PASS** | Starter limit `403`; secondary `/b/<slugA>/promo-*` independent (`200`); unpublish Site 2 -> `404` while Site 1 stays `200`; Studio PG `41/41 PASS` |
| **A-06** | 2A Studio | Studio RBAC: Business `VIEWER` role refused on draft mutations | Local + CI Run `48851669460` | **PASS** | `PUT /api/studio/websites/content` as `VIEWER` -> `403` |
| **A-07** | 2A Studio | Live-production signed-in owner browser walkthrough of `/dashboard/businesses/<id>/canvas` on `https://jataaftercall.co.ke` | Blocked (No live owner test credentials available) | **BLOCKED** | Requires owner-controlled live production test credentials without writing new accounts to production `neondb` |
| **B-01** | 2B Automation | Unauthenticated authoring UI redirects & API refusals | Live GitHub Actions Run `48851669460` | **PASS** | Live `LIVE-18`, `LIVE-22` (`307 -> /login`); live `LIVE-26..30` (5/5 Automation APIs exact `401`) |
| **B-02** | 2B Automation | Authenticated workflow authoring UI (`/workflows/new` -> save -> detail -> `/workflows` list -> `/automation` rules) | Local + CI Run `48851669460` (PG16 + Chromium) | **PASS** | Real Chromium created `Synthetic Enquiry Flow` via `WorkflowEditor`, redirected to detail, visible in `/workflows`, rules view OK; screenshots `03`–`06` |
| **B-03** | 2B Automation | Workflow enable toggle, trigger projection CAS, synthetic test run (`SUCCEEDED`), run history & audit trail | Local + CI Runs `48851669460` & `48851669630` (PG16/PG18) | **PASS** | `/toggle` `200 (isEnabled: true)`; `/run` `200 (SUCCEEDED, 2 steps)`; `/runs` `200 (runCount: 1)`; Automation PG `76/76` + Trigger CAS `5/5 PASS` |
| **B-04** | 2B Automation | Automation RBAC: Business `VIEWER` role refused on workflow authoring | Local + CI Run `48851669460` | **PASS** | `POST /api/automation/workflows` as `VIEWER` -> `403 { code: "FORBIDDEN" }` |
| **B-05** | 2B Automation | Background worker remains disabled & fail-closed | Live GitHub Actions Run `48851669460` + Live Vercel `env` | **PASS** | Live `LIVE-31` `GET` -> **`405`**; live `LIVE-32` & `LIVE-33` `POST` (with/without Bearer) -> **`503 {"error":"Automation worker unavailable.","reason":"not_enabled"}`** |
| **B-06** | 2B Automation | Live-production signed-in owner browser walkthrough of `/dashboard/erp/<id>/workflows` on `https://jataaftercall.co.ke` | Blocked (No live owner test credentials available) | **BLOCKED** | Requires owner-controlled live production test credentials without writing new accounts to production `neondb` |
| **C-01** | 2C AI Desk | Public Starter-only tier display; Standard/Pro/Voice/WhatsApp unactivated | Live GitHub Actions Run `48851669460` + `fetch_page` | **PASS** | Live `LIVE-15` (`/products/ai-front-desk` `200`, screenshot `live-05`); live `LIVE-40` `GET /api/voice/readiness` -> `200 state: "AWAITING_PROVIDER", canReceiveCalls: false, canSell: false` |
| **C-02** | 2C AI Desk | Fail-closed customer & unauthenticated AI Front Desk boundaries | Live GitHub Actions Run `48851669460` | **PASS** | Live `LIVE-07` `/b/nyumbani-kitchen/ai` **`404`**; `LIVE-08` `?preview=1` **`307 -> /login`**; `LIVE-38` live unauth `POST /api/ai/chat` **`402 SUBSCRIPTION_REQUIRED`**; `LIVE-39` unauth preview `POST` **`401`** |
| **C-03** | 2C AI Desk | Authenticated Owner Dashboard (`/dashboard/ai`) & Private Preview (`/b/<slugA>/ai?preview=true`, `PREVIEW` pill, never `LIVE`) | Local + CI Run `48851669460` (PG16 + Chromium) | **PASS** | Draft + `Subscription: not active` on `/dashboard/ai`; amber Private Preview banner on `/b/<slugA>/ai?preview=true`; screenshots `07`, `08` |
| **C-04** | 2C AI Desk | Authenticated Owner Preview chat & **Ask My Bot** grounded reply with `AI_FRONTDESK_GRAPH` inactive | Local + CI Run `48851669460` + AI Suites | **PASS** | Chromium & HTTP `POST /api/ai/chat (mode: "ask_my_bot", preview: true)` -> `200`, grounded `KES 750` reply, `graph: false`; screenshot `09`; AI/Hardening `104/104 PASS` |
| **C-05** | 2C AI Desk | Unentitled owner cannot covertly activate LIVE status via `/api/ai/config` | Local + CI Run `48851669460` | **PASS** | `POST /api/ai/config { operationalStatus: "LIVE" }` -> `402 SUBSCRIPTION_REQUIRED` |
| **C-06** | 2C AI Desk | Live-production signed-in owner browser walkthrough of `/b/<slug>/ai?preview=true` on `https://jataaftercall.co.ke` | Blocked (No live owner test credentials available) | **BLOCKED** | Requires owner-controlled live production test credentials without writing new accounts to production `neondb` |
| **D-01** | 2D Isolation | Studio Owner-A vs Owner-B cross-tenant isolation (7 APIs + Chromium `/canvas`) | Local + CI Run `48851669460` + PG18 CI `48851669630` | **PASS** | 7/7 Studio APIs `403`; Chromium Owner-B on `/dashboard/businesses/[bizA]/canvas` leaks zero Owner-A data |
| **D-02** | 2D Isolation | Automation Owner-A vs Owner-B cross-tenant isolation (9 APIs + Chromium `/workflows`) | Local + CI Run `48851669460` + PG18 CI `48851669630` | **PASS** | 9/9 Automation APIs `403 { code: "FORBIDDEN" }`; Chromium Owner-B on `/dashboard/erp/[bizA]/workflows` leaks zero workflows |
| **D-03** | 2D Isolation | AI Front Desk Owner-A vs Owner-B cross-tenant isolation (9 APIs + `/ai?preview=true` + Chromium `/dashboard/ai`) | Local + CI Run `48851669460` | **PASS** | 8/8 AI APIs `403`; `/b/[slugA]/ai?preview=true` `404`; Chromium Owner-B on `/dashboard/ai?businessId=[bizA]` leaks zero Alpha data |
| **D-04** | 2D Isolation | Customer Data Owner-A vs Owner-B isolation (enquiries, order-requests, orders, bookings, ERP status, POS orders) | Local + CI Run `48851669460` | **PASS** | 6/6 Customer Data endpoints `403` (`You don't have access to that business.`) |
| **D-05** | 2D Isolation | Administrative Controls isolation (`/admin`, `/api/admin/business`, `/api/admin/plans`, `/api/control/overview`) | Local + CI Run `48851669460` + Live `LIVE-41..42` | **PASS** | `/admin` `307 -> /dashboard`; Admin APIs `403 Admin only`; `/api/control/overview` `403 POLICY_PENDING` (auth) / `401` (live unauth) |
| **D-06** | 2D Isolation | Live-production two-account Owner-A vs Owner-B negative probe on `https://jataaftercall.co.ke` | Blocked (No live owner test credentials available) | **BLOCKED** | Requires two owner-controlled live production test accounts without mutating live production `neondb` |
| **E-01** | 2E HTTP & Gates | Exact HTTP status codes, redirect headers, & JSON bodies on exact `8528ee0b` production build | Local + CI Run `48851669460` | **PASS** | 30/30 unauth/fail-closed checks verified locally and in CI |
| **E-02** | 2E HTTP & Gates | **Direct live-production HTTPS `POST` / raw non-2xx header & body capture + live public Chromium screenshots against `https://jataaftercall.co.ke`** | **Live GitHub Actions Run `48851669460` (`Job 150218457251`)** | **PASS** | **42/42 live HTTPS probes PASS** (verbatim table in Section 3 below) + **7 live public Chromium screenshots (`0` page errors)**, Artifact `16559655589` (`2.61 MB`) |
| **E-03** | 2E HTTP & Gates | Typecheck, Lint, Production Next.js Build, Security Audit, PG18 Migrations, & Evidence Manifest integrity | Local + PR #175 CI (`Release Validation`, `Candidate Rehearsal`, `POS/ERP`, `Full Suite`) | **PASS** | `tsc --noEmit` (`0` errors); `eslint` (`0` errors); `next build --webpack` (`65/65` pages); `verify-evidence-manifest.mjs` (`69/69 PASS`); `check-workflow-expressions.mjs` (`13/13 PASS`); `Release gate (aggregate)` **PASS** |
| **E-04** | 2E HTTP & Gates | Multi-channel external audit (GitHub Actions, Vercel, Google Drive, Docs, Sheets, Gmail) | GitHub, Vercel, Google Drive, Gmail connectors | **PASS** | Confirmed all CI runs/artifacts, Vercel production runtime, and confirmed zero live production owner credentials exist in Drive/Docs/Sheets/Gmail |
| **E-05** | 2E HTTP & Gates | Zero production changes & preservation of all prior release evidence | GitHub API, Vercel API, Git status | **PASS** | `main` unchanged (`8528ee0b`), Vercel production unchanged (`dpl_9rdmuo1x2cjoabVMyXXaCkMasRHX`), `PR157_FINAL_PRODUCTION_RELEASE_VERIFICATION.md` & `EVIDENCE-MANIFEST.sha256` intact |

---

## 3. Verbatim Live Production Read-Only Probe Evidence (`https://jataaftercall.co.ke`)

Executed directly from GitHub Actions (`ubuntu-latest`) against **`https://jataaftercall.co.ke`** in **Run `48851669460` / Job `150218457251`** at `2026-12-11T18:51:07.644Z` (**42 / 42 PASS**, **0 failed**, **0 DB writes**, **Artifact `16559655589`**, `2,606,908 bytes`):

### A. Live Production HTTP Status Codes, Redirects & Verbatim JSON Bodies (42 / 42 PASS)

| ID | Request (`https://jataaftercall.co.ke`) | HTTP | Verdict | Location / Verbatim Response |
| --- | --- | --- | --- | --- |
| `LIVE-01` | `GET /health` | **200** | PASS | `{"status":"ok","db":"up","version":"1.0.0","timestamp":"2026-12-11T18:50:41.436Z"}` |
| `LIVE-02` | `GET /studio-preview` | **404** | PASS | Production guard active (`<12519 bytes>`) |
| `LIVE-03` | `GET /b/nyumbani-kitchen` | **200** | PASS | Public demo storefront (`<70575 bytes>`) |
| `LIVE-04` | `GET /b/nyumbani-kitchen?preview=1` | **200** | PASS | Anonymous preview isolated (zero owner draft banner, `<70595 bytes>`) |
| `LIVE-05` | `GET /b/nyumbani-kitchen/shop` | **404** | PASS | Fail-closed sub-route |
| `LIVE-06` | `GET /b/nyumbani-kitchen/book` | **404** | PASS | Fail-closed sub-route |
| `LIVE-07` | `GET /b/nyumbani-kitchen/ai` | **404** | PASS | Fail-closed unpaid AI Front Desk |
| `LIVE-08` | `GET /b/nyumbani-kitchen/ai?preview=1` | **307** | PASS | `Location: /login?callbackUrl=/b/nyumbani-kitchen/ai?preview=true` |
| `LIVE-09` | `GET /b/nyumbani-kitchen/nonexistent-site` | **404** | PASS | Secondary site isolation |
| `LIVE-10` | `GET /b/nonexistent-tenant-isolation-check` | **404** | PASS | Tenant isolation |
| `LIVE-11..13` | `GET /b/{marys-beauty-studio,kamau-auto-care,john-kamau-properties}` | **200** | PASS | 3/3 distinct public storefronts |
| `LIVE-14..15` | `GET /products/{website-studio,ai-front-desk}` | **200** | PASS | Public product pages |
| `LIVE-16..23` | `GET /dashboard`, `/dashboard/{studio,autopilot,ai}`, `/dashboard/businesses/synthetic-check-id/{studio,canvas}`, `/dashboard/erp/synthetic-check-id/workflows`, `/admin` | **307** | PASS | `Location: /login` (8/8 routes) |
| `LIVE-24..25` | `GET /api/studio/{websites,health}?businessId=x` | **401** | PASS | `{"error":"Please sign in to continue."}` |
| `LIVE-26..30` | `GET /api/automation/{workflows,catalogue,templates,runs}`, `POST /api/automation/dispatch` | **401** | PASS | `{"error":"Authentication required."}` |
| `LIVE-31` | `GET /api/cron/automation-worker` | **405** | PASS | `{"error":"Use POST to run an automation worker pass."}` |
| `LIVE-32` | `POST /api/cron/automation-worker` | **503** | PASS | `{"error":"Automation worker unavailable.","reason":"not_enabled"}` |
| `LIVE-33` | `POST /api/cron/automation-worker` (with synthetic Bearer header) | **503** | PASS | `{"error":"Automation worker unavailable.","reason":"not_enabled"}` |
| `LIVE-34..37` | `GET /api/ai/{dashboard,status,brain,config}?businessId=x` | **401** | PASS | `{"error":"Authentication required."}` / `{"error":"Please sign in to continue."}` |
| `LIVE-38` | `POST /api/ai/chat` (anonymous live on unpaid `nyumbani-kitchen`) | **402** | PASS | `{"error":"This AI Front Desk is currently unavailable. Please contact the business directly.","code":"SUBSCRIPTION_REQUIRED",...,"blocked":true}` |
| `LIVE-39` | `POST /api/ai/chat` (anonymous `preview: true`) | **401** | PASS | `{"error":"Authentication required for Preview Mode and Ask My Bot diagnostics."}` |
| `LIVE-40` | `GET /api/voice/readiness` | **200** | PASS | `{"product":"JATA AFTERCALL Front Desk Voice","state":"AWAITING_PROVIDER","canReceiveCalls":false,"canSell":false,"publicNumber":"+254724317010",...}` |
| `LIVE-41` | `GET /api/control/overview` | **401** | PASS | `{"error":"Sign in to continue.","code":"UNAUTHENTICATED"}` |
| `LIVE-42` | `PATCH /api/admin/business` | **403** | PASS | `{"error":"Admin only"}` |

### B. Live Production Public Chromium Screenshots (7 / 7 Captured, `0` Page Errors — Artifact `16559655589`)

| Screenshot | Live Route (`https://jataaftercall.co.ke`) | HTTP | Page Errors | Page Title |
| --- | --- | --- | --- | --- |
| `live-01-nyumbani-kitchen-desktop.png` | `/b/nyumbani-kitchen` (1366×860) | **200** | 0 | `Nyumbani Kitchen \| Kilimani, Nairobi \| JATA AFTERCALL` |
| `live-02-nyumbani-kitchen-mobile.png` | `/b/nyumbani-kitchen` (390×844) | **200** | 0 | `Nyumbani Kitchen \| Kilimani, Nairobi \| JATA AFTERCALL` |
| `live-03-marys-beauty-studio.png` | `/b/marys-beauty-studio` | **200** | 0 | `Mary's Beauty Studio \| Kitengela, Kajiado \| JATA AFTERCALL` |
| `live-04-products-website-studio.png` | `/products/website-studio` | **200** | 0 | `Website Studio — JATA AFTERCALL \| JATA AFTERCALL` |
| `live-05-products-ai-front-desk.png` | `/products/ai-front-desk` | **200** | 0 | `AI Business Front Desk — JATA AFTERCALL \| JATA AFTERCALL` |
| `live-06-pricing.png` | `/pricing` | **200** | 0 | `Pricing and subscriptions — JATA AFTERCALL \| JATA AFTERCALL` |
| `live-07-login.png` | `/login` | **200** | 0 | `Log in \| JATA AFTERCALL` |

---

## 4. Authenticated Owner Acceptance & Cross-Tenant Isolation Evidence (Exact `8528ee0b` Code — Local + GitHub Actions CI)

Executed BOTH locally (native PostgreSQL 16.2 + production `next start` + Chromium 153) AND in **GitHub Actions CI Run `48851669460` / Job `150218457061`** (ephemeral `postgres:16` + production `next build --webpack` + real Chromium, **109 / 109 PASS**, `3m8s`, **Artifact `16557622679`**, `2,983,969 bytes`):

| Harness Section | Checks Passed | Checks Failed | Scope Verified |
| --- | --- | --- | --- |
| `SETUP` & `AUTH` | **3** | 0 | Production build `/health` (`db: up`); real HTTP registration & `jata_session` HttpOnly cookie issuance for `Owner-A`, `Owner-B`, `Viewer-A` |
| `2A` Website Studio + `2A-DEMO` | **19** | 0 | Draft creation (`201`), versioned CAS save (`200`), stale CAS refusal (`409`), unpaid publish gate (`403`), anonymous `?preview=1` isolation, Chromium Canvas & Draft Preview (`01`, `02`), readiness gate (`409`), entitled V1/V2 publish, immutable Rollback to V1 (`V3`), Starter limit (`403`), multi-site route & unpublish isolation, `VIEWER` RBAC (`403`), Nyumbani Kitchen Chromium render (`10`) |
| `2B` Automation Engine | **8** | 0 | Chromium workflow list, `WorkflowEditor` authoring & save (`03`, `04`, `05`), ERP rules view (`06`), `/toggle` (`200`), synthetic `/run` (`200 SUCCEEDED`, 2 steps), `/runs` audit history (`runCount: 1`), `VIEWER` RBAC (`403`) |
| `2C` AI Front Desk | **6** | 0 | Chromium `/dashboard/ai` (`07`), Private Preview `/b/<slugA>/ai?preview=true` (`08`), Chromium + HTTP Ask My Bot grounded `KES 750` reply with `AI_FRONTDESK_GRAPH` inactive (`09`), anonymous live `402`, unentitled `/api/ai/config LIVE` refusal (`402`) |
| `2D` Owner-A vs Owner-B Isolation | **43** | 0 | Studio (7 APIs `403` + Chromium `/canvas`), Automation (9 APIs `403` + Chromium `/workflows`), AI Front Desk (8 APIs `403` + `/ai?preview=true` `404` + Chromium `/dashboard/ai`), Customer Data (6 APIs `403`), Admin/Control (`/admin` `307`, Admin APIs `403`, `/api/control/overview` `403 POLICY_PENDING`) |
| `2E` Unauth / Fail-Closed HTTP | **30** | 0 | Full local mirror of all 30 unauthenticated/worker/chat fail-closed checks |

Plus **236 / 236 real-PostgreSQL & hardening Vitest tests** (`24` files, `0` skips) on exact `8528ee0b`: Website Studio PG (`41/41`), Automation Engine/Worker/Trigger/Authoring PG (`76/76`), Native PG Trigger Projection CAS (`5/5`), Native PG Rollback Command Gate (`10/10`), and AI Front Desk / Studio Hardening / Graph Runtime (`104/104`).

---

## 5. Pull Request #175 CI & Verification Matrix

- **PR:** `#175` — `https://github.com/POWERBot-1/Jata-Aftercall/pull/175` (branch `arena/e0f8b23a-jata-aftercall` -> `main`, **NOT merged**)
- **Verified CI Runs on `52f1a55`:**
  - `Post-Release Owner Acceptance Evidence (PR #157)` — Run `48851669460`: **2 / 2 jobs PASS** (`Live production read-only HTTP & public Chromium probe` `52s` + `Authenticated owner acceptance & Owner-A/Owner-B isolation` `3m8s`; Artifacts `16559655589`, `16557622679`)
  - `Release Validation` — Run `48851669630`: **7 / 7 jobs PASS** (`Static` incl. `69/69` evidence manifest & `13/13` workflow expressions, `Migrations + schema on PG18`, `Production build path on PG18`, `D1 + D5 + staging acceptance on PG18`, `Failure paths actually fail`, `Schema reconciliation closes drift`, `Release gate (aggregate)`)
  - `Candidate migration rehearsal` — Run `48851669723`: **2 / 2 jobs PASS** (`D2`, `Exact candidate applies on disposable PG18`)
  - `POS / ERP - PRO verify` — Run `48851669409`: **2 / 2 jobs PASS** (`Schema, types, unit suite, build`, `Migrations and PostgreSQL suite`)
  - `Full no-database test suite` — Run `48851669588`: **PASS**
  - `Admin instruction integrity` — Run `48851669394`: **2 / 2 jobs PASS** (`instruction-integrity`, `programme-completeness`)
  - `Vercel` (PR #175 Preview only — never production): **PASS** (`dpl_714rNH8ftgZ3prPZ1ecqLePLBhfF`)

---

## 6. Remaining 4 `BLOCKED` Live-Production Credential-Only Actions (Platform Owner)

Only the Platform Owner (signing in with live owner-controlled test accounts on `https://jataaftercall.co.ke`) can execute the remaining 4 checks without creating unauthorized rows in live production `neondb`:

1. **`A-07` (Live Studio Canvas):** Sign in at `https://jataaftercall.co.ke/login` as Owner-A test account -> open `/dashboard/businesses/<testBizId>/canvas` -> save one synthetic draft edit (do not publish over live merchant copy) and confirm public `/b/<slug>` stays unchanged until published.
2. **`B-06` (Live Automation Workflows):** Open `/dashboard/erp/<testBizId>/workflows` -> confirm workflow list and editor load strictly scoped to `<testBizId>`.
3. **`C-06` (Live AI Owner Preview):** Open `/b/<testSlug>/ai?preview=true` -> confirm amber `PRIVATE PREVIEW` banner (never `LIVE` without entitlement) and submit one synthetic Ask My Bot prompt.
4. **`D-06` (Live Owner-A vs Owner-B Probe):** In a second browser profile signed in as Owner-B test account, verify `/api/studio/websites?businessId=<bizA>` and `/api/automation/workflows?businessId=<bizA>` return HTTP `403`.

---

## 7. Explicit Production Non-Modification & Preservation Confirmation

- **Production remained 100% unchanged:**
  - `main` HEAD remains `8528ee0b8ef1919df95cd355713076f75d8266ef`.
  - Production Vercel deployment remains `dpl_9rdmuo1x2cjoabVMyXXaCkMasRHX` (`READY` / `PROMOTED`, `alias: jataaftercall.co.ke`).
  - Rollback deployment `dpl_DwhqrM2eLnGy6S5zVGXg7QqSZhD9` remains intact.
  - `AUTOMATION_WORKER_ENABLED`, `AUTOMATION_WORKER_SECRET`, `AI_FRONTDESK_GRAPH`, `WHATSAPP_*`, and `TELNYX_*` remain unset; `crons: []`.
  - Zero production migrations, zero live customer transactions, zero external provider activations, zero merges to `main`.
  - Preserved artifacts verified intact: `docs/release/EVIDENCE-MANIFEST.sha256` (**69/69 PASS**), `PR157_FINAL_PRODUCTION_RELEASE_VERIFICATION.md`, `docs/agents/PR157-OWNER-ACCEPTANCE-WALKTHROUGH.md`, `docs/agents/OWNER_DECISIONS_AND_ACCEPTANCE.md`.

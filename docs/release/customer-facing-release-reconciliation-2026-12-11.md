# JATA AFTERCALL — Customer-Facing Release Reconciliation Report (2026-12-11)

**Prepared for:** Gitanya Kariuki (Platform Owner, JATA ATLAS / JATA AFTERCALL)  
**Working Branch:** `arena/6d09dfb0-jata-aftercall` (branched from `main@1ecd567600d329eef9c893c362d144f06fc42545`)  
**Production Release Guardrail:** **No production deployment has been executed.** Live production (`https://jataaftercall.co.ke`) remains untouched pending explicit Platform Owner release approval.  
**Telnyx Account Guardrail:** Existing **TAPNET Mission Control account (`gitanyakariuki@gmail.com`)** formally designated; **zero** duplicate accounts created, **zero** additional funding initiated, all **7 fail-closed controls** and the **USD 30.00 ceiling** in commit `dbf1fc5` preserved intact.

---

## 1. What Customers Can Currently See on Live Production (`https://jataaftercall.co.ke`)

Verified directly against live production (`prj_mXn1031amrZQo4gyaVumKS4FltjW`, active promoted deployment **`dpl_5Cx45zfZwFqaNvfsoJTPCpiJv9XZ`**, built from **`main@1ecd567600d329eef9c893c362d144f06fc42545`**) on `2026-12-11`:

| Live Production URL | Live HTTP / Behavior | What Customers Actually See Today |
|---|---|---|
| `https://jataaftercall.co.ke/` | `200 OK` | Classic JATA AFTERCALL landing page highlighting Business Pages + 4 fictional classic demos (`/b/nyumbani-kitchen`, `/b/marys-beauty-studio`, `/b/kamau-auto-care`, `/b/john-kamau-properties`). |
| `https://jataaftercall.co.ke/products` & `/pricing` | `200 OK` | Lists `Website Studio — KES 999 / 30 days` (`INTERACTIVE_BUSINESS`, active in server catalogue), but with legacy builder copy ("category-aware website built and previewed in the Website Studio canvas"). |
| `https://jataaftercall.co.ke/products/website-studio` | `200 OK` | Describes the retired legacy section/canvas Experience editor and links its demo button only to classic `/b/kamau-auto-care`. Zero live OpenPage preview or `/dashboard/studio` CTA. |
| `https://jataaftercall.co.ke/b/kamau-auto-care` & `/b/nyumbani-kitchen` | `200 OK` | Classic `BusinessPage` + `DemoShowcaseBand` (fictional classic demos, **not** OpenPage). |
| `https://jataaftercall.co.ke/dashboard/studio` | `307 -> /login` | Authenticated merchant studio currently runs the **legacy** `WebsiteStudio` / `StudioCanvas` / 5-tab Experience editor (`main@1ecd5676`) — **not** the vendored OpenPage clone. |
| `https://jataaftercall.co.ke/studio-preview` | `404` | Correctly returns `404` in production (retired preview path). |
| `https://jataaftercall.co.ke/products/website-studio/showcase` | `404` | Does not exist on `main@1ecd5676` yet; customers have no public way to experience an OpenPage website before signing up and paying. |
| `https://jataaftercall.co.ke/api/voice/readiness` | `200 OK` | Returns `state: "AWAITING_PROVIDER"`, `canReceiveCalls: false`, `canSell: false`, `publicNumber: "+254724317010"`. Webhook `POST /api/webhooks/telnyx/voice` fails closed with `401`. |

---

## 2. What Remains Invisible on Live Production — and Exact Root Causes

Forensic inspection of live production, Vercel deployments, GitHub PRs, Neon/Prisma migrations, and source code identified **one primary release blocker** and **seven concrete customer-facing implementation defects** inside the unmerged OpenPage draft branch (**PR #111**, `origin/arena/openpage-sole-studio-replacement` @ `30ca653b`):

### Primary Root Cause — Unmerged Draft PR & Missing Production Migration
1. **OpenPage clone was never merged to `main` or deployed to Vercel Production:** The entire vendored OpenPage clone (`vendor/openpage/src/**` pinned from `buildingopen/openpage@9818eb43`, 19 blocks + full drag-and-drop editor, `OpenPageEditor`, `OpenPagePublicSite`, `/api/studio/openpage/{document,native-generate,publish,rollback}`, `/b/[slug]/[...sitePath]`) existed only on unmerged draft **PR #111** (`30ca653b`). All 3 latest production Vercel deployments (`dpl_5Cx45zfZwFqaNvfsoJTPCpiJv9XZ`, `dpl_ANhAkfDfECY7EjC5as97CXWHJT5Q`, `dpl_HhA2bsY4DvBhYgr8k8gHiT2EBJQV`) were built from `main@1ecd5676`.
2. **Production `neondb` lacks OpenPage tables:** `neondb` currently has `74/74` migrations applied through `20261211000000_agent_verified_subscription_sales`; additive migration `20261130000000_openpage_native_document` (`OpenPageSiteDocument`, `OpenPageSiteRevision`, `OpenPageSitePublication`) has not yet been applied to production.

### Nine Customer-Facing & Compatibility Defects Inside PR #111 (All Fixed in This Branch)
1. **Critical Tailwind v4 CSS Compilation Defect (Found via Real Chromium Screenshot Inspection):** PR #111 put `@theme { --color-bg-0..5; --color-green; ... }` in standalone `app/openpage-editor.css` imported from `app/layout.tsx`, separate from `app/globals.css`'s `@import "tailwindcss"`. Tailwind CSS v4 compiles entry stylesheets independently, so **zero** `.bg-green`, `.bg-bg-2`, `.border-green`, or `.text-green` utilities were generated in the production CSS bundle — rendering primary CTA buttons, featured pricing badges, inputs, and cards invisible/unstyled on every public OpenPage site and editor canvas.
2. **Missing `@container` Context on Public OpenPage Root:** OpenPage blocks rely on Tailwind container-query breakpoints (`@sm:`, `@md:`, `@2xl:`), but `.openpage-public-root` lacked `container-type: inline-size` / `@container`, collapsing desktop navbars and multi-column grids into mobile 1-column layouts.
3. **No Clickable Multi-Page Navigation on Public Sites:** `OpenPagePublicSite` rendered only a single page's blocks without clickable links between pages in `config.pages`, leaving multi-page sites undiscoverable to visitors.
4. **Broken Draft Previews on Subpages, Unpublished Drafts, and `/dashboard/businesses/[id]/preview`:**
   - `app/dashboard/businesses/[id]/preview/page.tsx` redirected back whenever legacy `workspace.experience` was null, breaking preview for native OpenPage sites.
   - `lib/openpage/public-site.ts` blocked authorized owners from previewing `UNPUBLISHED` OpenPage drafts, and `app/b/[slug]/[...sitePath]/page.tsx` refused owner draft previews on nested subpaths.
5. **Missing Public URL, Live Save State & Re-Publish Flow in Editor Toolbar:** `CanvasToolbar` did not display or link to the business's `/b/<slug>` live/draft URL, lacked a live save-status readout, offered no `"Publish vN"` update action when editing an already-published site, routed `"Projects"` to `/dashboard` instead of `/dashboard/studio`, and `EditorEmptyState.startFromTemplate` overwrote `activeProjectId` with a random client ID (disconnecting server autosave).
6. **Dashboard & Legacy Navigation Friction:** `components/DashboardClient.tsx` routed `"Website Studio"` and `"Open studio"` to the overview page instead of directly to `/dashboard/businesses/[id]/studio`; `HeroImagePanel.tsx` and `StudioCopilot.tsx` still contained links to retired `/create`, `/sections`, `/theme`, `/design` routes; the unentitled studio lock card had no direct upgrade or live showcase CTA.
7. **Zero Unauthenticated Public Discovery / Live OpenPage Showcase:** Prospective customers visiting `/products` and `/products/website-studio` could not see or click through a live OpenPage website anywhere on the domain before registering and paying KES 999.
8. **Critical Legacy-Published Storefront 404 Regression (Caught by Real PG16 Owner Acceptance CI):** Both `generateMetadata` and `PublicBusinessPage` in `app/b/[slug]/page.tsx` previously returned `404` whenever `nativeSite?.status === "PUBLISHED"` even when no native OpenPage document existed (`publishedJson === null && publishedVersion === 0`), breaking existing merchants with published legacy Experience websites. Narrowed both guards to require an actual published OpenPage document (`publishedJson !== null || publishedVersion > 0`).
9. **Native OpenPage Unpublish Legacy-Fallback Regression (Caught by Real PG16/PG18 Studio Browser CI):** Unpublishing a native OpenPage overlay (`/api/studio/openpage/publish` with `action: "unpublish"`) intentionally kept any still-published legacy `BusinessExperience` marked `PUBLISHED` and `business.isPublished = true`, but `lib/experience/storefront.ts` passed the `UNPUBLISHED` `StudioWebsite` straight to `resolvePublicDocument`, blocking fallback to the still-published legacy Experience. Added an explicit scoped compatibility guard (`unpublishedOpenPageOverlay`) in `lib/experience/storefront.ts` while preserving 100% of `publication-state.ts` rules for non-OpenPage unpublish/suspension flows.

---

## 3. What Was Implemented and Verified (on `arena/6d09dfb0-jata-aftercall`)

All changes preserve **`main@1ecd5676`**, **`next@16.5.1`**, **`ws@8.23.1`**, MJENGO/Automation/FrontDesk/Lifecycle schemas, classic `/b/*` demo pages, `INTERACTIVE_BUSINESS` pricing (`KES 999 / 30 days`), and **Telnyx commit `dbf1fc5`** intact:

### A. Native OpenPage Clone Integration
- Ported vendored OpenPage (`vendor/openpage/src/**`, `buildingopen/openpage@9818eb43`, 19 composable blocks + full editor), `app/openpage-editor.css`, `OpenPageEditor`, `OpenPagePersistenceContext`, `OpenPageMediaField`, `OpenPagePublicSite`, `lib/openpage/public-site.ts`, `/api/studio/openpage/{document,native-generate,publish,rollback}`, `/b/[slug]` + `/b/[slug]/[...sitePath]`, `/dashboard/studio`, `/dashboard/businesses/[id]/studio`, `/dashboard/businesses/[id]/enquiries`, Prisma models (`OpenPageSiteDocument`, `OpenPageSiteRevision`, `OpenPageSitePublication`), additive migration `prisma/migrations/20261130000000_openpage_native_document/migration.sql`, and added the 6 required packages (`@dnd-kit/core`, `@dnd-kit/sortable`, `@dnd-kit/utilities`, `react-router-dom`, `zustand`, `immer`).
- Retired competing legacy editor components/routes (`WebsiteStudio`, `StudioCanvas`, `CreativeStudio`, `DesignPanel`, `SectionEditor`, `ThemeEditor`, `/studio-preview`, `/dev/website-studio-preview`) and repointed `HeroImagePanel.tsx` and `StudioCopilot.tsx` links cleanly to `/dashboard/businesses/[id]/studio`.

### B. Customer-Facing Visibility, CSS & UX Fixes
- **Tailwind v4 OpenPage Theme Fix (`app/globals.css`, `app/layout.tsx`, `app/openpage-editor.css`):** Imported `./openpage-editor.css` directly inside `app/globals.css` (zero new hex literals in `globals.css`) and added `container-type: inline-size` / `@container` on `.openpage-public-root`. Verified compiled production CSS includes `.bg-green`, `.bg-bg-2`, `.border-green`, `.text-green` and Chromium computed button style `rgb(232, 168, 56)` (amber accent) on `rgb(38, 32, 28)` cards.
- **Multi-Page Navigation & Authorized Draft Previews (`OpenPagePublicSite.tsx`, `lib/openpage/public-site.ts`, `app/b/[slug]/page.tsx`, `app/b/[slug]/[...sitePath]/page.tsx`, `app/dashboard/businesses/[id]/preview/page.tsx`):** Added theme-styled accessible multi-page navigation scoped to `basePath` preserving `?preview=draft` and `aria-current="page"`; enabled authorized owner draft preview on `DRAFT`, `UNPUBLISHED`, nested subpaths, and `/preview` while keeping anonymous, cross-tenant, and `SUSPENDED` requests strictly fail-closed (`404`).
- **Editor Toolbar & Autosave Fixes (`OpenPageEditor.tsx`, `OpenPagePersistenceContext.tsx`, `CanvasToolbar.tsx`, `EditorLayout.tsx`):** Wired `publicUrl` (`/b/<slug>`), added live save indicator (`Saving…` / `Unsaved` / `Saved vN`), direct `"View live"` / `"Draft URL"` link, `"Publish vN"` button for editing live sites, `"Projects"` -> `/dashboard/studio`, and kept `activeProjectId = websiteId` when selecting a template in `EditorEmptyState`.
- **Public Multi-Page Live OpenPage Showcase & Discovery (`lib/openpage/showcaseConfig.ts`, `app/products/website-studio/showcase/page.tsx`, `app/products/website-studio/showcase/[...pagePath]/page.tsx`, `app/products/[slug]/page.tsx`, `app/products/page.tsx`, `app/sitemap.ts`, `components/DashboardClient.tsx`, `app/dashboard/businesses/[id]/studio/page.tsx`):**
  - Added read-only, clearly labelled illustrative 3-page showcase (`/` Home, `/menu` Menu & Pricing, `/contact` Visit & FAQ; unknown subpaths `404`) rendered through the exact `OpenPagePublicSite` + `vendor/openpage` block engine with zero DB writes.
  - Updated `/products/website-studio`, `/products`, and `/sitemap.xml` with direct links to `/products/website-studio/showcase` and `/dashboard/studio`.
  - Wired Dashboard business cards (`"Website Studio"` / `"Open studio"`) directly to `/dashboard/businesses/[id]/studio` and added upgrade (`/dashboard/subscription?businessId=...`) + live showcase CTAs to the unentitled studio lock card.

### C. Telnyx Voice Reconciliation (`dbf1fc5`)
- Commit **`dbf1fc5770e1999964ef49f0bea1f8b14fa386e4`** remains intact in branch history with all 7 fail-closed outbound controls, tenant-scoped caller-ID anti-spoofing, redacted Voice `AuditEvent` logging, `.env.example`, and CI workflow (`.github/workflows/telnyx-voice-verify.yml`).
- Updated `docs/integrations/telnyx-voice-activation-dossier-2026-12-11.md` to formally record Platform Owner Gitanya Kariuki's designation of the existing **TAPNET Mission Control account (`gitanyakariuki@gmail.com`)** with no duplicate accounts, no additional funding, and the USD 30.00 ceiling preserved.
- Unsent Gmail draft **`r-8950814746827335343`** (thread `1a1fa0d406fb7af3`) remains unsent pending explicit Owner send authorization.

---

## 4. Verification Evidence (Tests, Migrations, Build, HTTP Matrix & Chromium Screenshots)

### A. Automated Test Suites
- **45/45 Vitest test files — 579/579 tests PASSED**, including:
  - OpenPage API, publication, isolation, rendering & visibility: `openpage-document-route.test.ts` (8), `openpage-native-publication.test.ts` (8), `openpage-customer-visibility.test.ts` (4), `openpage-render.test.tsx` (4), `prompt-to-website-journey-wiring.test.ts` (7).
  - Architecture, security & design contracts: `repair-guards.test.ts` (18 — all 75 migrations verified additive, zero destructive SQL), `storefront-motion-inheritance.test.ts` (21), `design-system.test.ts` (21), `pwa-marketing.test.ts` (14), `public-product-discoverability.test.ts` (17), `website-studio-tenant-policy.test.ts` (5), `website-studio-plan-entitlements.test.ts` (3), `dashboard-ux.test.ts` (9).
  - All Telnyx Voice suites preserved & passing: `voice-caller-id.test.ts` (8), `voice-outbound.test.ts` (7), `voice-audit.test.ts` (3), `voice-lifecycle-metering.test.ts` (28), `voice-media-server.test.ts` (12), `voice-handoff-speech.test.ts` (16), `voice-call-control.test.ts` (12), `voice-call-events.test.ts` (13), `voice-audio-vad.test.ts` (13), `voice-llm.test.ts` (4), `telnyx-voice-webhook-route.test.ts` (7), `telnyx-voice-readiness.test.ts` (5), `telnyx-webhook-signature.test.ts` (4).

### B. Real PostgreSQL 16 Migration Rehearsal (`@electric-sql/pglite`)
- Executed **all 75 SQL migrations** (`prisma/migrations/*`) sequentially from scratch on real PostgreSQL 16 WASM: **`PGLITE_ALL_75_MIGRATIONS_PASSED`**.
- Verified creation of `OpenPageSiteDocument`, `OpenPageSiteRevision`, and `OpenPageSitePublication` alongside `StudioWebsite` and all 3 cascading foreign keys (`OpenPageSiteDocument_websiteId_fkey`, `OpenPageSiteRevision_websiteId_fkey`, `OpenPageSitePublication_websiteId_fkey`).

### C. Production Webpack Build & Direct HTTP Verification Matrix (`next start`, port `3199`)
- `next build --webpack` compiled cleanly (`✓ Compiled successfully`, `66/66` static pages generated; zero TypeScript errors across all application, OpenPage, and Telnyx source files).
- **15/15 direct HTTP checks PASSED** against the running production Next.js server:
  - `GET /products/website-studio` -> `200` (links to `/products/website-studio/showcase` and `/dashboard/studio`)
  - `GET /products/website-studio/showcase` -> `200` (`data-openpage-public="true"`, `data-openpage-page-nav="true"`, `data-openpage-showcase-banner="true"`)
  - `GET /products/website-studio/showcase/menu` -> `200` (`KES 1,250`, `KES 6,500`, `KES 24,000`)
  - `GET /products/website-studio/showcase/contact` -> `200` (FAQ accordion + sample enquiry block)
  - `GET /products/website-studio/showcase/nonexistent-subpage` -> `404`
  - `GET /studio-preview` -> `404` & `GET /dev/website-studio-preview` -> `404`
  - `GET /dashboard/studio` -> `307` redirect to `/login`
  - `GET /api/studio/openpage/document?websiteId=unauth-probe` -> `401`
  - `POST /api/studio/openpage/publish` & `/rollback` -> `401`
  - `POST /api/voice/outbound` & `/api/webhooks/telnyx/voice` -> `401`
  - `GET /api/voice/readiness` -> `200` (`AWAITING_PROVIDER`, `canSell: false`)
  - `GET /sitemap.xml` -> `200` (includes `/products/website-studio/showcase`)

### D. Real Headless Chromium (`Chromium 158.0.8127.0`) Browser Journey & Visual Screenshots
Verified with **0 local console errors**, **0 uncaught page errors**, **0 failed local HTTP requests**, **0 horizontal overflow** (desktop `1440x900` & mobile `390x844`), real click navigation (`Product Page -> Showcase Home -> Menu & Pricing -> Visit & FAQ` with `aria-current="page"`), and verified computed styles (`btnBg: rgb(232, 168, 56)`, `btnColor: rgb(0, 0, 0)`, `cardBg: rgb(38, 32, 28)`):

- `docs/verification/openpage-reconciliation-2026-12-11/01-product-website-studio-desktop.png`
- `docs/verification/openpage-reconciliation-2026-12-11/02-openpage-showcase-home-desktop.png`
- `docs/verification/openpage-reconciliation-2026-12-11/03-openpage-showcase-menu-desktop.png`
- `docs/verification/openpage-reconciliation-2026-12-11/04-openpage-showcase-contact-desktop.png`
- `docs/verification/openpage-reconciliation-2026-12-11/05-openpage-showcase-home-mobile.png`

### E. Full GitHub Actions CI & Vercel Preview Verification (Draft PR #176, Commit `a9869ff`)
All **24 / 24 executed GitHub Actions CI and Vercel Preview checks PASSED** on **Draft PR #176** (`https://github.com/POWERBot-1/Jata-Aftercall/pull/176`, commit `a9869ff22b15cafcafd887405bbcf014448a4199`, `Read-only smoke` skipped by workflow trigger):

| CI Check / Gate | Result | Verified Evidence |
|---|---|---|
| `Journey against a real database` | **PASS** (12m32s) | **474 / 474** test files (**5,423 / 5,423** tests), **17 / 17** E2E, **578 / 578** authenticated Studio browser checks, **15 / 15** M418 hydration samples (`M418 GATE PASS`), `0` npm audit findings, **75 / 75** migrations on real PostgreSQL |
| `Prisma, tenant tests, typecheck and production build` (`website-studio-2-0.yml`) | **PASS** (7m29s) | Real `prisma generate` (214 models, Prisma 5.22.0), strict `tsc`, tenant tests, production `next build`, full `studio-authenticated.check.mjs` |
| `Authenticated owner acceptance & Owner-A/Owner-B isolation (PG16 + Chromium)` | **PASS** (3m13s) | **109 / 109 PASS** (0 failed), 10 authenticated screenshots captured |
| `Live production read-only HTTP & public Chromium probe` | **PASS** (1m38s) | **42 / 42 HTTP PASS** against untouched `https://jataaftercall.co.ke` |
| `Static (install, generate, lint, typecheck, audit)` + `Release gate (aggregate)` | **PASS** | **69 / 69** `docs/release/EVIDENCE-MANIFEST.sha256` verified, lint + typecheck + audit clean |
| `Migrations + schema on PostgreSQL 18`, `Production build path on PG18`, `Exact candidate applies on disposable PG18`, `Schema reconciliation proposal closes the drift`, `D1 + D5 + staging`, `D2`, `Failure paths actually fail`, `Migrations and PostgreSQL suite` | **PASS** | All PostgreSQL 18 rehearsal, drift, CAS, rollback, and migration-target gates green |
| `Voice readiness, webhook, pipeline and media worker tests` (`telnyx-voice-verify.yml`) | **PASS** (1m12s) | All Telnyx Voice hardening & fail-closed checks green |
| `Real-Chrome six-viewport capture on a disposable database` & `capture` | **PASS** | Real Chromium viewport captures passed end-to-end |
| `Vercel` Preview Deployment | **PASS (READY)** | Preview URL: `https://jata-aftercall-git-arena-6d09dfb0-jata-aftercall-powerbot-1.vercel.app` |

---

## 5. Exact Production Commit, Deployment & Branch State

| Environment / Artifact | Identifier | Status |
|---|---|---|
| **Live Production (`https://jataaftercall.co.ke`)** | `main@1ecd567600d329eef9c893c362d144f06fc42545` -> Vercel **`dpl_5Cx45zfZwFqaNvfsoJTPCpiJv9XZ`** | `READY` / `PROMOTED` (untouched; **does NOT yet contain OpenPage or Telnyx hardening**) |
| **Telnyx Hardening Commit (on working branch)** | `dbf1fc5770e1999964ef49f0bea1f8b14fa386e4` | Preserved intact on `arena/6d09dfb0-jata-aftercall` |
| **Superseded Draft OpenPage PR** | PR #111 (`origin/arena/openpage-sole-studio-replacement` @ `30ca653b`) | Superseded by reconciled integration on **Draft PR #176** (`arena/6d09dfb0-jata-aftercall`, includes all 9 fixes + `main@1ecd5676` + `dbf1fc5`) |
| **Reconciled Release Candidate Draft PR** | **Draft PR #176** (`https://github.com/POWERBot-1/Jata-Aftercall/pull/176`) on `arena/6d09dfb0-jata-aftercall` (verified green at `a9869ff`) | **DRAFT (unmerged)** — **24 / 24** executed CI checks + Vercel Preview **PASS**, awaiting explicit Platform Owner release approval |

---

## 6. Remaining Blockers Before Customer Visibility on `https://jataaftercall.co.ke`

### OpenPage Website Studio Production Go-Live Blockers
1. **Platform Owner Explicit Release Approval Required:** Per standing directive, production deployment is strictly gated on explicit Owner sign-off. **Draft PR #176** remains in `DRAFT` status and has **not** been merged; live `https://jataaftercall.co.ke` continues serving `main@1ecd5676` (`dpl_5Cx45zfZwFqaNvfsoJTPCpiJv9XZ`).
2. **Production Migration Application (`20261130000000_openpage_native_document`):** Upon Owner approval to merge Draft PR #176 to `main`, `scripts/build.sh` / `prisma migrate deploy` applies additive migration `20261130000000_openpage_native_document` (`3` new OpenPage tables linked to `StudioWebsite`, zero changes to existing merchant records) against production `neondb` and promotes the Vercel Production build.

### Telnyx Voice Production Activation Blockers (Separate Track — Unchanged)
1. **Owner Mission Control Portal Verification (TAPNET account `gitanyakariuki@gmail.com`):** Confirm existing credit balance / payment method on file (within USD 30.00 ceiling; no duplicate accounts, no additional funding).
2. **Kenya DID KYC Submission & Provisioning:** Owner visual confirmation of exact street/building number and Proof of Address (`599422.pdf` / `LOOP CONFIRMATION LETTER.pdf`), submission to Telnyx, and provisioning of the Kenyan inbound DID + Call Control Application + webhook signing key.
3. **Vercel Environment Variables & Live Handset Verification:** Provision `TELNYX_*` / `VOICE_*` env vars in Vercel and execute live inbound/outbound handset tests on `+254724317010` before flipping `canSell` / customer billing.

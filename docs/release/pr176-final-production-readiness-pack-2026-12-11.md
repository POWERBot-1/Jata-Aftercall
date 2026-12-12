# JATA AFTERCALL — Final Preview Qualification to Production Release Readiness Package (Draft PR #176)

**Platform Owner:** GITANYA KARIUKI  
**Repository:** `POWERBot-1/Jata-Aftercall`  
**Pull Request:** Draft PR #176 (`https://github.com/POWERBot-1/Jata-Aftercall/pull/176`)  
**Branch:** `arena/6d09dfb0-jata-aftercall`  
**Qualified HEAD:** `08aead007316d3fb38c484ca6ddb2c133279f9bd` (`08aead0`)  
**Production Baseline (UNTOUCHED):** `main@1ecd567600d329eef9c893c362d144f06fc42545` — Vercel Production `dpl_5Cx45zfZwFqaNvfsoJTPCpiJv9XZ` (`https://jataaftercall.co.ke`, `readySubstate: PROMOTED`, 74/74 migrations)  
**Verified UTC:** `2026-12-12T00:30Z`

---

## 1. Executive Gate Status Matrix (`O-1` through `O-7`)

Strict truth rule applied: every item is reported as **`PASS`**, **`FAIL`**, **`BLOCKED`**, or **`NOT TESTED`** based exclusively on executed, verifiable evidence. Stateless GET probes and local/CI tests are never conflated with live authenticated `*.vercel.app` Preview qualification.

| Workstream | Sub-Gate / Deliverable | Status | Exact Observed Evidence & Boundary |
| --- | --- | --- | --- |
| **O-1** | **Isolated Neon Preview (`preview-pr176-6d09dfb0` / `jata_preview_pr176`)** | **BLOCKED (Owner Neon Console Action)** | `neon` connector is `unsupported` in Arena; `neonctl`/`psql` absent; `api.neon.tech` blocked by sandbox egress; zero Neon-Vercel integration attached (`configurationId: null`, `webhooks: []`). Production Neon (`damp-forest-92941163`, `production` `br-cold-snow-ax606swa`, fingerprint `3439ca4ed940f77fde4d30f94a8873dc02ccf3daa1baec900804857450f3e8d5`) preserved untouched. All 4 fail-closed client guards (A–D) **plus** new G2 copied-customer-data protection guard (`current_database() !== 'neondb'` & pre-seed `User`/`Business` count = 0 fail-closed) verified **PASS**. |
| **O-2** | **Vercel Preview Env Configuration (5/7 Completed; 2/7 Neon-Dependent Remaining)** | **PARTIAL / BLOCKED ON O-1** | **EXECUTED via Vercel API (`prj_mXn1031amrZQo4gyaVumKS4FltjW`, strictly `target: ["preview"]`, `git_branch: "arena/6d09dfb0-jata-aftercall"`):**<br>• `PUBLIC_BASE_URL` (`5mRgXrcPCIF0zYjB`, plain)<br>• `NEXTAUTH_URL` (`7nBhKUMKQVALKqAS`, plain)<br>• `AI_FRONTDESK_GRAPH=true` (`dMdbJLbo16FNJS3D`, plain)<br>• `AUTH_SECRET` (`RswePmwWCji5Ho5y`, sensitive, fresh 256-bit Preview-only CSPRNG)<br>• `NEXTAUTH_SECRET` (`wyxlrECjIpszFMdT`, sensitive, matching fresh 256-bit secret)<br>**BLOCKED ON O-1:** `DATABASE_URL` & `DIRECT_URL` (overrides unscoped `eaI4pKZWVrlgNFhX`) + manual cache-disabled Redeploy of `dpl_ExvxHoPERjH4cDPPDnVSoujzoerS` (`08aead0`). |
| **O-3** | **Live Authenticated Preview Qualification (`G1`–`G8` on `*.vercel.app`)** | **BLOCKED (Depends on O-1, O-2 & Windows Runner)** | Live Preview `dpl_ExvxHoPERjH4cDPPDnVSoujzoerS` `GET /health` currently reports `{"status":"degraded","db":"unconfigured"}` because `DATABASE_URL` awaits O-1/O-2; sandbox container egress also blocks `*.vercel.app`. Updated Windows harness (`scripts/verify/pr176-preview-qualification.ts` + `run-pr176-preview-qualification.ps1`) verified with `npx tsc --noEmit` (0 errors) and aligned verbatim to G1–G8 (incl. O-1 copied-data guard, O-7 `/api/voice/readiness` check, G5 EN/SW/memory/follow-ups/handoff/improvements, G7 desktop 1440×900, G8 mobile 390×844). |
| **O-4** | **Release Evidence Preservation & Artifact Inventory** | **PASS** | Zero tracked files modified (`git diff` = 0 lines); all 23 untracked release/verification files inventoried below with exact byte sizes, SHA-256 prefixes, secret-hygiene verification, and explicit *Commit to PR #176* vs *Keep Separate* classification. Zero commits/pushes executed. |
| **O-5** | **Final GitHub Qualification (`08aead0`)** | **PASS (Pre-Preview Checks); HELD DRAFT UNTIL O-3 PASSES** | Exact HEAD `08aead007316d3fb38c484ca6ddb2c133279f9bd`, base `main@1ecd5676`, `MERGEABLE / CLEAN`, 0 unresolved review threads, active ruleset `main-protection` (`27068303`), **23/24** check runs `success` (incl. required `Migration target guard` `150369144630`) + **1 expected `skipped`** (`Read-only smoke`, Production-only) + `Vercel` commit status `success`. PR #176 remains strictly **Draft** until live Preview G1–G8 pass. |
| **O-6** | **Production Release Preparation (Prepared Only — NOT Executed)** | **PASS (Prepared & Verified)** | Complete merge plan, exact `74 → 76` additive DDL & PostgreSQL lock analysis, full 19-variable Production env-var verification (flagging `AI_FRONTDESK_GRAPH` unset/fail-closed decision), Vercel deployment plan, Neon backup/PITR verification (`docs/NEON-RECOVERY-READINESS.md`), quantitative **< 60-second rollback plan** (~35–50s evidence-backed), post-deployment acceptance checks, and customer-facing confirmation prepared below. Zero production changes executed. |
| **O-7** | **External Providers (Telnyx, WhatsApp, SMS)** | **PASS (Fail-Closed Hardening Preserved)** | Live production `GET /api/voice/readiness` verified verbatim: `{"state":"AWAITING_PROVIDER","canReceiveCalls":false,"canSell":false,"publicNumber":"+254724317010"}`. TAPNET account (`gitanyakariuki@gmail.com`) preserved; Gmail draft `r-8950814746827335343` (`quinn@telnyx.com`) confirmed **unsent**; WhatsApp & SMS adapters fail closed `503 PROVIDER_UNCONFIGURED`; zero funding, activations, accounts, or charges initiated. |

---

## 2. O-1 & O-2 Exact Remaining Owner Steps (Reduced from 7 Env Vars to 2)

Because **5 of 7** branch-scoped Vercel Preview env vars (`PUBLIC_BASE_URL`, `NEXTAUTH_URL`, `AI_FRONTDESK_GRAPH`, `AUTH_SECRET`, `NEXTAUTH_SECRET`) are **already created and verified** on `prj_mXn1031amrZQo4gyaVumKS4FltjW` for branch `arena/6d09dfb0-jata-aftercall`, only the following Neon-bound actions remain:

### Step A — Neon Console (O-1, ~2 minutes)
1. Open **Neon Console → project `damp-forest-92941163`** (`jata-aftercall`).
2. Create child branch **`preview-pr176-6d09dfb0`** from `production` (`br-cold-snow-ax606swa`). Select **Schema-only branch** if offered; otherwise create a standard branch and protect copied production customer data per item 4 below.
3. Inside **`preview-pr176-6d09dfb0`**, create empty database **`jata_preview_pr176`**.
4. **Copied Customer Data Protection (O-1 Item 6):** While strictly verifying the branch header says **`preview-pr176-6d09dfb0`** (NEVER `production`), confirm `jata_preview_pr176` is empty (0 customer rows) and drop or revoke access to the copied `neondb` database on branch `preview-pr176-6d09dfb0`.
5. Copy the **Pooled** (`-pooler`) URL (`DATABASE_URL`) and **Direct / Unpooled** URL (`DIRECT_URL`) for `preview-pr176-6d09dfb0` / `jata_preview_pr176`.

### Step B — Vercel Dashboard (O-2, ~2 minutes)
1. Open **Vercel → `jata-aftercall` (`prj_mXn1031amrZQo4gyaVumKS4FltjW`) → Settings → Environment Variables**.
2. Confirm the 5 already-bound variables for **`Preview (arena/6d09dfb0-jata-aftercall)`**:
   - `PUBLIC_BASE_URL` (`5mRgXrcPCIF0zYjB`), `NEXTAUTH_URL` (`7nBhKUMKQVALKqAS`), `AI_FRONTDESK_GRAPH` (`dMdbJLbo16FNJS3D`), `AUTH_SECRET` (`RswePmwWCji5Ho5y`), `NEXTAUTH_SECRET` (`wyxlrECjIpszFMdT`).
3. Add **ONLY the 2 remaining Sensitive variables**, both scoped strictly to **Environment = `Preview`**, **Git Branch = `arena/6d09dfb0-jata-aftercall`**:
   - `DATABASE_URL` = Pooled `-pooler` URL for `jata_preview_pr176`
   - `DIRECT_URL` = Unpooled Direct URL for `jata_preview_pr176` *(overrides existing unscoped Preview `DIRECT_URL` `eaI4pKZWVrlgNFhX`)*
4. Open **Deployments → `dpl_ExvxHoPERjH4cDPPDnVSoujzoerS`** (`08aead007316d3fb38c484ca6ddb2c133279f9bd`) → **⋯ → Redeploy** with **Use existing Build Cache UNCHECKED** *(manual redeploy required because `commandForIgnoringBuildStep` skips automatic Preview builds on push)*.
5. Confirm build logs show: exact SHA `08aead0`, `[direct-url] OK (OK_DIRECT_URL_READY)`, `[migration-guard] OK_PREVIEW`, 76 migrations applied cleanly, and `READY`.

### Step C — Windows Live 8-Gate Preview Execution (O-3, ~4 minutes)
On your Windows workstation (checkout at exact commit `08aead007316d3fb38c484ca6ddb2c133279f9bd`):
```powershell
.\scripts\verify\run-pr176-preview-qualification.ps1
```
All 8 gates execute fail-closed against live `https://jata-aftercall-git-arena-6d09dfb0-jata-aftercall-powerbot-1.vercel.app` and write sanitized reports + screenshots to `docs\verification\pr176-live-preview-<timestamp>\`:
- **G1:** Live `/health` (`200 status=ok, db=up`), `/api/voice/readiness` (`200 AWAITING_PROVIDER`), `/sitemap.xml` (`200`).
- **G2:** `current_database() !== 'neondb'`, pre-seed copied-customer-data protection guard (`users=0, businesses=0`), exact `76/76` migrations, 8 new tables.
- **G3:** Auth deny (`401`) + valid login (`200`) + `/dashboard`.
- **G4:** OpenPage save v1, private draft preview (owner 200 / anon 404), publish v1, live `/b/<slug>` & `/menu`, save/publish v2, rollback v2 → v1 restored live.
- **G5:** AI Front Desk English/Kiswahili grounded replies, inline phone memory, follow-up scheduling, human handoff takeover/mute/reply/return, 5 locked `HIGH_RISK` tools, `frozen-v1` 100/100 improvement evaluation/approval/rollback.
- **G6:** Cross-tenant isolation (Owner B `403`/`404` on all 6 Owner A APIs) + KES 149 / 499 / 999 / 3,999 entitlements.
- **G7:** Desktop (`1440×900`) browser verification (≥8 desktop PNGs, 0 console/page/5xx errors).
- **G8:** Mobile (`390×844`) browser verification (≥4 mobile PNGs, 0px horizontal overflow, 0 console/page/5xx errors).

---

## 3. O-4 — Release Evidence Preservation & Commit-vs-Keep-Separate Inventory

Zero tracked files were modified (`git diff` = 0 lines). All untracked workspace artifacts are preserved intact and scanned for secret hygiene (**0 credentials, tokens, or connection strings found**). **No commit or push has been created** pending separate Platform Owner approval.

| Artifact Path | Size (Bytes) | SHA-256 (16-char) | Recommended Disposition | Rationale |
| --- | ---: | --- | --- | --- |
| `scripts/verify/pr176-preview-qualification.ts` | 51,931 | `8e167dba9d664b81` | **Commit to `arena/6d09dfb0-jata-aftercall` (with owner approval)** | Reusable, fail-closed 8-gate Preview qualification harness (0 `server-only` imports, 0 `tsc` errors, 5 fail-closed guards). |
| `scripts/verify/run-pr176-preview-qualification.ps1` | 10,461 | `e4104725c926fd09` | **Commit to `arena/6d09dfb0-jata-aftercall` (with owner approval)** | Reusable Windows operator runner with SecureString prompting, CSPRNG secret generator, and automatic env cleanup. |
| `docs/release/pr176-preview-qualification-runbook-2026-12-11.md` | ~16,400 | *(updated)* | **Commit to `arena/6d09dfb0-jata-aftercall` (with owner approval)** | Auditable Neon + Vercel + Windows Preview qualification runbook. |
| `docs/release/consolidated-customer-facing-release-report-2026-12-11.md` | 22,582 | `c51da49e377b75df` | **Commit after updating with live O-3 G1–G8 results** | Consolidated 3-workstream customer-facing release qualification record. |
| `docs/release/full-spectrum-release-package-pr176-2026-12-11.md` | 41,606 | `b3e63759229263e6` | **Commit after updating with live O-3 G1–G8 results** | Channel 0–9 master release qualification & recovery ledger. |
| `docs/release/pr176-final-production-readiness-pack-2026-12-11.md` | *(this file)* | *(final)* | **Commit after updating with live O-3 G1–G8 results** | Executive O-1..O-7 production release readiness, migration, backup & <60s rollback pack. |
| `docs/verification/release-qualification-2026-12-11/qualification-manifest.json` | 2,218 | `82d56cbc8a763904` | **Commit to `arena/6d09dfb0-jata-aftercall` (lightweight JSON)** | Machine-readable Chromium 158 local qualification manifest (2.2 KB). |
| `docs/verification/release-qualification-2026-12-11/*.png` (16 screenshots) | 2,387,457 total | `d81b8e96..1c410ecc` | **Keep separate (PR attachment / Drive / GitHub Release archive)** | 2.39 MB of binary PNG screenshots; keeping binaries out of Git keeps repo history lean while preserving verifiable visual proof in PR #176 / external evidence store. |
| *(Future)* `docs/verification/pr176-live-preview-<ts>/` (from O-3 run) | TBD | TBD | **Commit Markdown/JSON summary; attach PNGs to PR #176** | Captures live `*.vercel.app` G1–G8 pass proof without bloating Git with binary PNGs. |

---

## 4. O-6 — Production Release Preparation Pack *(Prepared Only — DO NOT EXECUTE Without Explicit Owner Approval)*

### 4.1 Merge Plan (PR #176 → `main`)
1. **Pre-condition:** O-1, O-2, and O-3 live Preview Gates **G1–G8 = PASS** with saved report + screenshots.
2. **Pre-condition:** Platform Owner approves commit disposition (O-4): either merge verified code commit `08aead007316d3fb38c484ca6ddb2c133279f9bd` directly, or commit/push approved release docs/scripts and verify all 23 active GitHub Actions checks + `Migration target guard` remain `success`.
3. **Transition PR #176 Draft → Ready for Review** (only after G1–G8 PASS and explicit owner approval).
4. **Verify GitHub Merge Readiness:** Confirm `mergeable: MERGEABLE`, `mergeStateStatus: CLEAN`, 0 unresolved review threads, and active ruleset `main-protection` (`27068303`) satisfied (`Migration target guard` = `success`).
5. **Merge PR #176 into `main`** using standard merge commit (preserving complete 8-commit audit trail `dbf1fc5..08aead0`).

### 4.2 Exact Production Migration Plan (`74 → 76`) & PostgreSQL Lock Analysis
Production currently holds **74** applied Prisma migrations (`main@1ecd5676`). Merging PR #176 applies exactly **2 strictly additive migrations** via `scripts/build.sh` → `scripts/migrate.sh`:

1. **`20261130000000_openpage_native_document/migration.sql`**
   - **DDL:** `CREATE TABLE` for `OpenPageSiteDocument`, `OpenPageSiteRevision`, `OpenPageSitePublication` + 6 indexes (`CREATE UNIQUE INDEX` / `CREATE INDEX`) + 3 `ALTER TABLE <new_table> ADD CONSTRAINT ... FOREIGN KEY` referencing `"StudioWebsite"("id")`.
   - **Lock & Zero-Downtime Impact:** Zero locks on existing rows, zero table rewrites, zero column drops/alterations on any existing table. Brief metadata-only `SHARE ROW EXCLUSIVE` on `"StudioWebsite"` during FK constraint registration on empty brand-new tables (< 50 ms typical).
2. **`20261211120000_ai_front_desk_employee/migration.sql`**
   - **DDL:** `CREATE TABLE` for `FrontDeskConversation`, `FrontDeskMessage`, `FrontDeskCustomerMemory`, `FrontDeskFollowUpTask`, `FrontDeskKnowledgeProposal` + 12 indexes + 6 `ALTER TABLE <new_table> ADD CONSTRAINT ... FOREIGN KEY` referencing `"Business"("id")` / `"FrontDeskConversation"("id")`.
   - **Lock & Zero-Downtime Impact:** Zero destructive DDL, zero existing-table alterations, zero row locks on production business/payment/order tables. Brief metadata-only FK validation on empty brand-new tables (< 100 ms typical).
3. **Fail-Closed Guard Execution During Build:**
   - `scripts/lib/direct-url-guard.mjs` confirms Production `DIRECT_URL` (`uy2ggW8sr9TVYRpD`) is unpooled (`OK_DIRECT_URL_READY`).
   - `scripts/lib/migration-target-guard.mjs` verifies Production `DATABASE_URL` (`RM2H9BE1YwcqXx2w`) SHA-256 matches enrolled fingerprint `3439ca4ed940f77fde4d30f94a8873dc02ccf3daa1baec900804857450f3e8d5` (`OK_ENROLLED_PRODUCTION`).
   - `npx prisma migrate deploy` executes migrations 75 and 76 atomically before `prisma generate` and `next build --webpack`.

### 4.3 Production Environment-Variable Verification (`prj_mXn1031amrZQo4gyaVumKS4FltjW`)
Verified read-only from live Vercel project metadata (zero secret values decrypted or printed):

| Category | Verified Production Variables Present (`target` includes `"production"`) | Status / Action Needed |
| --- | --- | --- |
| **Database & Migration** | `DATABASE_URL` (`RM2H9BE1YwcqXx2w`), `DIRECT_URL` (`uy2ggW8sr9TVYRpD`) | **VERIFIED PRESENT** (strictly `["production"]`) |
| **Authentication & Origin** | `AUTH_SECRET` (`X6JFCAsSRLL8fjQx`), `NEXTAUTH_SECRET` (`TT5WdxUR4F7UHugp`), `PUBLIC_BASE_URL` (`X3nOcTcINTpkw0G5`), `NEXTAUTH_URL` (`XO2380dsfterHNjD`), `ADMIN_EMAILS` (`y5zDYtg1Cd3iTtDZ`), `CLIENT_KEY` (`aZa1conp9FzmTVtb`) | **VERIFIED PRESENT** |
| **Payments (M-Pesa & Paystack)** | `MPESA_CONSUMER_KEY`, `MPESA_CONSUMER_SECRET`, `MPESA_SHORTCODE`, `MPESA_CALLBACK_TOKEN`, `MPESA_ENV` (all strictly `["production"]`); `PAYSTACK_MERCHANT_ID`, `PAYSTACK_SECRET_KEY`, `PAYSTACK_PUBLIC_KEY` | **VERIFIED PRESENT** (zero changes needed) |
| **Media Storage (Cloudflare R2)** | `R2_ACCOUNT_ID` (`aea52a77ef8060a67efd1a7429b19cdf`), `R2_BUCKET` (`jata-media-production`), `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_PUBLIC_BASE_URL` (all strictly `["production"]`) | **VERIFIED PRESENT** (isolated from `jata-media-preview`) |
| **Feature Flags** | `ERP_PRO_ENABLED` (`7z5txyN858wsKtB5`), `NODE_ENV` (`4jppRmDZONpCo1h5`) | **VERIFIED PRESENT** |
| **AI Front Desk Graph Engine Flag (`AI_FRONTDESK_GRAPH`)** | **CURRENTLY UNSET IN PRODUCTION** (`app/api/ai/chat/route.ts` defaults to `false` — deterministic fallback mode) | **EXPLICIT OWNER DECISION REQUIRED AT GO-LIVE:** Keep unset initially for conservative rollout (deterministic engine active, zero graph risk), OR explicitly set `AI_FRONTDESK_GRAPH=true` in Production upon separate approval to activate LangGraph multi-turn orchestration live. |
| **External Carriers (Telnyx / WhatsApp / SMS)** | `TELNYX_*`, `VOICE_*`, `META_WHATSAPP_*`, `FRONTDESK_WHATSAPP_*`, `FRONTDESK_SMS_*` — **ABSENT** | **VERIFIED FAIL-CLOSED** (`AWAITING_PROVIDER` / `503 PROVIDER_UNCONFIGURED`, zero charges/activations) |

### 4.4 Vercel Production Deployment Plan
- **Trigger:** Merging PR #176 into `main` triggers automatic Vercel Production build (`commandForIgnoringBuildStep` evaluates `VERCEL_ENV == "production"` → exits `1` → build runs).
- **Expected Build Duration:** **~85–115 seconds** (benchmarked directly against `dpl_5Cx45zfZwFqaNvfsoJTPCpiJv9XZ` `timeToReady: 84.54s` and `dpl_ExvxHoPERjH4cDPPDnVSoujzoerS` `timeToReady: 108.37s`, both on 2-core / 8 GB `iad1` build machine, Node `26.x`).
- **Build Gate Verification:** Inspect Vercel build logs for `OK_DIRECT_URL_READY`, `OK_ENROLLED_PRODUCTION`, 2 migrations applied, `Generated Prisma Client (v5.22.0)`, clean `next build --webpack`, and automatic promotion of aliases `jataaftercall.co.ke`, `www.jataaftercall.co.ke`, `jata-aftercall.vercel.app`.
- **Automatic Post-Deploy Smoke:** GitHub Actions `.github/workflows/production-smoke.yml` (`Read-only smoke`) automatically fires on `deployment_status: Production / success` and validates `/`, `/health` (`db: up`), and storefront availability.

### 4.5 Database Backup & Recovery Verification
Reconciled directly against `docs/NEON-RECOVERY-READINESS.md` and CI Run `48894437182`:
- **Neon Plan & PITR Window:** Root branch `production` (`br-cold-snow-ax606swa`) has a verified **6-hour Instant Restore (PITR)** window on Neon Free plan (R1/R4 verified in `docs/NEON-RECOVERY-READINESS.md`).
- **Pre-Deploy Owner Verification (~2 min before merge):**
  1. Open Neon Console → `damp-forest-92941163` → branch `production` → **Backup & Restore**.
  2. Record earliest & latest selectable PITR timestamps and capture the exact pre-merge UTC timestamp.
  3. **Recommended safeguard:** Create 1 manual Neon snapshot (labeled `pre-pr176-2026-12-11`; worst-case storage ~45.73 MB ≈ `$0.0041/month` list rate, `$0.00` current Free-plan base) — remember per `docs/NEON-RECOVERY-READINESS.md` §3 that a Neon PITR restore is whole-branch and only needed for *data* corruption, NOT for additive schema migrations.
- **Automated Rollback Gate Proof:** GitHub Actions job `D1 (trigger CAS) + D5 (rollback gate) + staging acceptance on PostgreSQL 18` (`150369144229`) passed `D5 — Disposable Level-3 rollback command gate (real CLI on PostgreSQL 18)` on exact candidate `08aead0`.

### 4.6 Quantitative < 60-Second Rollback Plan (Evidence-Backed)
**Target RTO:** **< 60 seconds** (estimated actual: **35–50 seconds**).

| Elapsed Time | Exact Step | Supporting Quantitative Evidence |
| --- | --- | --- |
| **T+0s – T+15s** | Open Vercel Dashboard → `jata-aftercall` → **Deployments** → locate known-good immutable Production deployment **`dpl_5Cx45zfZwFqaNvfsoJTPCpiJv9XZ`** (`main@1ecd567600d329eef9c893c362d144f06fc42545`). | `dpl_5Cx45zfZwFqaNvfsoJTPCpiJv9XZ` is already built, `READY`, retained under project's 30-day / 10-deployment retention policy, and carries all compiled Node Lambdas + static assets (`0s` rebuild time). |
| **T+15s – T+25s** | Click **⋯ → Instant Rollback** and confirm promotion. | Vercel Instant Rollback atomically re-points production edge aliases (`jataaftercall.co.ke`, `www.jataaftercall.co.ke`, `jata-aftercall.vercel.app`) without running `npm install`, `prisma generate`, or `next build`. |
| **T+25s – T+40s** | Verify edge propagation: `curl -fsS https://jataaftercall.co.ke/health` returns `200 {"status":"ok","db":"up","version":"1.0.0"}` and `/b/nyumbani-kitchen` returns `200`. | Zero database rollback required: migrations 75 & 76 only add 8 brand-new tables (`OpenPageSite*` & `FrontDesk*`) with zero changes to existing `main@1ecd5676` tables/columns, so `dpl_5Cx45zfZwFqaNvfsoJTPCpiJv9XZ` operates immediately against the 76-migration schema with **zero downtime and zero data loss**. |
| **T+40s – T+50s** | Confirm Vercel Runtime Logs return to baseline 0% 5xx rate. | Total end-to-end rollback duration: **~35–50 seconds** (comfortably under the 60-second target). |

### 4.7 Post-Deployment Acceptance Checks (HTTP, Auth, Isolation, Studio, AI Front Desk)
Run immediately after Production promotes:
1. **HTTP & Public Readiness:**
   - `GET https://jataaftercall.co.ke/health` → `200`, `{"status":"ok","db":"up","version":"1.0.0"}`
   - `GET https://jataaftercall.co.ke/api/voice/readiness` → `200`, `state: "AWAITING_PROVIDER"`, `canReceiveCalls: false`, `canSell: false`
   - `GET https://jataaftercall.co.ke/products/website-studio/showcase` (+ `/menu`, `/contact`), `/pricing`, `/products/ai-front-desk`, `/b/nyumbani-kitchen` → all `200`, 0 5xx
   - `GET /dashboard`, `/dashboard/studio`, `/dashboard/ai` (anonymous) → `307 -> /login`
   - GitHub Actions `Production smoke (read-only)` → `success`
2. **Database Verification (Read-Only Neon SQL):**
   - `SELECT COUNT(*) FROM "_prisma_migrations" WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL;` → `76`
   - Verify all 8 new tables exist in `information_schema.tables`.
3. **Authenticated Merchant & Tenant-Isolation Checks:**
   - Sign in as authorized merchant → verify `/dashboard/studio` & OpenPage 19-block editor loads cleanly; verify private draft preview works for owner and returns `404` in incognito; verify cross-tenant API request returns `403`/`404`.
   - Open `/dashboard/ai` → verify all 4 tabs (`Human Handoff`, `Agent & Channels`, `Memory & Follow-ups`, `Improvement Loop`), 5 `HIGH_RISK` tools permanently locked, and truthful Voice pending notice.
   - Monitor Vercel Runtime Logs for 30 minutes (0 unhandled 5xx spikes).

### 4.8 Draft Customer-Facing Release Confirmation *(Hold Until Post-Deploy Acceptance Passes)*
> **JATA AFTERCALL Platform Update — OpenPage Website Studio & AI Business Front Desk**
>
> We have released two major upgrades on **jataaftercall.co.ke**:
> 1. **OpenPage Website Studio (KES 999 / 30 days):** A visual 19-block website editor with multi-page navigation, private owner draft preview, atomic publishing, versioned rollback, and an interactive public showcase at `https://jataaftercall.co.ke/products/website-studio/showcase`. Existing published storefronts remain live and compatible.
> 2. **AI Business Front Desk Operations Center (KES 149 Basic / KES 499 Starter):** Upgraded with Kiswahili & English customer conversations, durable cross-channel customer memory, authorized follow-up tasks, owner human-handoff takeover, and evidence-based Business Brain improvement controls with safe rollback.
> 3. **Channel & Voice Activation Status (Truthful Disclosure):** **AI Front Desk Voice (KES 3,999/month)** and live carrier **WhatsApp Cloud / two-way SMS** webhooks remain **awaiting external provider activation and are not yet enabled for live sale or live calls** (`AWAITING_PROVIDER`). We will announce live activation separately once carrier KYC and end-to-end call verification are complete.

---

## 5. O-7 — External Provider Dependencies & Truthful Customer Disclosure

| Provider / Channel | Current State | Fail-Closed Guard Verified | Pending External Dependency (Separate Approval Required) |
| --- | --- | --- | --- |
| **Telnyx Voice (PSTN / Inbound / Outbound)** | **NOT ACTIVE (`AWAITING_PROVIDER`)** | Live prod `GET /api/voice/readiness` returns `canReceiveCalls: false`, `canSell: false`, `publicNumber: "+254724317010"`; Ed25519 + replay protection (`401`); Starter KES 499 blocked (`402 VOICE_TIER_REQUIRED`); kill switch & caller-ID allowlist enforced. | Existing TAPNET account (`gitanyakariuki@gmail.com`) preserved; Gmail draft `r-8950814746827335343` to `quinn@telnyx.com` remains **unsent**; requires separate owner authorization for KYC submission, DID provisioning, funding (USD 30 ceiling), media worker deployment, and live call verification. |
| **Meta WhatsApp Cloud API** | **NOT ACTIVE (`PROVIDER_UNCONFIGURED`)** | `app/api/ai/channels/whatsapp/route.ts` & `app/api/webhooks/meta-whatsapp/route.ts` return `503` when signing secret <16 chars; `401` on bad `x-hub-signature-256`; 64 KB cap; 60 req/min rate limit. | Requires separate owner approval to configure `FRONTDESK_WHATSAPP_WEBHOOK_SECRET` / `META_WHATSAPP_APP_SECRET` & verify tokens in Production. |
| **Two-Way SMS Provider** | **NOT ACTIVE (`PROVIDER_UNCONFIGURED`)** | `app/api/ai/channels/sms/route.ts` & `app/api/webhooks/messaging/[provider]/route.ts` return `503` when signing secret unconfigured; `401` on invalid HMAC-SHA256; 32 KB cap; rate-limited. | Requires separate owner approval to bind SMS provider webhook secret & sender credentials in Production. |

---

## 6. Stop Condition — Explicit Decisions Remaining for Platform Owner Approval

All independently executable work — including configuring **5 of 7** branch-scoped Vercel Preview variables, hardening the 8-gate Windows qualification harness with O-1 copied-data protection & O-7 readiness checks, inventorying all release evidence (O-4), and completing the full Production migration, backup, and <60s rollback plan (O-6) — is **complete**.

**Execution stops here at the final authorization boundary.** The exact remaining owner actions & approvals are:

1. **Action O-1 (Neon Console):** Create isolated branch `preview-pr176-6d09dfb0` (schema-only or standard + drop/restrict copied `neondb` on that branch) and empty DB `jata_preview_pr176` under `damp-forest-92941163`.
2. **Action O-2 (Vercel Dashboard):** Add **only** the 2 Neon variables (`DATABASE_URL` pooled + `DIRECT_URL` unpooled, overriding unscoped `eaI4pKZWVrlgNFhX`) scoped strictly to `Preview (arena/6d09dfb0-jata-aftercall)`, then manually **Redeploy** `dpl_ExvxHoPERjH4cDPPDnVSoujzoerS` (`08aead0`) with build cache unchecked.
3. **Action O-3 (Windows Workstation):** Run `.\scripts\verify\run-pr176-preview-qualification.ps1` and review the generated `PREVIEW-QUALIFICATION-REPORT.md` + screenshots confirming **G1–G8 = PASS**.
4. **Approval O-4 (Git Commit Disposition):** Authorize whether to commit & push the approved qualification scripts/release docs (table in §3) to `arena/6d09dfb0-jata-aftercall`, or merge exact verified HEAD `08aead007316d3fb38c484ca6ddb2c133279f9bd` directly.
5. **Approval O-5 & O-6 (Production Release Gate):** After G1–G8 pass, explicitly approve:
   - Marking PR #176 Ready for Review and merging into `main`,
   - Executing the Production Vercel deploy + 2 additive migrations (`74 → 76`),
   - Choosing whether Production `AI_FRONTDESK_GRAPH` stays **unset** (conservative deterministic fallback) or is set to **`true`** at go-live.
6. **Approval O-7 (Independent Provider Gate):** Separately decide if/when to send Telnyx draft `r-8950814746827335343`, authorize Telnyx funding/activation, or configure Meta WhatsApp / SMS credentials in Production.

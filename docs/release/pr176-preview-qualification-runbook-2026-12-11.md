# JATA AFTERCALL — Owner-Operated Isolated Preview Qualification Checklist & Windows PowerShell Runbook (Draft PR #176)

- **Date:** 2026-12-11 (UTC)
- **Target Draft PR:** #176 (`https://github.com/POWERBot-1/Jata-Aftercall/pull/176`) — **remains Draft and unmerged**
- **Target Git Branch:** `arena/6d09dfb0-jata-aftercall`
- **Target Exact Commit SHA:** `08aead007316d3fb38c484ca6ddb2c133279f9bd`
- **Target Isolated Neon Branch:** `preview-pr176-6d09dfb0` (dedicated database: `jata_preview_pr176`)
- **Target Vercel Project:** `jata-aftercall` (`prj_mXn1031amrZQo4gyaVumKS4FltjW`)
- **Target Preview URL:** `https://jata-aftercall-git-arena-6d09dfb0-jata-aftercall-powerbot-1.vercel.app`
- **Live Production (STRICTLY UNTOUCHED):** `main@1ecd567600d329eef9c893c362d144f06fc42545`, Neon branch `production` (`br-cold-snow-ax606swa` / `neondb`), `https://jataaftercall.co.ke`

---

## 0. Hard Authorization & Fail-Closed Guardrails

1. **NEVER reuse or paste production credentials** (`production` Neon `DATABASE_URL`/`DIRECT_URL`, production `AUTH_SECRET`/`NEXTAUTH_SECRET`, or live Paystack/Telnyx keys).
2. **NEVER expose secrets** in chat, reports, terminal history, logs, Git commits, or screenshots. All secrets are entered via PowerShell `Read-Host -AsSecureString` or generated locally to the Windows clipboard and cleared immediately.
3. **Hard-Coded Production Refusal (Active in both PowerShell & TypeScript scripts):**
   - Refuses any URL containing `jataaftercall.co.ke` or not ending in `.vercel.app`.
   - Computes `SHA-256(normalized_host + "|" + database_name)` and **hard-refuses** the enrolled production Neon fingerprint (`3439ca4ed940f77fde4d30f94a8873dc02ccf3daa1baec900804857450f3e8d5`).
   - Hard-refuses any database named `neondb`.
   - Hard-refuses any `DIRECT_URL` containing `-pooler` (enforcing `scripts/lib/direct-url-guard.mjs`).
4. **Status Truth Rule:** Every check starts at `NOT TESTED` and is marked `PASS` **only** upon verified live execution evidence. Any failed check marks `FAIL` and stops fail-closed without falsifying results.
5. **Prohibited Actions:** No Git commits, no Git pushes, no marking PR #176 ready, no merges, no production deployment, no production migrations, no Telnyx funding/activation, and no external provider charges.

---

## 1. Owner-Operated Neon Console Checklist (`preview-pr176-6d09dfb0`)

Perform these steps in the **Neon Console** under project **`damp-forest-92941163`** (do **not** alter branch `production` / `br-cold-snow-ax606swa`):

- [ ] **1.1 Open Branches:** Navigate to **Neon Console → Project `damp-forest-92941163` → Branches**.
- [ ] **1.2 Create Isolated Preview Branch:** Click **Create branch**:
  - **Branch name:** `preview-pr176-6d09dfb0`
  - **Data inclusion:** Select **Schema only** (recommended — ensures zero live production customer PII is copied into Preview). *(If your Neon UI only offers branching from `production` with default data, immediately create a fresh empty database in Step 1.3 and use ONLY that new database.)*
  - **Compute endpoint:** Enable compute for this branch.
- [ ] **1.3 Create Dedicated Preview Database (`jata_preview_pr176`) & Protect Copied Customer Data (O-1 Item 6):**
  - Open branch **`preview-pr176-6d09dfb0`** → **Databases** → **New database**.
  - **Database name:** `jata_preview_pr176` (do **NOT** use `neondb`; our qualification runner rejects `neondb` fail-closed and also fails closed in Gate G2 if pre-existing `User`/`Business` rows are present in `jata_preview_pr176`).
  - **Owner / Role:** Select the Neon project role (or create a dedicated preview role `preview_pr176_role` for maximum isolation).
  - **Copied Customer Data Safeguard:** If you created a standard (non-schema-only) child branch, verify the Neon Console branch selector strictly shows **`preview-pr176-6d09dfb0`** (NEVER `production`), confirm `jata_preview_pr176` is empty, and drop or revoke access to the copied `neondb` database on branch `preview-pr176-6d09dfb0` so zero production customer records remain accessible on the Preview branch.
- [ ] **1.4 Copy Both Preview Connection Strings (Keep Strictly Private):**
  - Open **Connection Details** for branch **`preview-pr176-6d09dfb0`** and database **`jata_preview_pr176`**:
  - [ ] **Connection string #1 (`DATABASE_URL` — Pooled):** Ensure **Connection pooling** is **ON** (hostname includes `-pooler`, ends with `/jata_preview_pr176?sslmode=require`).
  - [ ] **Connection string #2 (`DIRECT_URL` — Unpooled / Direct):** Turn **Connection pooling OFF** (same branch hostname **without** `-pooler`, ends with `/jata_preview_pr176?sslmode=require`).
- [ ] **1.5 Verify Isolation Before Leaving Neon Console:**
  - Confirm `production` (`br-cold-snow-ax606swa`) shows **zero modifications** and a **different** endpoint hostname from `preview-pr176-6d09dfb0`.

---

## 2. Already Configured in Vercel via API (5 of 7 Complete — Zero Owner Action Needed)

The following **5** branch-scoped Preview variables have **already been created** on project `jata-aftercall` (`prj_mXn1031amrZQo4gyaVumKS4FltjW`) scoped exclusively to **Environment = `Preview`** and **Git Branch = `arena/6d09dfb0-jata-aftercall`** (zero Production impact):

| # | Key | Vercel Env ID | Type | Value / Status |
|---|---|---|---|---|
| 1 | `PUBLIC_BASE_URL` | `5mRgXrcPCIF0zYjB` | Plain | `https://jata-aftercall-git-arena-6d09dfb0-jata-aftercall-powerbot-1.vercel.app` |
| 2 | `NEXTAUTH_URL` | `7nBhKUMKQVALKqAS` | Plain | `https://jata-aftercall-git-arena-6d09dfb0-jata-aftercall-powerbot-1.vercel.app` |
| 3 | `AI_FRONTDESK_GRAPH` | `dMdbJLbo16FNJS3D` | Plain | `true` |
| 4 | `AUTH_SECRET` | `RswePmwWCji5Ho5y` | **Sensitive** | Fresh 256-bit Preview-only CSPRNG secret (hidden in Vercel; never reused from Production) |
| 5 | `NEXTAUTH_SECRET` | `wyxlrECjIpszFMdT` | **Sensitive** | Matching fresh 256-bit Preview-only secret (hidden in Vercel) |

*(Optional: if you ever prefer to rotate `AUTH_SECRET`/`NEXTAUTH_SECRET` locally from Windows, run `.\scripts\verify\run-pr176-preview-qualification.ps1 -GeneratePreviewAuthSecret` to copy a fresh 256-bit secret directly to your clipboard without printing it.)*

---

## 3. Owner-Operated Vercel Console Checklist (ONLY 2 Remaining Variables + Manual Redeploy)

Perform these steps in **Vercel Console → Project `jata-aftercall` (`prj_mXn1031amrZQo4gyaVumKS4FltjW`) → Settings → Environment Variables**.

> **CRITICAL:** For BOTH variables below, select **ONLY `Preview`** (uncheck `Production` and `Development`) and set **Git Branch = `arena/6d09dfb0-jata-aftercall`**!

| # | Key | Value | Type | Environment | Git Branch Scope |
|---|---|---|---|---|---|
| 1 | `DATABASE_URL` | Pooled Neon URL from Step 1.4 (`-pooler` / `jata_preview_pr176`) | **Sensitive** | **Preview ONLY** | `arena/6d09dfb0-jata-aftercall` |
| 2 | `DIRECT_URL` | Unpooled Neon URL from Step 1.4 (NO `-pooler` / `jata_preview_pr176`) — **overrides** unscoped Preview `DIRECT_URL` (`eaI4pKZWVrlgNFhX`) | **Sensitive** | **Preview ONLY** | `arena/6d09dfb0-jata-aftercall` |

- [ ] **3.1 Verify All 7 Branch-Scoped Rows & Production Untouched:** Confirm all 7 variables (`DATABASE_URL`, `DIRECT_URL`, `AUTH_SECRET`, `NEXTAUTH_SECRET`, `PUBLIC_BASE_URL`, `NEXTAUTH_URL`, `AI_FRONTDESK_GRAPH`) target **ONLY `Preview (arena/6d09dfb0-jata-aftercall)`**, and zero Production variables were modified.
- [ ] **3.2 Do NOT Execute Live Paystack Checkout on Preview:** `PAYSTACK_MERCHANT_ID`, `PAYSTACK_SECRET_KEY`, and `PAYSTACK_PUBLIC_KEY` are scoped `["production", "preview"]`; our harness verifies server-side entitlements without triggering live Paystack checkout.
- [ ] **3.3 Retrieve Deployment Protection Bypass Secret (Read-Only):**
  - Navigate to **Project `jata-aftercall` → Settings → Deployment Protection → Protection Bypass for Automation**.
  - Copy the existing automation bypass secret strictly for interactive entry into the local PowerShell prompt (never paste into chat, Git, or screenshots).
- [ ] **3.4 Redeploy Exact Commit `08aead007316d3fb38c484ca6ddb2c133279f9bd` in Preview (Manual Redeploy Required):**
  - Because `commandForIgnoringBuildStep` skips automatic Preview builds on branch push, navigate to **Deployments** → open **`dpl_ExvxHoPERjH4cDPPDnVSoujzoerS`** (commit `08aead0`) → click **⋯ → Redeploy** (**uncheck** *"Use existing Build Cache"* so Prisma migrations run cleanly).
  - Wait until the new Preview deployment reaches **`Ready`** and verify in its **Build Logs**:
    - Commit SHA is **`08aead007316d3fb38c484ca6ddb2c133279f9bd`**.
    - `[direct-url] OK (OK_DIRECT_URL_READY)` and `[migration-guard] OK_PREVIEW` (refusing production, permitting preview), applying **all 76 migrations** cleanly onto `jata_preview_pr176`.
    - Next.js 16.5.1 build succeeds with 0 TypeScript errors and 66/66 static pages.

---

## 4. Reproducible Windows PowerShell Qualification Procedure

### 4.1 Prerequisites on Owner Windows Workstation
- Node.js `22.x` (`node -v`), Git (`git --version`), and Microsoft Edge or Google Chrome (auto-detected by the script).
- Local repository checked out on exact commit `08aead007316d3fb38c484ca6ddb2c133279f9bd`:

```powershell
git fetch origin arena/6d09dfb0-jata-aftercall
git checkout 08aead007316d3fb38c484ca6ddb2c133279f9bd
npm ci
npx prisma generate
```

Ensure both qualification harness files from this workspace exist locally (untracked — do **not** commit or push):
- `scripts/verify/run-pr176-preview-qualification.ps1`
- `scripts/verify/pr176-preview-qualification.ts`

### 4.2 Execute the 8-Gate Live Preview Qualification Runner

```powershell
.\scripts\verify\run-pr176-preview-qualification.ps1
```

When prompted (masked `SecureString` input — never echoed, never stored in command history, wiped automatically in `finally {}`):
1. Paste **Preview `DATABASE_URL`** (pooled `-pooler` URL for `jata_preview_pr176`).
2. Paste **Preview `DIRECT_URL`** (unpooled URL without `-pooler` for `jata_preview_pr176`).
3. Paste **Vercel Deployment Protection Bypass secret** (from Step 3.3).

*(Optional parameters if testing a specific immutable deployment URL or custom browser path:)*
```powershell
.\scripts\verify\run-pr176-preview-qualification.ps1 `
  -PreviewBaseUrl "https://jata-aftercall-git-arena-6d09dfb0-jata-aftercall-powerbot-1.vercel.app" `
  -BrowserPath "C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe"
```

---

## 5. Verification Gates, Exact Expected Results & Fail-Closed Handling

| Gate | Scope Tested Against Live Preview | Exact Expected Result for `PASS` | Fail-Closed Behavior on Error |
|---|---|---|---|
| **Pre-Flight** | Local commit SHA, Preview origin, Neon fingerprint, `DIRECT_URL` | `HEAD === 08aead007316d3fb38c484ca6ddb2c133279f9bd`, origin `https://*.vercel.app` (never `jataaftercall.co.ke`), SHA-256 != production fingerprint, DB != `neondb`, `DIRECT_URL` has no `-pooler` | Immediate abort (`exit 1`) before any DB query or HTTP call; all env vars wiped |
| **G1** | Preview Deployment & Database Health | `GET /health` -> HTTP `200`, `{"status":"ok","db":"up"}`; `GET /sitemap.xml` -> HTTP `200` containing `/products/website-studio/showcase` | Marks `G1 = FAIL`, writes report, aborts further gates |
| **G2** | Migration Replay & Schema Version 76 | `npx prisma migrate status` reports `"Database schema is up to date"`; `_prisma_migrations` has **76** applied rows, **0** failed/rolled-back, includes `20261130000000_openpage_native_document` & `20261211120000_ai_front_desk_employee`; all **8** new tables exist in `information_schema.tables` | Marks `G2 = FAIL`, aborts before seeding fixtures |
| **G3** | Authentication & Owner Dashboard | `POST /api/auth/login` with wrong password -> HTTP `401`; valid ephemeral Owner A credentials -> HTTP `200` (`jata_session` cookie set); `GET /dashboard` -> HTTP `200` showing owner's business | Marks `G3 = FAIL`, cleans up ephemeral records in `finally {}` |
| **G4** | OpenPage Save, Draft Preview, Publish (v1/v2) & Rollback | `PUT /api/studio/openpage/document` v1 (`200`) -> Owner draft preview `/b/<slug>?preview=draft` (`200`, v1 visible) -> Anonymous draft preview does **not** leak v1 -> `POST /api/studio/openpage/publish` v1 (`200`) -> live `/b/<slug>` & `/b/<slug>/menu` render v1 -> Save & Publish v2 (`200`, v2 live) -> `POST /api/studio/openpage/rollback` to v1 (`200`) -> live `/b/<slug>` immediately shows v1 again | Any draft leak, version mismatch, or failed rollback immediately marks `G4 = FAIL` |
| **G5** | AI Front Desk Operations & Human Handoff | Public `/b/<slug>/ai` responds in Kiswahili (`KES 1,200`), quotes 2× + Westlands (`KES 2,600`), escalates to human (`escalatedToHuman: true`); `/dashboard/ai` verifies all 4 tabs: Human Handoff (Take over -> AI paused -> Human reply -> Return to AI), Agent & Channels (`Voice tier (KES 3,999/mo)` + `5 HIGH_RISK permanently locked`), Memory & Follow-ups (`+254712345678` + scheduled follow-up), Improvement Loop (`frozen-v1` `100/100` -> Approve -> Safe rollback) | Marks `G5 = FAIL`, preserves exact failure reason in JSON/Markdown report |
| **G6** | Tenant Isolation & KES 149 / 499 / 999 / 3,999 Entitlements | Owner B receives HTTP `403`/`404` on all 6 Owner A Studio + AI endpoints; Starter KES 499 (`bizAI`) receives HTTP `402 VOICE_TIER_REQUIRED` on live `/api/ai/channels/voice` (`preview: true` -> `200`); Basic KES 149 (`Owner C`) sees Website Studio KES 999 lock card & receives HTTP `402`/`403` on Studio OpenPage save, AI Chat, and Live Voice; `/pricing` & `/products/ai-front-desk` show KES 149 / 499 / 999 / 3,999 truthfully | Any cross-tenant `200` or entitlement bypass immediately marks `G6 = FAIL` |
| **G7** | Desktop (`1440×900`) & Mobile (`390×844`) Journeys | 0 px horizontal overflow (`scrollWidth <= innerWidth + 4`) on Desktop & Mobile across `/pricing`, OpenPage Showcase & `/menu`, published `/b/<slug>` & `/menu`, `/b/<slug>/ai`, and `/dashboard/ai` | Marks `G7 = FAIL` with exact overflowing route & pixel widths |
| **G8** | HTTP 5xx, Console Errors & Screenshots | **0** unexpected browser console errors, **0** uncaught page errors, **0** HTTP 5xx server responses, and **16+** PNG screenshots saved cleanly under `docs/verification/pr176-live-preview-<timestamp>/` | Marks `G8 = FAIL` with sanitized error list |

---

## 6. Output Evidence Bundle & Teardown

After execution, the runner writes a self-contained, secret-free evidence bundle to:
`docs/verification/pr176-live-preview-<YYYYMMDD-HHMMSS>/`

- `PREVIEW-QUALIFICATION-REPORT.md` — Structured `PASS / FAIL / BLOCKED / NOT TESTED` summary table
- `preview-qualification-results.json` — Machine-readable gate & browser audit results
- `prisma-migrate-status.txt` — Redacted Prisma migration status output
- `01-pricing-desktop-1440.png` through `13-unentitled-kes149-studio-lock-desktop-1440.png` — Full Desktop & Mobile screenshots

All ephemeral Preview users, businesses, payments, subscriptions, and workspaces created during the run are deleted automatically inside `finally {}`.

### Optional Post-Qualification Cleanup (After Reviewing Evidence)
- In **Neon Console:** Delete branch `preview-pr176-6d09dfb0` when preview testing is concluded.
- In **Vercel Console:** Remove the 7 `Preview` env vars scoped to `arena/6d09dfb0-jata-aftercall` (never touching `Production` env vars).

---

### Current Execution Status (Before Owner Runs on Windows Workstation)

| Phase | Status | Note |
|---|---|---|
| Local static TypeScript check (`npx tsc --noEmit`) on qualification harness | **PASS** | 0 TypeScript errors |
| Local fail-closed production safety guard self-tests (Guards A–D) | **PASS** | Refused `jataaftercall.co.ke`, enrolled Production Neon fingerprint, `neondb`, and `-pooler` `DIRECT_URL` |
| Live execution against `preview-pr176-6d09dfb0` + `*.vercel.app` | **NOT TESTED** | Awaiting Platform Owner completion of Sections 1–4 on Windows workstation |

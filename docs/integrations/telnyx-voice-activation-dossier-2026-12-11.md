# JATA AFTERCALL — Telnyx Voice Activation Audit, KYC Dossier & Operator Runbook (2026-12-11)

**Branch:** `arena/6d09dfb0-jata-aftercall` (branched from `main@1ecd567600d329eef9c893c362d144f06fc42545`)  
**Designated Telnyx Account (Owner Directive, 2026-12-11):** Existing **TAPNET Mission Control account (`gitanyakariuki@gmail.com`)** created via Google SSO (`1a1a6ece997943e7`, 2026-11-04). **Do not create duplicate Telnyx accounts and do not initiate additional funding.**  
**Production Baseline:** Vercel `prj_mXn1031amrZQo4gyaVumKS4FltjW` — active deployment `dpl_5Cx45zfZwFqaNvfsoJTPCpiJv9XZ` (`READY`/`PROMOTED`)  
**Commercial Guardrail:** Strict **USD 30.00** prepaid ceiling; no auto-recharge, no recurring commitments, no unapproved charges, and no customer billing activation before live handset verification. All 7 fail-closed controls committed in `dbf1fc5` remain intact and mandatory.

---

## 1. Chronological Audit Evidence (Gmail, Google Drive, Vercel & Codebase)

### 1.1 Gmail Audit (`gitanyakariuki@gmail.com`) — Complete Across All Folders Including Spam/Trash

Exhaustive search (`from:telnyx.com OR to:telnyx.com OR cc:telnyx.com`, `complete: true`) returned **26 Telnyx messages across 7 threads**, plus 2 non-Telnyx messages mentioning Telnyx (`1a1a6ece997943e7` Google SSO alert; `1a1fa53607622778` Vercel preview notice):

| Date (UTC/Local) | Thread / Message ID | Counterparty | Verified Outcome |
|---|---|---|---|
| 2026-11-02 – 2026-11-04 | `1a19e4d35ae96a3a`, `1a19e50409fb523a` (11 msgs) | `Quinn Taylor <quinn@telnyx.com>` | TAPNET Kenya eSIM evaluation. Confirmed PAYG ($0 minimum spend), Level 2 business verification may require a payment method on file, and account/billing/technical specifics must be routed via Mission Control Portal AI Assistant / support ticket. |
| 2026-11-04 17:18 | `1a1a6ece997943e7` | `Google <noreply-accounts@google.com>` | **Account Creation Confirmed:** `gitanyakariuki@gmail.com` signed into `telnyx.com` via Sign in with Google. |
| 2026-11-05 | `1a1ade2cac410c0e`, `1a1ade6ed3c6e265`, `1a1ade9198da94a4`, `1a1adea39f6e145f` | `Quinn Taylor <quinn@telnyx.com>` | JATA AFTERCALL Voice + Safaricom `0724317010` (`+254724317010`) enquiry. Confirmed zero-cost Kenyan inbound PSTN trial from ordinary callers is unavailable; Kenya DID requirements exist for Local, Toll-Free, and Mobile numbers; Call Control (`answer`, `transfer`, `hangup`, webhooks) + Media Streaming WebSockets supported. |
| 2026-11-20 09:42 – 15:17 (-0600) | `1a1fa0d406fb7af3` (8 msgs; latest `1a1fad211db9b455`) | `Quinn Taylor <quinn@telnyx.com>` | **Latest Telnyx Thread:** Explicitly left as **"planning only, with no order, port, activation, funding, or service request implied."** Quinn provided Kenya DID KYC checklist (`support.telnyx.com/en/articles/5466736-kenya-did-requirements`), Safaricom forwarding vs. port-in guidance, and indicative pricing components. |
| 2026-11-21 – 2026-12-11 | All mailbox queries (`complete: true`) | `@telnyx.com` / billing / support / KYC / numbering | **ZERO Telnyx emails after 2026-11-20.** No USD 30 funding receipt, no Level 2 KYC approval notice, no Kenya DID order confirmation, and no Telnyx support ticket ID exists in Gmail. *(Note: `1a25618737001fe0` on Dec 8 from `ksenija.selenic@yesim.app` references a **€30 Yesim eSIM test credit for TAPNET** — completely separate from Telnyx.)* |

### 1.2 Vercel & Google Drive Audit

- **Vercel (`prj_mXn1031amrZQo4gyaVumKS4FltjW`):** Zero `TELNYX_*` or `VOICE_*` environment variables exist in Production or Preview. Live `GET https://jataaftercall.co.ke/api/voice/readiness` returns `state: "AWAITING_PROVIDER"`, `canReceiveCalls: false`, `canSell: false`, `publicNumber: "+254724317010"`. Live `POST https://jataaftercall.co.ke/api/webhooks/telnyx/voice` fails closed with `401`.
- **Google Drive (56 non-trashed files audited):** Zero Telnyx API keys, webhook keys, or Telnyx receipts exist in Drive. Legitimate JATA ATLAS / JATA AFTERCALL KYC supporting files were located and inventoried below.
- **Direct Telnyx Portal Access:** Arena has no Telnyx connector (`list_connector_tools("telnyx")` -> `unsupported`), no Telnyx API key exists in Gmail/Drive/Vercel, and sandbox outbound egress is restricted. Live Telnyx Mission Control inspection therefore requires Owner Portal verification and API credential provisioning.

---

## 2. Kenya DID / KYC Compliance Dossier — JATA ATLAS (trading as JATA AFTERCALL)

Prepared strictly from verified business records in Gmail and Google Drive (**zero invented fields**). Cross-checked against Telnyx's published [Kenya DID Requirements](https://support.telnyx.com/en/articles/5466736-kenya-did-requirements) (fetched 2026-12-11).

### 2.1 Verified Identity & Contact Facts

| Telnyx KYC Requirement | Verified Value | Primary Source | Verification Status |
|---|---|---|---|
| **Company / Legal Business Name** | `JATA ATLAS` (Registered Sole Proprietorship, Kenya; trading as `JATA AFTERCALL`) | Gmail `1a2662a076f6524e` (2026-12-11), `1a25fce7dfbfe158` (2026-12-10), `1a1fe0b11dea6349` (2026-11-21) | **VERIFIED** |
| **Authorized Representative Name** | `Gitanya Kariuki` *(note: KRA eTIMS invoice `599422.pdf` shows `Geoffrey Gitanya` — match exact legal name shown on uploaded National ID & BN Certificate)* | Gmail `1a25fce7dfbfe158` (Proprietor), `1a22dad88ae3c013` (`599422.pdf`) | **VERIFIED — OWNER TO MATCH EXACT ID SPELLING** |
| **Contact Phone Number** | `+254724317010` (`0724317010`) | Gmail `1a1963b5b27e09d3` | **VERIFIED** |
| **Contact Email & Website** | `gitanyakariuki@gmail.com` / `https://jataaftercall.co.ke` | Gmail `1a1fe0b11dea6349`, `1a25fce7dfbfe158` | **VERIFIED** |
| **Business Use Required** | **Yes — Business use only** (commercial SME digital platform; private use prohibited and excluded) | `JATA_AFTERCALL_Business_Profile_Safaricom (1).pdf` (Gmail `1a1fe0b11dea6349`) | **VERIFIED** |
| **Address Worldwide (street, building number, postal code, city, country)** | Partial address verified on KRA eTIMS invoice `599422.pdf`: `Athi River, Makadara, Mavoko, 280, Kenya` | Gmail `1a22dad88ae3c013` (`599422.pdf`, dated `2026-11-30`) | **REQUIRES OWNER CONFIRMATION OF EXACT STREET & BUILDING NUMBER** |
| **Proof of Address (dated within 3 months)** | 1) Truehost KRA eTIMS Tax Invoice `KRACU0400002830/33764` (`599422.pdf`, dated **2026-11-30**, 11 days old, billed to `JATA ATLAS, Geoffrey Gitanya`).<br>2) NCBA/Loop Bank Confirmation Letter (`LOOP CONFIRMATION LETTER.pdf`, ref `261121378879-CONFIRMATION LETTER`, dated **2026-11-21**, 20 days old, Account Name `JATA ATLAS`, Account No. `880200402947`, Drive `17uaGwxY2ZEzdAN4ITDJE5tJFD3_7ekOj` — image-only scan; Owner must confirm full street address appears on the letter). | Gmail `1a22dad88ae3c013`, `1a1fdb5a4ae99d9e`; Drive `17uaGwxY2ZEzdAN4ITDJE5tJFD3_7ekOj` | **CANDIDATES LOCATED — OWNER VISUAL CHECK BEFORE UPLOAD** |
| **Supporting Registration & Identity Scans** | `CamScanner.pdf` (Drive `1Un58XPLEm0VWKUcIvMWgIOUUIeHNdAWw`, Business Name Registration Certificate bundle from Nov 4, 2026); `JATA_AFTERCALL_Business_Profile_Safaricom (1).pdf` (Gmail `1a1fe0b11dea6349`). | Drive `1Un58XPLEm0VWKUcIvMWgIOUUIeHNdAWw`; Gmail `1a1fe0b11dea6349` | **SCANS AVAILABLE — OWNER TO UPLOAD CLEAR COPIES** |

### 2.2 Copy-Paste Service Usage Description (Required for Kenya Local DID)

> **Service Usage Description — JATA ATLAS trading as JATA AFTERCALL (`https://jataaftercall.co.ke`)**  
> JATA ATLAS (trading as JATA AFTERCALL) is a registered Kenyan sole proprietorship operating a B2B/SME digital business platform serving Kenyan micro, small, and growing enterprises (retail shops, service providers, hospitality businesses, and professionals).  
> The requested Kenyan DID will be used strictly for legitimate business telephony on our AI Front Desk Voice service:
> 1. **Inbound Customer Enquiries:** Answering incoming customer calls in English and Kiswahili (including calls forwarded from our published Safaricom business contact `+254724317010`), answering factual business-hours/service enquiries from owner-provided facts, and transferring callers live to a human team member upon request.
> 2. **Tenant-Authorized Callbacks (Optional / Gated):** Placing low-volume business follow-up callbacks strictly from our verified Telnyx DID, subject to per-tenant caller-ID ownership enforcement, Kenyan destination prefix controls (`+254`), concurrency/spend limits, and full audit logging.  
> No personal/private calling, no cold telemarketing, no robocalling, and no emergency calling is conducted.

---

## 3. Budget & Cost Guardrails (USD 30.00 Prepaid Ceiling)

Published Telnyx base rate cards verified 2026-12-11 (`telnyx.com/pricing/voice-api`, `telnyx.com/pricing/numbers`, `telnyx.com/pricing/elastic-sip`):

| Cost Component | Published Base Rate (Verify Exact Kenya Rate in Portal) | Budget Control |
|---|---|---|
| **Pay-As-You-Go Platform Fee** | `$0/mo` (no minimum spend) | Confirm PAYG tier; **disable Auto-Recharge** in Portal Billing. |
| **Kenya DID Rental (MRC) & Setup (OTC)** | Global base from `$1.00/mo`; **exact Kenya Local/Mobile MRC & OTC must be confirmed inside Mission Control Portal** before clicking Order | Order **1** Kenya Local or Mobile DID only if OTC + first-month MRC leaves >= `$15` for pilot call testing. |
| **Call Control Voice API** | `$0.002 / min` | Hard per-call duration cap (`VOICE_DEFAULT_MAX_CALL_SECONDS=600`) + `VOICE_CONCURRENT_CALLS_LIMIT=2`. |
| **Inbound / Outbound SIP Trunking (Kenya)** | Base US `$0.0032/min` in / `$0.005/min` out; **Kenya destination rates vary and MUST be checked in Portal Pricing -> Kenya** | Set `VOICE_DAILY_SPEND_LIMIT_MINOR` and `VOICE_OUTBOUND_ALLOWED_PREFIXES=+254`. Keep `TELNYX_OUTBOUND_ENABLED=false` until inbound passes! |
| **Media Streaming over WebSockets** | `$0.0035 / min` | Only attached after call passes readiness + entitlement + policy gates; idle/max-duration timers auto-close sessions. |
| **Call Transfer (`transfer` action)** | `$0.10 / invocation` | Bounded retry cap (`maxAttempts=3`); immediate stop on busy/unavailable. |
| **External Speech/LLM (`OPENAI_API_KEY`)** | Billed separately on OpenAI account (outside Telnyx USD 30 balance) | Keep `VOICE_CALLS_ENABLED=false` outside controlled acceptance tests until ready. |

---

## 4. Mission Control Portal Live-Chat / Support Ticket Escalation Script

Quinn Taylor instructed that account verification, live `+254` DID inventory, and KYC pre-checks go through **Telnyx Mission Control Portal -> AI Assistant / Live Chat -> Numbering & KYC Ticket**:

```text
Subject: Kenya DID (+254) Live Inventory, Exact Pricing & KYC Verification — JATA ATLAS (JATA AFTERCALL)

Hello Telnyx Numbering & KYC Team,

Account email: gitanyakariuki@gmail.com
Legal Business Name: JATA ATLAS (Registered Sole Proprietorship, Kenya)
Trading Name / Website: JATA AFTERCALL — https://jataaftercall.co.ke
Authorized Representative: Gitanya Kariuki (+254724317010)

We are preparing to activate a single Kenyan (+254) DID for our B2B/SME AI Front Desk Voice pilot using Telnyx Call Control v2 and Bidirectional Media Streaming over WebSockets, operating within a strict prepaid budget (no auto-recharge).

Before we submit our number order, could you please confirm in writing:
1. Our account's current verification level (Level 1 / Level 2) and whether any additional account-level KYC documents are required.
2. Current live inventory for Kenya (+254) Local vs. Mobile voice-capable DIDs that support Call Control v2 and Media Streaming.
3. Exact one-time setup fee (OTC), monthly recurring cost (MRC), and Kenya inbound/outbound SIP per-minute rates for a Kenya Local or Mobile DID.
4. Whether our Kenya DID KYC bundle (Business Name Registration Certificate for JATA ATLAS, Authorized Representative ID, Business Profile, Service Usage Description, and recent Proof of Address dated within 3 months — NCBA/Loop Bank Confirmation Letter dated 21 Nov 2026 and/or KRA eTIMS Invoice dated 30 Nov 2026) meets Telnyx's Kenya DID compliance requirements, or if any specific additional document is required before ordering.

Thank you,
Gitanya Kariuki
Proprietor, JATA ATLAS (trading as JATA AFTERCALL)
```

---

## 5. Exact Owner Execution Runbook (Once Portal KYC & Kenya DID Are Confirmed)

1. **Portal Billing & Verification Check (5 min):**
   - Sign in at `https://portal.telnyx.com` via Google SSO (`gitanyakariuki@gmail.com`).
   - Confirm exact USD wallet balance (confirm whether USD 30.00 is already credited) and confirm **Auto-Recharge is OFF**.
   - Check Account Verification Level (Level 2 status).
2. **Submit Kenya DID KYC & Order 1 Kenya DID:**
   - Open **Numbers -> Requirements / Regulatory** -> upload Kenya DID KYC bundle (exact legal name matching ID + street/building/postal address + <3-month Proof of Address + Service Usage Description above).
   - Once KYC approves, inspect exact Kenya Local/Mobile DID OTC + MRC + SIP per-minute rate against the USD 30 ceiling and order **one** `+254` DID.
3. **Configure Telnyx Call Control Application:**
   - Create a Call Control Application (e.g., `JATA-AFTERCALL-VOICE-PROD`):
     - **Webhook URL:** `https://jataaftercall.co.ke/api/webhooks/telnyx/voice`
     - **Webhook API Version:** `v2`
     - Assign the provisioned Kenya `+254` DID to this Call Control Application.
   - Collect the four Telnyx credentials (never commit to Git):
     - `TELNYX_API_KEY` (API Keys -> v2 API Key)
     - `TELNYX_PUBLIC_KEY` (API Keys -> Public Key, Ed25519 base64)
     - `TELNYX_CONNECTION_ID` (Call Control Application ID)
     - `TELNYX_PHONE_NUMBER` (the active E.164 `+254...` Telnyx DID)
4. **Deploy Persistent Media Worker Outside Vercel (`Dockerfile.voice-media-worker`):**
   - Deploy `Dockerfile.voice-media-worker` to Fly.io / Railway / always-on TLS VM (see `docs/integrations/voice-media-worker-deployment.md`).
   - Generate a random >=32-byte `VOICE_MEDIA_STREAM_TOKEN` and configure the exact same secret in BOTH the media worker and Vercel Production.
   - Verify `GET https://<worker-host>/healthz` returns `200 OK`.
5. **Configure Vercel Production Env Vars (Keep Activation Gates OFF First!):**
   - Set `TELNYX_API_KEY`, `TELNYX_PUBLIC_KEY`, `TELNYX_CONNECTION_ID`, `TELNYX_PHONE_NUMBER`, `VOICE_MEDIA_STREAM_URL`, `VOICE_MEDIA_STREAM_TOKEN`, `VOICE_AI_PROVIDER=openai`, `OPENAI_API_KEY`, `TELNYX_ALLOWED_CALLER_IDS=<TELNYX_PHONE_NUMBER>`, `VOICE_OUTBOUND_ALLOWED_PREFIXES=+254`, `VOICE_CONCURRENT_CALLS_LIMIT=2`, `VOICE_DEFAULT_MAX_CALL_SECONDS=600`.
   - Keep `TELNYX_VOICE_LIVE_VERIFIED=false`, `VOICE_CALLS_ENABLED=false`, `VOICE_CUSTOMER_BILLING_ENABLED=false`, `TELNYX_OUTBOUND_ENABLED=false` until Step 6 passes.
   - Verify `GET https://jataaftercall.co.ke/api/voice/readiness` moves from `AWAITING_PROVIDER` -> `CONFIGURED_NOT_VERIFIED` with `missingConfiguration: []`.
6. **Provision Tenant DID Row & Controlled Live Handset Acceptance:**
   - Insert the tenant's `VoiceInboundNumber` row (`e164 = <TELNYX_PHONE_NUMBER>`, `businessId = <owner pilot businessId>`, `isActive = true`) and ensure an active `AI_FRONT_DESK_VOICE` entitlement exists for the pilot business.
   - Temporarily set `TELNYX_VOICE_LIVE_VERIFIED=true` and `VOICE_CALLS_ENABLED=true` (keep `VOICE_CUSTOMER_BILLING_ENABLED=false` and `TELNYX_OUTBOUND_ENABLED=false`!).
   - Execute `docs/integrations/voice-handset-acceptance.md` (direct dial to Telnyx DID -> Safaricom `+254724317010` call-forward test -> EN/Swahili turn -> human handoff -> usage row verification).
   - Only after inbound passes, optionally set `TELNYX_OUTBOUND_ENABLED=true` and run one controlled authenticated `POST /api/voice/outbound` test to `+254724317010`.
   - Keep `VOICE_CUSTOMER_BILLING_ENABLED=false` until Owner formally approves commercial sale after reviewing live call recordings/latency/costs.

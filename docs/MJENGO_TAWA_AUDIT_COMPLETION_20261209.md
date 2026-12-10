# MJENGO / TAWA source audit completion — 2026-12-09

## Scope and provenance

- Audited source: `POWERBot-1/TAWA`
- Exact source commit: `b86b70a5b46654159e6afb823dedc5f55186ba8f`
- Source branch recorded by the prior register: `arena/019ffaa6-tawa`
- Tracked source inventory: **106 files** (source register generated from `git ls-files`).
- Prior source register: `docs/MJENGO_TAWA_SOURCE_COVERAGE.md` (106-file inventory; 32 previously substantive reviews; approximately 74 files were title/scan-only).
- This completion pass reviewed the previously scan-only UI page modules, client runtime, migrations, tests, seed/config/package/deployment material and the previously title-only admin/catalog/relationships routes. The already-detailed core, payment, ledger, inventory, auth, tenancy, adapter and route findings in the original register were retained and cross-checked against the pinned source where material.
- The source audit is a **reference audit**, not permission to copy TAWA code wholesale. TAWA is not the MJENGO production application and no TAWA production deployment was changed.

## Completion result

**TAWA source audit: COMPLETE. TAWA source release readiness: FAIL.**

The source inventory is accounted for and the prior title-only surface has been content-reviewed. The result is not a clean bill of health: the defects below are release blockers for TAWA itself. They are recorded to prevent insecure TAWA patterns from being inherited into MJENGO OS.

The historical TAWA test result of 43/43 passing is not security acceptance. The prior controlled reproductions already demonstrated material defects despite that green suite. No claim is made that the 2026-12-09 pass reran TAWA's test suite or a real-browser test; the old source archive was not unpacked and its declared SHA-256 was not independently recomputed.

## Material findings

| Severity | Finding | Source evidence | Disposition for MJENGO |
|---|---|---|---|
| **P0 — critical** | Default Docker startup seeds demo tenants and platform administrator. The Dockerfile command includes `--seed`; docker-compose sets `TAWA_ENV=production` but does not override the command. The seed path does not reject production mode. Static demo credentials are disclosed in README, product manifest and login UI (including `platform@tawa.app / Admin#2026!`). | `Dockerfile`, `docker-compose.yml`, `server/index.js`, `server/seed/seed.js`, `README.md`, `product.manifest.json`, `web/js/main.js`. | Do not port demo seeding, shared credentials or implicit production bootstrap. MJENGO release must not depend on demo identities. |
| **P1 — high** | Stored/reflected XSS reaches the generic HTML sink. The UI helper maps the `html` prop directly to `innerHTML`; the AI chat renders `m.answer` through that sink. AI answers interpolate tenant-controlled product, customer, supplier, branch and branding fields. The SPA stores the bearer session token in `localStorage`, increasing the impact of script execution. | `web/js/ui.js` (`html` → `innerHTML`), `web/js/pages/ai.js`, `server/modules/ai.js`, `server/routes/settings.js`, `web/js/store.js`. Prior register records isolated stored and reflected XSS reproductions. | MJENGO must render untrusted values as text, use no unsafe HTML sinks, keep CSP active on document responses and avoid browser-readable bearer tokens. |
| **P1 — high** | Security documentation overstates static-document protection. The documented CSP/frame-ancestor protection is not consistently emitted on the SPA document response; the AI HTML sink is therefore not contained by the claimed policy. | `docs/SECURITY.md`, `server/app.js`, `web/index.html`, `web/js/ui.js`. | Verify actual response headers in browser acceptance; do not accept documentation as proof. |
| **P1 — high** | Backup verification is not a restore test and the tenant-boundary scan is incomplete. The verifier opens the archive and reads schema metadata; its scan checks only selected tables, ignores NULL tenant IDs and cross-tenant parent/child references, and repeats the same global query for each tenant. It can print `RESTORE_OK` without restoring into an isolated database or running SQLite integrity/foreign-key checks. | `scripts/backup.js`; prior register also identifies a false-positive backup assertion in `tests/commercial.test.js`. | Do not inherit the TAWA backup acceptance claim. MJENGO production requires a real isolated restore rehearsal and explicit tenant-integrity checks. |
| **P1 — high** | Application-level multi-tenant predicates are not backed by complete composite tenant foreign keys. Several parent/child relationships reference globally unique IDs without carrying the tenant key. Migration 007 adds nullable line-item tenant IDs and only fills them when NULL; it does not prevent a caller from supplying a mismatched non-NULL tenant ID or protect updates. | `server/db/migrations/002_catalog_inventory.sql` through `007_item_tenancy.sql`; `server/routes/catalog.js`, `server/routes/relationships.js`, `server/routes/procurement.js`, `server/routes/workforce.js`. | MJENGO uses composite business/run relations for payroll lines/events and explicit owner/tenant checks. Continue database-level tenant tests for every sensitive relation. |
| **P1 — high** | Trusting raw `X-Forwarded-For` permits IP spoofing against the in-memory per-process rate limiter when the deployment proxy does not strip client-supplied values. The documentation itself records the proxy requirement; it is not enforced by the application. | `server/core/auth.js`, `server/app.js`, `docs/SECURITY.md`. | Do not rely on client-supplied forwarding headers for security limits. Use trusted proxy configuration and shared throttling. |
| **P1 — high** | The TAWA money adapters and outbound payout module synthesize successful refund/payout references for sandbox, cash and manual-bank paths. Local status changes are not provider/bank confirmation. | `server/adapters/payments.js`, `server/modules/payouts.js`, `server/modules/payments.js`. | MJENGO must distinguish owner attestation from provider settlement; no live payment/refund/payout is claimed without verified provider evidence. |
| **P1 — high** | Inventory reservations are vulnerable to duplicate-line and concurrent reservation defects; the prior controlled reproduction reserved two units against one unit of stock. | `server/modules/inventory.js`, `server/routes/sales.js`, `server/db/migrations/002_catalog_inventory.sql`. | Do not port TAWA reservation code. MJENGO release must not alter POS inventory semantics; use transaction/conditional-update tests for any inventory integration. |
| **P1 — high** | Ledger invariants are incomplete: journal-line DELETE is not blocked, integrity verification can miss entries with no lines, and rounding/date-filter defects were reproduced in the prior audit. | `server/db/migrations/003_sales_money.sql`, `server/modules/ledger.js`. | Do not port TAWA ledger implementation. Preserve the existing JATA ERP accounting domain and its separate release gates. |
| **P1 — high** | Authentication and authorization defects in the original register remain material: the CSRF bypass reproduction, permanent lockout/DoS behavior, weak proxy trust, and incomplete role/permission matrix were not fixed by this audit. | `server/core/auth.js`, `server/core/rbac.js`, `server/routes/identity.js`. | Do not import TAWA auth/RBAC. MJENGO sensitive payroll/refund endpoints now require verified business ownership in the JATA app. |
| **P2 — medium** | Product/category/supplier and other parent-child references are not consistently tenant-validated at write time; several relationship lookups rely on global IDs without tenant predicates. | `server/routes/catalog.js`, `server/routes/relationships.js`, migrations 002–004. | Keep tenant validation in the JATA application and composite FK constraints in the database. |
| **P2 — medium** | TAWA documentation and source contain inconsistent operational claims: generated API documentation lists a different CSRF header than the browser client; backup docs call a file-open check a restore verification; release manifest reports 103 files while the current tracked source inventory is 106. | `scripts/gen-api-docs.js`, `docs/API.md`, `web/js/api.js`, `scripts/backup.js`, `release/manifest.json`. | Require evidence from executed tests and verified artifacts, not product documentation or manifest claims. |
| **NOT TESTED** | The binary release archive was not unpacked, and its manifest checksum was not independently recalculated during this pass. | `release/tawa-1.0.0-20260814.tar.gz`, `release/manifest.json`, `release/CHECKSUMS.txt`. | No TAWA archive is included in the MJENGO release candidate. |

## Source surfaces reviewed in the completion pass

- All 26 SPA page modules: accounting, admin, AI, alerts, analytics, automation, branches, brokers, credit, customers, dashboard, deliveries, expenses, inventory, marketing, orders, payments, payroll, POS, procurement, products, quotes, reports, settings, suppliers and workforce.
- Client runtime: API client, icon renderer, bootstrap/login/shell, hash router, session/brand store and shared UI helper.
- Database migrations 001–007, with particular attention to tenant-bearing foreign keys, money invariants, append-only records and line-item tenancy.
- Build, validation, packaging, backup and API-doc generation scripts; seed data and seed entrypoint; package/product/release manifests; Docker deployment files; README, architecture, API, security and audit documentation.
- Acceptance, commercial and invariant tests; admin, catalog and relationship route surfaces.
- Previously detailed server auth, tenancy, adapter, inventory, payment, payout, ledger, procurement, workforce and AI findings remain in the original 722-line coverage register.

## MJENGO implementation mapping

The source findings were used as negative design constraints and to strengthen the JATA-native MJENGO implementation:

1. Separate `MjengoSubscription` and `MjengoEntitlement` from POS/ERP entitlements.
2. Keep payment settlement bound to verified Paystack evidence; do not synthesize provider success.
3. Keep payroll as owner-entered preparation and an append-only event ledger; payment attestation is explicitly not provider confirmation.
4. Enforce business ownership on payroll reads/writes, payroll transitions and refunds.
5. Enforce composite `(runId, businessId)` database relations for payroll lines and events.
6. Treat payroll read failures as unavailable, never as an empty history.
7. Keep production migration, merge and deployment behind exact-head CI, browser, security, backup and target-verification gates.

## Security review and release acceptance

- TAWA source audit: **COMPLETE** (findings remain open in TAWA source; no TAWA remediation or release approval implied).
- MJENGO implementation hardening: **IN PROGRESS** on PR #160.
- Adversarial security pass in this session: **PERFORMED**, including the owner-only financial boundary and nested payroll relation review.
- Independent reviewer sign-off: **NOT TESTED / BLOCKED**. This execution context cannot truthfully label its own review independent; no separate authorized internal reviewer result is attached.
- Exact-head CI and PostgreSQL/browser acceptance: **PENDING**.
- Production database target, backup/restore evidence and migration rehearsal: **PENDING**.
- Production migration, merge and deployment: **NOT PERFORMED**. They remain authorized only after all required release gates pass.

**Acceptance decision: NOT ACCEPTED.** No production promotion is permitted while any required check is failed, pending or untested.

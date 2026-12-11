# Agent programme: owner decisions and acceptance matrix

Status: **ACCEPTANCE BLOCKED — DO NOT MERGE OR DEPLOY**. No entries below are approved policy. This record distinguishes business decisions from work engineering can continue without them. The repository is JATA AFTERCALL only.

## Owner decisions required before financial activation

| Decision | Owner input required | Current restriction |
|---|---|---|
| Rates and basis | Fixed/percentage rates, eligible amount, gross or net, taxes, discounts and rounding | No default rate or payable posting; evaluator fixtures are hypothetical |
| Earning and payment | Qualifying verified events, agent eligibility at the event, recurrence and earning versus payable timing | No verified event-to-ledger writer or payouts |
| Refunds and chargebacks | Full/partial reversal basis, timing, chargeback treatment and dispute resolution | Ledger storage primitives are not an integrated refund lifecycle |
| Caps, holds and thresholds | Caps, holding periods, thresholds, settlement and payout methods/timing | No approved values and no real payout activation |
| Attribution | Precedence/conflicts, attribution windows, consent, correction and expiration | Consented merchant attribution and provider-verified subscription-sale evidence implemented; correction/appeal policy and full commission linkage remain incomplete |
| Hierarchy | Whether recruitment is enabled, permissible relationships, subordinate scope and any compensation | No default multilevel compensation or hierarchy entitlement |
| Retention and privacy | Evidence, audit, personal-data retention, deletion/legal hold and recovery | Restrictive foreign keys and immutability guards require an approved deletion/recovery design |
| Privileged operations | Administrative authority, dual review, emergency access, adjustment and audit requirements | Admin audit foundations exist; exceptional financial adjustments are not implemented |

The owner's approval of policy is distinct from approval to enable a provider, use a real recipient, merge, migrate or deploy. No live activation is authorized by this record.

## Requirement-to-code-to-test matrix (starting head `44a13dfb7b8d091861a0a6b46e6487254ebe5bab`)

| Requirement | Code / existing evidence | Acceptance status and gap |
|---|---|---|
| Paystack transaction verification and signature | `app/api/paystack/verify/route.ts`, `app/api/paystack/webhook/route.ts`, `lib/paymentVerification.ts` | **BLOCKED** for programme: verified subscription-sale evidence is now persisted from the authoritative settlement path; the connected commission accrual writer remains absent; existing payment paths are not full commission E2E |
| Immutable commissions, partial/full reversals and reconciliation | `prisma/migrations/20261111000000_agent_commission_ledger`, `lib/agents/commission-{calculation,reconciliation}.ts`, `tests/prisma/agent-commission-ledger-postgres.test.ts` | **BLOCKED**: storage and hypothetical/read-only evaluators do not establish policy-approved posting, provider reconciliation or audited adjustments |
| Historical Nairobi reports and late data | `lib/agents/report-periods.ts`, report routes and `tests/prisma/agent-report-versions-postgres.test.ts` | **BLOCKED**: referral evidence only; historical eligibility, late financial events, automatic detection and over-5,000 bounded complete reports absent |
| Scheduler | `lib/agents/referral-report-scheduler*.ts`, cron route, scheduler PostgreSQL/security tests | **BLOCKED**: disabled hook, bounded pages, concurrency and stale-run fencing exist; retry exhaustion, retention and complete historical reporting are absent |
| Outbox and provider callbacks | `lib/agents/admin-notification-{event,claims}.ts`, notification operations route, `lib/messaging/meta-whatsapp-webhook.ts` and related tests | **BLOCKED**: enqueue/claims and a default-off worker with correlated callback event history now exist; controlled replay, audited operator recovery, complete status semantics and approved live provider integration remain incomplete |
| Agent journey and hierarchy authorization | Agent/referral/admin routes, `tests/prisma/agent-applications-postgres.test.ts`, agent security tests | **NOT TESTED** as a connected journey: no complete payment, commission, report and notification E2E or comprehensive hierarchy authorization |
| Native migrations and recovery | Candidate migration, Release Validation, POS/ERP workflows | **BLOCKED** for release: native CI checks ran on the starting head, but local native download fails TLS and a production-safe agent-specific rollback/forward-recovery plan is unverified |
| Six-viewport actual journey inspection | Premium Screenshots workflow and `docs/agents/evidence/` | **NOT TESTED**: earlier screenshots cover limited synthetic views; final connected agent/admin journey images were not independently inspected |
| Meta WhatsApp | `lib/messaging/meta-whatsapp*.ts`, Meta unit/webhook tests | **BLOCKED** for live: account, template, webhook, recipient and explicit controlled-test approval not established; mocks are not live evidence |

The five workflows on the starting head completed successfully: Candidate `41194093735`, Release `41194093774`, POS/ERP `41194093720`, Interactive `41194093707` and Premium `41194093785`. These results do not prove the missing agent-specific journey, provider acceptance or independent screenshot inspection.

## Control-plane owner decision and remaining acceptance gaps

On 2026-11-01 the owner explicitly approved DENY for all 90 role × capability cells. This is an approved all-DENY policy only: no ALLOW, Control grant, role assignment, permission, operational identity, provisioning or operational Control access is authorized. Separately, the owner authorized one temporary synthetic ordinary `User` solely inside the isolated disposable PostgreSQL database used by PR #78 CI; it has no Control grant/role and is discarded with the database. Exact role duties, positive access scope, MFA policy and enabled-console acceptance remain unresolved.

| Decision | Clarification required | Safe current boundary |
|---|---|---|
| Six-role action matrix | **Owner decision recorded 2026-11-01:** DENY for every one of the 90 canonical role/capability pairs. Any future ALLOW requires a separate exact owner decision and implementation authorization. Role duties remain tentative; no permission is inferred from role names. | All 90 runtime cells are DENY. `CONTROL_ROLE_POLICY_APPROVED=true` records the documented all-DENY decision only; `CONTROL_ROLE_ACCESS_ENABLED=false` remains the operational gate. No role grant or access is enabled. |
| Scope and platform-wide authority | Confirm whether each permission is tenant-scoped, platform-wide, or both; whether null scope requires additional approval/dual control; define treatment for payments without a business ID and cross-tenant incidents. | Tenant-keyed business, subscription, payment, ledger and audit reads filter to explicit business IDs. Unkeyed/global sources are unavailable to scoped grants. |
| MFA requirement and freshness | Identify which roles/actions require MFA, allowed authenticator/recovery mechanisms, re-verification interval, lockout/support procedure, and whether all control reads may be gated. | TOTP support is implemented; the current candidate gates all protected control reads/actions on a short-lived MFA session as a fail-closed provisional choice, not an owner-approved policy. Existing/enrolled credential recovery is deliberately unavailable without a reviewed process. |
| Initial grant and grant administration | Name the authorized grant provisioner and review/approval path; determine whether grants require two-person approval, maximum duration, revocation reason, and a tested recovery route. | The migration creates no privileged grants. No endpoint or UI can create/modify a grant. Only a separately controlled reviewed database process can provision one until owner-approved governance exists. |
| Session revocation scope | Confirm whether a control operator may revoke only their own sessions or other users' sessions, whether self-revocation should revoke all devices, and what incident-response workflow is required. | Implemented action revokes all sessions for the authenticated actor's own account, increments the existing durable session version, clears current cookies and writes an audit event. No ability to revoke another person's session. |
| Business suspension semantics | Confirm effects on publication, bookings, payments, subscriptions, agent/tenant relationships, notification and customer-facing messaging, and reinstatement preconditions. | Candidate changes only `Business.status` from its current allowed state to `SUSPENDED`, or from `SUSPENDED` to `ACTIVE`; it leaves publication and related records untouched, requires a reason/explicit confirmation, and audits the transition. This limited behavior requires owner review before production use. |
| Audit access and retention | Confirm who may view platform-wide versus tenant audit, treatment of actor identifiers and retention/legal-hold requirements, and whether sensitive reads must themselves be audited. | Audit rows are append-only via a PostgreSQL trigger; route filtering is scope-aware. No retention/deletion API or sensitive-read logging is included. |

No production admin account, role grant, migration, provider setting, message, payment, or user data was changed. The all-DENY policy decision is now approved, but this does not authorize grants. Obtain separate owner decisions and acceptance evidence before any ALLOW, MFA policy, bootstrap, suspension or recovery operation.

## 2026-11-01 implementation update — Control matrix and read-only operational records

The owner-approved all-DENY six-role matrix is recorded in `docs/agents/CONTROL_ROLE_ACTION_MATRIX.md` and rendered at `/control/policy`. The console links to the matrix. It separates the documented policy decision from runtime access, which remains disabled; responsibilities remain tentative and no role/action grant is assigned. No-grant/no-provisioning posture remains unchanged.

A guarded paginated read API, `/api/control/records?kind=subscriptions|payments|agents|commissions`, has been added for explicit `*.read` capabilities. It rechecks active grant rows under a transaction lock, tenant-filters subscription/payment/commission reads, requires platform-wide scope for agent applications without a tenant key, minimizes selected fields, withholds amounts/references/identity contact details, rejects out-of-scope cursors, and writes `CONTROL_RECORDS_READ` audit evidence. The console now renders these authoritative rows with loading, empty, error, and pagination states. No write/action endpoint for user/agent identity, payment, commission, communications recovery, provider configuration, or grant provisioning was added; these remain pending owner policy.

Unit tests cover matrix dimensions, explicit denial and scope boundaries, data minimization, cursor isolation, live grant recheck, and audit arguments. This is implementation evidence only. It does not establish authenticated six-role browser journeys, disposable-account provisioning, cross-tenant browser inspection, six viewport screenshots/recordings, independent accessibility review, or end-to-end PostgreSQL acceptance. Those criteria remain BLOCKED until an approved non-production provisioning path and owner policy exist; no production account or grant has been created. No merge, deployment, migration, provider action, payment, payout, customer message, or production change occurred.

The owner-approved policy is enforced in the application, not merely displayed: all 90 matrix cells are DENY. In source, `CONTROL_ROLE_POLICY_APPROVED` was used as the operational gate in `getControlIdentity()`, so setting that same value true alone would advance requests into grant evaluation. The implementation now separates the meanings: `CONTROL_ROLE_POLICY_APPROVED=true` records the documented denial decision only, while `CONTROL_ROLE_ACCESS_ENABLED=false` is the independent guard checked by `getControlIdentity()` before any grant lookup or MFA. Associated tests assert both values, all 90 denials and `POLICY_PENDING` behavior. `/control` renders the access-disabled state; `/control/policy` displays the approved denial matrix. No grant, permission or operational identity was provisioned.

## 2026-12-09 — SUPERSESSION NOTICE (owner directive OWNER-DIRECTIVE-2026-12-09-PROGRAMME)

The Platform Owner issued a directive on 2026-12-09 that authorizes the decisions, implementation,
evidence production and acceptance work needed to complete the 24 outstanding programme-completeness
items. It is recorded verbatim in `docs/agents/OWNER_DIRECTIVE_2026-12-09_FULL_PROGRAMME_COMPLETION.md`.

**This notice supersedes, for that scope only:**

- the `ACCEPTANCE BLOCKED — DO NOT MERGE OR DEPLOY` banner at the top of this document;
- each "Owner: …" decision request recorded in the requirement-to-code-to-test matrix and the
  control-plane decision table, to the extent those requests concern the 24 programme items.

**This notice does not supersede, and the prior text above remains in force for:**

- the recorded 2026-11-01 all-DENY six-role decision, which is an approved policy in its own right and
  is not reopened by this directive;
- the prohibition on creating production admin accounts, role grants, provider settings, live
  payments, outbound customer messages or user-data changes;
- the requirement that any future ALLOW in the control matrix needs its own exact owner decision.

The text above this notice is preserved unedited. It accurately describes the authority that existed
before 2026-12-09 and is retained for audit rather than rewritten. Where the two conflict within the
directive's scope, the directive controls; everywhere else, this document controls.


## Owner policy update — 2026-12-09

The Platform Owner subsequently approved the following agent commercial rules, which supersede conflicting unmerged proposals, including the historical 40% commission / ten-sales-per-month proposal:

- Sales eligibility: at least five qualifying subscription-plan sales per configured working day on average over the monthly assessment period.
- Commission: a hard maximum of 30% of each qualifying plan's eligible value. This is a ceiling, not a selected commission rate.
- Refund reversals: only after valid unsatisfactory-service grounds are established and evidenced.
- Reconciliation: after each working day.
- Complete authenticated agent journey review: after each month.
- Payout operations: monthly.
- Reporting: daily.

The detailed policy and its calculation, controls, implementation state and unresolved operational parameters are recorded in `docs/agents/AGENT_COMMERCIAL_POLICY_2026-12-09.md`. This decision does not by itself approve a commission rate, gross/net value basis, working-day calendar, refund reviewer/appeal policy, payout recipient, live provider activation, transfer, or production enablement. Those paths remain fail-closed until their requirements are implemented and separately verified.

## 2026-12-11 — Owner scope decision: D1 and D5 descoped from the current release

**Authority:** GITANYA KARIUKI (Platform Owner). **Decision:** APPROVE OPTION 2 — formal descope of
D1 and D5 from the current release. Full record: `docs/agents/DESCOPED_AUTOMATION_GATES_2026-12-11.md`.

This section records a **scope** decision. It is not an implementation, not a verification, and not an
acceptance that D1 or D5 work.

| Gate | Artefact | Status | Basis |
| --- | --- | --- | --- |
| D3 — WebSocket remediation | `ws` 8.23.1 pin | **VERIFIED AND SATISFIED** | Shipped by PR #159 (`1721dff`); `main` resolves `ws` 8.23.1, outside GHSA-37g9-w4hg-h9qr (`>=8.0.0 <8.23.0`). No further remediation authorised. |
| D1 — version-CAS trigger projection | `lib/automation/triggerProjection.ts` | **OWNER-ACCEPTED SCOPE EXCLUSION** | `AutomationWorkflow`, `AutomationWorkflowTrigger`, `lib/automation/workflow.ts` and all automation migrations are absent from `main`. Not implemented, not tested, not extractable in isolation. |
| D5 — rollback safeguards | `scripts/db/rollback-integration-programme.mjs` | **OWNER-ACCEPTED SCOPE EXCLUSION** | Migration `20261207000000_integration_programme` and tables `IntegrationAuditEvent`, `AutomationWorkflowRun`, `AutomationWorkflowStep`, `IntegrationEventRecord` are absent from `main`. Not implemented, not tested, not extractable in isolation. |

**Binding constraint:** D1 and D5 remain mandatory acceptance requirements for any future Automation
Engine release. They must not be reported as satisfied — by this programme or any successor — until
their concurrency, isolation and rollback tests run and pass against a real PostgreSQL carrying the
matching schema.

**Unchanged by this decision:** the 46 requirements in `docs/ADMIN_BUILDING_INSTRUCTIONS.md` and their
readiness records. D1/D5 were never records in that register, and this decision does not alter any of
them. Release scope only — no production change, no deploy, no rollback, no migration, no payment or
provider activation, and no waiver of future Automation Engine security gates.

## 2026-12-11 — Owner restoration of mandatory D1 and D5 gates for PR #157 Integration Programme

**Authority:** GITANYA KARIUKI (Platform Owner). **Scope:** PR #157 (`Integration Programme: Website Studio, Automation Engine, AI Front Desk`) reconciled onto `main` (`71aa736ca41473f14447fcd3a8f9316a06018cf9`). **Walkthrough:** `docs/agents/PR157-OWNER-ACCEPTANCE-WALKTHROUGH.md`.

Because PR #157 re-introduces the Automation Engine schema (`20261207000000_integration_programme`, `20261207120000_event_lease`), `lib/automation/triggerProjection.ts`, and `scripts/db/rollback-integration-programme.mjs`, the binding constraint recorded in `docs/agents/DESCOPED_AUTOMATION_GATES_2026-12-11.md` is now active and **D1 and D5 are restored as mandatory release gates** (superseding the non-automation PR #170 descope for this Integration Programme release):

| Gate | Mandatory Executable Proof | CI Gate Wiring |
| --- | --- | --- |
| D1 — Trigger projection concurrency & monotonic version-CAS | `node scripts/verification/native-concurrency-proof.mjs` + `npm run test:db:trigger-cas` against native PostgreSQL 18 (no PGlite substitution) | Mandatory job `automation-gates-d1-d5` inside `.github/workflows/release-validation.yml` (`release-gate` aggregate dependency) |
| D5 — Level-3 rollback audit-export gate & schema-qualified destructive drops | `npm run test:db:rollback-gate` against disposable PostgreSQL 18 schemas (explicit schema identifier validation, schema-qualified reads/drops, unregistration of both `20261207000000_integration_programme` and `20261207120000_event_lease`) | Mandatory job `automation-gates-d1-d5` inside `.github/workflows/release-validation.yml` (`release-gate` aggregate dependency) |
| AI Front Desk single-invocation orchestration | `lib/frontdesk-graph/orchestratedTurn.ts` invokes `handleAIFrontDeskTurn` once per orchestrated turn and injects that authoritative result into `buildFrontDeskGraph` inside the fail-soft boundary (`tests/unit/frontdesk-graph-runtime.test.ts`) | Verified in `migrations-pg18`, `schema-reconciliation-proposal`, and unit suites |

**Release boundary unchanged:** Live payment, WhatsApp, and Telnyx integrations remain unactivated; `AUTOMATION_WORKER_ENABLED` and `AI_FRONTDESK_GRAPH` stay disabled until post-merge runtime acceptance; no production migration or deployment may occur until every mandatory gate passes on the exact reconciled candidate SHA.


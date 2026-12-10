# Agent programme: owner decisions and acceptance matrix

Status: **ACCEPTANCE BLOCKED — DO NOT MERGE OR DEPLOY**. No entries below are approved policy. This record distinguishes business decisions from work engineering can continue without them. The repository is JATA AFTERCALL only.

## Owner decisions required before financial activation

| Decision | Owner input required | Current restriction |
|---|---|---|
| Rates and basis | Fixed/percentage rates, eligible amount, gross or net, taxes, discounts and rounding | No default rate or payable posting; evaluator fixtures are hypothetical |
| Earning and payment | Qualifying verified events, agent eligibility at the event, recurrence and earning versus payable timing | No verified event-to-ledger writer or payouts |
| Refunds and chargebacks | Full/partial reversal basis, timing, chargeback treatment and dispute resolution | Ledger storage primitives are not an integrated refund lifecycle |
| Caps, holds and thresholds | Caps, holding periods, thresholds, settlement and payout methods/timing | No approved values and no real payout activation |
| Attribution | Precedence/conflicts, attribution windows, consent, correction and expiration | Consented registration/application evidence only; no authoritative sale attribution |
| Hierarchy | Whether recruitment is enabled, permissible relationships, subordinate scope and any compensation | No default multilevel compensation or hierarchy entitlement |
| Retention and privacy | Evidence, audit, personal-data retention, deletion/legal hold and recovery | Restrictive foreign keys and immutability guards require an approved deletion/recovery design |
| Privileged operations | Administrative authority, dual review, emergency access, adjustment and audit requirements | Admin audit foundations exist; exceptional financial adjustments are not implemented |

The owner's approval of policy is distinct from approval to enable a provider, use a real recipient, merge, migrate or deploy. No live activation is authorized by this record.

## Requirement-to-code-to-test matrix (starting head `44a13dfb7b8d091861a0a6b46e6487254ebe5bab`)

| Requirement | Code / existing evidence | Acceptance status and gap |
|---|---|---|
| Paystack transaction verification and signature | `app/api/paystack/verify/route.ts`, `app/api/paystack/webhook/route.ts`, `lib/paymentVerification.ts` | **BLOCKED** for programme: verified settlement ingestion/attribution and a connected commission writer are absent; existing payment paths are not full commission E2E |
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


## Owner-approved commercial and operating rules — 2026-12-09

The Platform Owner has supplied the following policy decisions for the agent programme. These supersede conflicting unmerged proposals and must be implemented as a versioned, auditable policy. Approval of these rules does not itself authorize live provider activation, financial transfers, production data changes, deployment or bypass of release gates.

| Rule | Approved decision | Implementation boundary / remaining precision |
|---|---|---|
| Agent sales eligibility | At least **5 qualifying subscription-plan sales on average per working day**. | Evaluate over the monthly assessment period: qualifying paid plan sales divided by the configured working days in that period must be >= 5. Count distinct, provider-verified, non-refunded qualifying subscription sales; exclude applications, agent recruits, unpaid checkouts, duplicate events and non-plan payments. The authoritative working-day calendar/timezone and treatment of partial months must be configured and tested before activation. |
| Commission ceiling | Commission is **capped at 30% of the value of each qualifying plan**. | 30% is a hard maximum, not an instruction to pay exactly 30%. The effective rate, commission value basis (including treatment of VAT, discounts, fees and taxes), rounding and effective date require explicit versioned configuration. No accrual or payable posting may exceed the cap; fail closed if the effective rate or basis is unresolved. |
| Refund / reversal grounds | Reversal is subject to **valid unsatisfactory-service grounds**. | A refund request, chargeback notice or complaint alone is not sufficient. Require documented service complaint, evidence, reason code, review/decision, linkage to original payment and commission entry, and an idempotent audited reversal. Define reviewer authority, response windows, partial-refund treatment, appeal and treatment of provider-confirmed refunds before enabling financial reversals. |
| Financial reconciliation | Reconcile **after each working day**. | A durable idempotent close must compare provider-settled payments/refunds/transfers with internal payment and commission ledgers; report unmatched, duplicate, late, reversed and unresolved items. Working-day calendar, cut-off, retry, sign-off and exception ownership remain operational configuration. |
| Agent journey review | Complete authenticated agent journeys are reviewed **after every month**. | Monthly acceptance must exercise the full authenticated journey and role/tenant boundaries, including application, verification, activation, referral, qualifying sale, commission visibility, reports, payout status and privacy/account lifecycle. A monthly review does not replace per-change automated tests or security controls. |
| Payout operations | Payout operations occur **monthly**. | Monthly batch only; no automatic transfer until payee ownership, payable-balance calculation, approval authority, tax/withholding treatment, transfer integration, idempotency, failure recovery and provider reconciliation are implemented and explicitly enabled. |
| Daily reporting | **Daily reports are required.** | Daily report should separately show applications and active agents, qualifying plan sales and daily/monthly average against threshold, gross verified plan value, commission accrued/reversed/payable, refunds/disputes, reconciliation exceptions and payout status. Recipients, delivery channel, cut-off, retention and escalation are still to be configured. Never label application/referral registrations as sales. |

### Eligibility calculation invariant

For a completed monthly assessment period, average qualifying sales per working day = distinct qualifying subscription sales / configured working days. Eligibility requires a result >= 5. The numerator and denominator, timezone, period boundaries, late-arriving provider events, full/partial refunds and any approved exception must be persisted in the assessment evidence so the result can be reproduced. Do not silently substitute calendar days, elapsed days, business signup counts or a rolling daily average.

### Financial safety invariants

- Enforce the 30% maximum in the server-side policy evaluator and at the ledger-writing boundary; never trust browser-supplied rates or amounts.
- Keep accrual, reversal and payout records append-only and idempotent, with immutable policy version/snapshot and source-event identifiers.
- Do not backdate, silently edit or delete financial entries. Corrections use linked, audited compensating entries.
- Daily reconciliation exceptions block affected amounts from becoming payable until resolved; monthly payout batches exclude unresolved or disputed balances.
- Where a policy detail above is still marked unresolved, remain disabled/fail-closed rather than inventing a default.

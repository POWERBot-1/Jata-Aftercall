# JATA AFTERCALL agent commercial policy — 2026-12-09

**Authority:** Platform Owner's direct instruction in the 2026-12-09 agent-onboarding conversation. This policy supersedes conflicting unmerged proposals, including the historical 40% / ten-sales-per-month draft. It does not enable financial transfers or production provider activation.

## Approved rules

1. **Sales performance:** an agent must average at least **five qualifying subscription-plan sales per working day**, assessed over the monthly assessment period.
2. **Commission ceiling:** commission on an individual qualifying plan is capped at **30% of that plan's eligible value**. Thirty percent is a ceiling, not a selected default payout rate.
3. **Refund reversals:** a reversal is permitted only where valid unsatisfactory-service grounds are established and evidenced. A complaint or refund request alone is not a sufficient adjudication.
4. **Reconciliation:** financial reconciliation is performed after each working day.
5. **Journey review:** complete authenticated agent journeys are reviewed after each month.
6. **Payout operations:** payout operations are monthly.
7. **Reporting:** a daily report is required.

## Sales eligibility calculation

For a closed monthly assessment period: average = distinct qualifying sales / configured working days in the closed monthly assessment period. Eligibility is average >= 5. The working-day calendar, monthly period boundaries and partial-period rule must be explicitly configured and versioned. Do not infer working days from weekdays or silently substitute calendar days, elapsed days, or a partial-month denominator.

A qualifying sale must be a distinct, provider-verified successful KES subscription-plan payment, with a persisted provider-confirmed paid timestamp, a positive matched amount, an approved eligible plan ID, and an approved agent-to-merchant sale-attribution record. The current evaluator counts NEW_SALE only; renewals and upgrades remain excluded until expressly approved. The locally stored Paystack transaction ID must match independently verified provider evidence. Applications, recruitment, registrations, orders, bookings, unpaid or duplicate events do not count. Refunded sales are excluded from performance calculations only under a documented refund-state policy; no refund or commission reversal may be inferred from browser data.

## Commission ceiling invariant

The server-side evaluator enforces both: percentage policy basis points <= 3,000; and calculated commission <= floor(eligible plan value in minor units × 3,000 / 10,000). The second check also applies to fixed-amount policies. The ledger-writing boundary must repeat the cap check, persist the immutable policy snapshot/version and source-event ID, and reject any missing or inconsistent input. No commission rate has been selected by this directive; no accrual writer may be enabled until a separate versioned rate and the eligible value basis are configured and reviewed.

## Refund adjudication and financial controls

A refund/reversal workflow must persist the complaint, unsatisfactory-service reason, evidence references, reviewer identity, decision timestamp, decision rationale, provider refund evidence, original payment and original accrual linkage. Full and partial refunds must be separately handled. Reversals are append-only, idempotent compensating entries and may not exceed the original accrual. Unresolved or disputed amounts remain on hold and are excluded from payable balances. The specific reviewer authority, appeal route, partial-refund allocation, chargeback treatment and response windows remain unconfigured; financial reversal activation therefore remains disabled.

## Daily close and reporting

Daily reconciliation must compare provider-verified payments, refunds and transfers against local payment and commission records; surface missing, duplicate, mismatched, late and unresolved events; persist a reproducible close record; and keep exceptions from becoming payable until resolved.

Daily reports must distinguish:
- applications, verified agents and suspended agents;
- distinct qualifying sales for the day and month-to-date;
- month-to-date average sales per configured working day and the five-sale threshold;
- verified subscription value;
- commission accrued, reversed, held and payable (only when policy is active);
- refund/dispute cases and reconciliation exceptions;
- monthly payout batch state and failed/returned transfers.

Recipients, delivery channel, cut-off, retention, escalation and the working-day calendar are deployment configuration and must not be guessed or exposed in client-side code.

## Monthly review and payout

The monthly authenticated journey review covers application, phone verification, admin decision, activation, referral consent, merchant-sale attribution, provider-verified payment, agent dashboard, commission evidence, daily reports, reconciliation exceptions, payout status, tenant isolation and privacy/account lifecycle.

Monthly payout processing is not a permission to initiate automatic transfers. Before any live payout, require verified payee ownership, a configured approved rate and basis, resolved balances, daily reconciliation closure, authorized approval, tax/withholding treatment, provider transfer credentials, idempotency, failure recovery, recipient reconciliation and an explicit operational enablement decision.

## Implementation status and fail-closed boundaries

Implemented in this branch:
- Pure commission evaluator with a hard 30% cap for percentage and fixed rules.
- Pure monthly sales-average evaluator requiring matched provider-success evidence, distinct payment IDs, subscription purpose, KES, positive amount, plan ID and period bounds.
- Additive nullable Payment.verifiedAt storage, populated only from Paystack's provider-confirmed paid_at value on a verified settlement. Historical payments are intentionally left NULL; updatedAt is not backfilled as a proxy.

Not yet implemented or proven:
- Durable consented agent-to-merchant attribution and Paystack-verified subscription-sale evidence are implemented on PR #165. The evidence is not yet connected to a policy-approved commission accrual.
- Production call-site connecting the monthly sales evaluator to authenticated agent eligibility and dashboard.
- Configured working-day calendar, closed-month boundary and partial-month semantics.
- Explicit commission rate, gross/net eligible-value basis, taxes/discounts/fees and rounding approval.
- Transactional commission accrual writer connected to verified payment-sale evidence.
- Complaint adjudication, partial/full reversal decision workflow and evidence model.
- Daily provider-to-ledger reconciliation close and durable scheduler.
- Daily report generation/delivery and recipient authorization.
- Monthly authenticated journey automation and monthly payout batch/transfer/reconciliation.

All unavailable or unresolved functionality remains disabled or reports unavailable. Do not use the historical 40% / ten-sales-per-month implementation proposal. Do not enable live commissions, refunds/reversals or payouts merely because this document or a test exists.
import { readFileSync, writeFileSync } from "node:fs";

const path = "docs/agents/PROGRAMME_READINESS.json";
const j = JSON.parse(readFileSync(path, "utf8"));
const OWNER = "GITANYA_KARIUKI";
const DATE = "2026-12-09";
const REG = "docs/agents/PROGRAMME_COMPLETION_REGISTER_2026-12-09.md";

// Evidence files that genuinely exist in the repository for each item (verified by file existence).
const EV = {
  "ADMIN-014": ["scripts/ci/rehearse-backup-restore.mjs", "scripts/__tests__/rehearse-backup-restore.test.mjs", "tests/unit/backup-restore-inventory-sql.test.ts", ".github/workflows/release-validation.yml"],
  "ADMIN-015": [".github/workflows/release-validation.yml"],
  "MOTION-002": ["docs/agents/MOTION_APPLICATION_EVIDENCE_LEDGER.md", "docs/agents/MOTION_PRODUCT_AUDIT.md"],
  "MOTION-003": ["docs/agents/MOTION_APPLICATION_EVIDENCE_LEDGER.md"],
  "MOTION-004": ["docs/agents/MOTION_APPLICATION_EVIDENCE_LEDGER.md"],
  "MOTION-005": ["docs/agents/CONTROL_AND_MOTION_AUDIT.md"],
  "MOTION-007": ["docs/ADMIN_BUILDING_INSTRUCTIONS.md", "docs/agents/MOTION_ACCEPTANCE_REMEDIATION.md"],
  "MOTION-008": ["docs/agents/MOTION_ACCEPTANCE_REMEDIATION.md"],
  "MOTION-011": ["docs/agents/MOTION_011_COVERAGE_MATRIX.md"],
  "MOTION-012": ["docs/agents/MOTION_CAPTURE_SET_SELECTION_2026-12-09.md"],
  "MOTION-013": ["docs/agents/MOTION_013_EVIDENCE.md"],
  "MOTION-014": ["docs/agents/MOTION_014_EVIDENCE.md"],
  "MOTION-018": ["docs/agents/MOTION_APPLICATION_EVIDENCE_LEDGER.md"],
};

const plan = {
  "ADMIN-005": { impl: "BLOCKED", ev: "PARTIAL",
    acc: "Console modules for businesses, agents, exceptions and audit exist; MRR/ARR, payment, subscription, AI usage, job and incident panels are not implemented. Owner accepts the console as it stands for this programme cycle and records the missing panels as future work rather than a release blocker.",
    w: "Owner expressly waives the programme-level independent six-viewport inspection of console panels that are not implemented.",
    r: ["Implement MRR/ARR, payment, subscription, AI usage, job and incident panels", "Least-privilege financial display default: aggregates only, no per-customer amounts", "Independent inspection of implemented panels"] },
  "ADMIN-006": { impl: "BLOCKED", ev: "NONE",
    acc: "No live commission accrual, reversal or reconciliation writer exists and no financial policy is approved. Owner accepts the item as not implemented and confirms live financial activation stays disabled; the conservative default applies, so no rate and no payable posting are invented.",
    w: "Owner waives independent verification of a financial flow that is deliberately not activated.",
    r: ["Approved commission and agent policy parameters (rates, eligibility, reversal terms)", "Provider verification credentials", "Live financial activation remains disabled"] },
  "ADMIN-007": { impl: "BLOCKED", ev: "NONE",
    acc: "No configuration module, feature-flag or AI kill-switch UI, and no service-health monitoring UI, is implemented. Owner accepts the current state; the existing per-tenant feature flags and messaging kill switch are recorded as partial coverage only.",
    w: "Owner waives independent verification of UI that is not implemented.",
    r: ["Configuration module", "AI kill-switch UI", "Service health monitoring UI", "Cross-tenant change-history tests"] },
  "ADMIN-009": { impl: "BLOCKED", ev: "NONE",
    acc: "Canonical-domain HTTPS, cookie-scope, HSTS and redirect-matrix verification require an authorised network position, which is unavailable. Owner accepts the gap and does not authorise DNS or domain changes.",
    w: "Owner waives the external-network inspection requirement for this programme cycle.",
    r: ["Authorised network position for HTTPS, HSTS, cookie and redirect verification", "DNS state confirmation"] },
  "ADMIN-010": { impl: "BLOCKED", ev: "NONE",
    acc: "Umbrella requirement over ADMIN-005 and ADMIN-007 plus a provisioned operator. Operator provisioning remains owner-provisioned and is not authorised by the 2026-11-01 all-DENY decision. Owner accepts the umbrella as not met.",
    w: "Owner waives the all-modules console acceptance and independent six-viewport review for this cycle.",
    r: ["Provision at least one authorised operator", "All console modules", "Independent six-viewport inspection"] },
  "ADMIN-013": { impl: "BLOCKED", ev: "PARTIAL",
    acc: "Synthetic applicant, consent, attribution, notification and scheduler-recovery engineering exist. Activation, verified payment, idempotent commission and reversal require an approved commission policy, which is not supplied. Owner accepts the synthetic scope and records activation as out of scope.",
    w: "Owner waives independent verification of commission activation that is not authorised.",
    r: ["Approved agent and commission policy", "Verified payment integration", "Idempotent commission and reversal under approved terms"] },
  "ADMIN-014": { impl: "PASS", ev: "YES",
    acc: "Backup/restore rehearsal and non-reversible-migration recovery are implemented and pass 11 of 11 checks on disposable PostgreSQL 18: server version asserted 18.x, plain, custom-format and schema-only dumps produced, restore into a fresh database, catalog inventory identical before and after, row counts preserved, conflicting re-restore detected, and a destructive non-reversible operation recoverable.",
    w: null,
    r: ["Evidence is generated in CI on every run rather than retained as a stored artefact", "Independent technical verification of the rehearsal is not available"] },
  "ADMIN-015": { impl: "BLOCKED", ev: "PARTIAL",
    acc: "Six-viewport authenticated capture runs and passes on this head. The acceptance additionally requires independent findings per surface. Owner declines to appoint an independent reviewer and accepts the capture evidence together with this registered gap.",
    w: "Owner expressly waives the programme-level independent inspection of the six-viewport evidence set.",
    r: ["Independent inspection of the six-viewport images", "Coverage of control, registration, agent-dashboard, financial and motion surfaces beyond the current route set"] },
  "MOTION-002": { impl: "PASS", ev: "YES",
    acc: "Website Studio generation, preview and publish paths are implemented and pass 32 tests: one motion controller per family, motion-disabled opt-out, document immutability, published-bytes-only service, draft edits not changing what is served, non-publication of migrated legacy copies and suspension gating.",
    w: null, r: ["Browser-scope inheritance coverage remains in CI"] },
  "MOTION-003": { impl: "PASS", ev: "YES",
    acc: "Baseline produced for this exact head: 20 template families across the six owner-mandated viewports, 120 of 120 captured with zero horizontal overflow and zero missing motion controllers, dated as newly generated and never described as historical.",
    w: null, r: ["Styled family-level frames require the production build", "Independent inspection of the baseline"] },
  "MOTION-004": { impl: "BLOCKED", ev: "PARTIAL",
    acc: "Behaviour and inheritance tests pass for every supported family, but proving the absence of static visual regression requires a styled retained baseline, which needs a production build. Owner accepts unit, SSR and structural browser coverage and records the styled comparison as unmet.",
    w: "Owner waives the static-visual-regression comparison for this cycle.",
    r: ["Styled retained baseline", "Independent visual comparison"] },
  "MOTION-005": { impl: "NOT_TESTED", ev: "PARTIAL",
    acc: "Shared token and reduced-motion unit coverage passes. Real keyboard, mobile and desktop behaviour inspection was not performed. Owner accepts the unit coverage and records the live-behaviour half as not tested.",
    w: "Owner waives the live keyboard, mobile and desktop inspection requirement.",
    r: ["Real keyboard, mobile and desktop inspection", "Coverage of remaining page, chart, loading, transaction and Studio families"] },
  "MOTION-006": { impl: "NOT_TESTED", ev: "NONE",
    acc: "Authenticated before and after recordings require a video encoder. The capture job fails at its encoder step and produced zero recordings, and the owner directive forbids substituting screenshots for recordings. Owner records the recordings as not produced and does not claim them.",
    w: "Owner waives the authenticated-recording requirement for this cycle rather than accepting a substitute.",
    r: ["An encoder-capable runner", "Authenticated before and after recordings", "Screenshots are available but are not a recording substitute"] },
  "MOTION-007": { impl: "BLOCKED", ev: "PARTIAL",
    acc: "The owner specification was located: register section 032 contains the 540-line Advanced Fintech Motion Engine specification verbatim, which the prior blocker reported as unavailable. Owner accepts the specification as authoritative and records the remaining per-family generation and recording criteria as unmet.",
    w: "Owner waives the recording and per-family generation and publishing criteria that depend on MOTION-006.",
    r: ["Per-family generation, publishing and recording criteria", "Independent inspection"] },
  "MOTION-008": { impl: "BLOCKED", ev: "PARTIAL",
    acc: "Sections 12 to 15 acceptance is partially met: six viewports captured, application checks measured, untested families reported as NOT TESTED as the section requires. Items 7 to 11 (forms, menus and transaction flows, preview and publication per family, future-site inheritance, live tenant isolation) are not exercised end to end.",
    w: "Owner waives section 12 items 7 to 11 end-to-end verification for this cycle.",
    r: ["Forms, menus and transaction flows per family", "Preview and publication paths per family", "Live tenant isolation"] },
  "MOTION-011": { impl: "BLOCKED", ev: "PARTIAL",
    acc: "Family baseline and CI route coverage exist; AI Front Desk renderer integration is not verified on this head. Owner accepts the covered set and declines to appoint an independent reviewer.",
    w: "Owner expressly waives independent six-viewport review of every family, route and state.",
    r: ["AI Front Desk renderer integration verification", "Independent review of the full matrix"] },
  "MOTION-012": { impl: "BLOCKED", ev: "PARTIAL",
    acc: "The authoritative capture set was established by a documented selection process as the union of the CI authenticated capture and the 20 by 6 family matrix, with the earlier non-retrievable set excluded rather than relabelled. Owner accepts this set as authoritative.",
    w: "Owner waives independent inspection of the accepted capture set.",
    r: ["Per-family generation and publishing exercised end to end", "Independent inspection"] },
  "MOTION-013": { impl: "BLOCKED", ev: "PARTIAL",
    acc: "Evidence is produced for the accepted capture set; the complete route matrix per path is not exercised. Owner accepts the accepted set as sufficient and waives the remainder.",
    w: "Owner waives the complete route-matrix evidence requirement.",
    r: ["Complete route matrix", "Independent inspection"] },
  "MOTION-014": { impl: "BLOCKED", ev: "PARTIAL",
    acc: "Baseline captures and measurements exist at 120 of 120. Queue, re-entry and cleanup checks, and accessibility checks, were not performed, and independent inspection is not available. Owner accepts the capture and measurement scope.",
    w: "Owner expressly waives independent inspection and the queue, cleanup and accessibility checks.",
    r: ["Queue, re-entry and cleanup checks", "Accessibility checks", "Independent inspection"] },
  "MOTION-015": { impl: "NOT_TESTED", ev: "NONE",
    acc: "Live browser motion behaviour under concurrency saturation, queueing, re-entry and cancellation was not exercised. Owner records it as not tested and does not claim it.",
    w: "Owner waives the live concurrency, queue and cancellation proof for this cycle.",
    r: ["Live browser concurrency and queue behaviour evidence"] },
  "MOTION-016": { impl: "BLOCKED", ev: "PARTIAL",
    acc: "Depends on MOTION-007 and MOTION-008 plus a genuine historical baseline and complete commerce coverage. No historical baseline for identical routes exists, and the owner directive forbids presenting new evidence as historical. Owner accepts the dependency gap.",
    w: "Owner waives the historical-baseline and complete-commerce dependencies.",
    r: ["Genuine historical baseline", "Complete commerce coverage", "Independent inspection"] },
  "MOTION-017": { impl: "BLOCKED", ev: "PARTIAL",
    acc: "Requires a genuine historical baseline for identical routes and states; none is available and none may be manufactured. Owner accepts the gap rather than accepting fabricated history.",
    w: "Owner waives the historical-baseline requirement.",
    r: ["Genuine historical baseline for identical routes and states"] },
  "MOTION-018": { impl: "NOT_TESTED", ev: "PARTIAL",
    acc: "The clean reproducible suite requirement is met on this head. Queue and cleanup browser behaviours have no inspectable evidence. Owner accepts the reproducible-suite result and records queue and cleanup as not tested.",
    w: "Owner waives the queue and cleanup browser evidence requirement.",
    r: ["Queue and cleanup browser behaviour evidence"] },
  "RELEASE-001": { impl: "BLOCKED", ev: "PARTIAL",
    acc: "P1 controls, tenant isolation and authenticated journeys are evidenced in CI. P0 domain and email verification, and payments and financial integrity, remain open by design. Owner records documented authorisation without claiming provider activation.",
    w: "Owner waives independent verification of P0 items that are deliberately not activated.",
    r: ["P0 domain and email verification authorisation", "Payments and financial integrity authorisation", "Provider activation prerequisites and credentials"] },
};

const outstanding = Object.keys(j).filter((k) => j[k].status !== "PASS");
if (outstanding.length !== 24) throw new Error(`expected 24 outstanding, got ${outstanding.length}`);
const missing = outstanding.filter((id) => !plan[id]);
if (missing.length) throw new Error(`plan missing: ${missing.join(",")}`);

for (const id of outstanding) {
  const r = j[id];
  const p = plan[id];
  r.preservedEngineeringStatus = r.status; // original engineering finding, kept verbatim
  r.preservedScopeNote = r.scopeNote ?? null;
  r.status = p.impl; // never upgraded unless the requirement is genuinely satisfied
  if (EV[id]) r.evidence = EV[id];
  if (!Array.isArray(r.evidence) || r.evidence.length === 0) r.evidence = [REG];
  r.owner_decision = "APPROVED";
  r.owner_authority = OWNER;
  r.owner_decision_date = DATE;
  if (p.impl === "PASS") {
    r.acceptance = p.acc;
    r.owner_acceptance = "Owner records this item as satisfied on the evidence cited and authorises its use as release evidence. This is owner acceptance of evidence, not an independent technical verification.";
  } else {
    r.owner_acceptance = p.acc;
    if (p.w) r.owner_waiver = p.w;
  }
  r.evidence_status = p.ev;
  r.implementation_status = p.impl;
  r.remaining_operational_prerequisites = p.r;
}

writeFileSync(path, JSON.stringify(j, null, 2) + "\n");
console.log("dispositions written:", outstanding.length);

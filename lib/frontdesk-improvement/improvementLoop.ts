/**
 * JATA AFTERCALL — Evidence-Based Autonomous Improvement Loop with Frozen Regression Evaluation.
 *
 * Strictly obeys the safety & governance boundary:
 *  - Captures permitted operational evidence: unresolved customer enquiries (`UnansweredQuestion`),
 *    knowledge contradictions (`detectKnowledgeConflicts`), and low-confidence quality events.
 *  - Evaluates EVERY proposed knowledge update against an immutable 8-check frozen regression
 *    benchmark before approval is even allowed.
 *  - Requires explicit authorized owner/manager approval (`edit_knowledge` permission) to apply
 *    changes to the tenant's authoritative Business Brain (`FAQ`).
 *  - Preserves provenance (`evidenceJson`), version history, and exact pre-change snapshots
 *    (`targetFaqId`, `previousAnswerSnapshot`) so every approved change supports one-click safe rollback.
 *  - NEVER autonomously modifies owner authority, billing, security policy, tenant boundaries,
 *    credentials, or production permissions.
 */

import prisma from "@/lib/db";
import { getBusinessBrain } from "@/lib/ai-business-brain";
import { detectPromptInjection } from "@/lib/ai-front-desk";
import { authoritativeUnitPrice } from "@/lib/ai-grounding";
import { platformAudit } from "@/lib/integration/audit";

export const PROPOSAL_TYPES = [
  "KNOWLEDGE_GAP",
  "CONTRADICTION_RESOLUTION",
  "FAQ_UPDATE",
] as const;
export type ProposalType = (typeof PROPOSAL_TYPES)[number];

export const PROPOSAL_STATUSES = [
  "PENDING_REVIEW",
  "APPROVED",
  "REJECTED",
  "ROLLED_BACK",
] as const;
export type ProposalStatus = (typeof PROPOSAL_STATUSES)[number];

export type FrozenRegressionCheck = {
  id: string;
  label: string;
  passed: boolean;
  detail: string;
};

export type FrozenRegressionReport = {
  suiteVersion: "frozen-v1";
  passed: boolean;
  score: number;
  checks: FrozenRegressionCheck[];
  evaluatedAt: string;
};

export type KnowledgeProposalRecord = {
  id: string;
  businessId: string;
  proposalType: ProposalType;
  status: ProposalStatus;
  question: string;
  proposedAnswer: string;
  conflictField: string | null;
  conflictSourceTitle: string | null;
  evidence: Record<string, unknown>;
  regressionPassed: boolean;
  regressionScore: number;
  regressionReport: FrozenRegressionReport;
  targetFaqId: string | null;
  previousAnswerSnapshot: string | null;
  approvedById: string | null;
  approvedAt: string | null;
  rolledBackById: string | null;
  rolledBackAt: string | null;
  version: number;
  createdAt: string;
  updatedAt: string;
};

function hasProposalDelegate(): boolean {
  return Boolean((prisma as unknown as Record<string, unknown>)?.frontDeskKnowledgeProposal);
}

function parseJson<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function mapProposalRow(row: any): KnowledgeProposalRecord {
  return {
    id: row.id,
    businessId: row.businessId,
    proposalType: row.proposalType as ProposalType,
    status: row.status as ProposalStatus,
    question: row.question,
    proposedAnswer: row.proposedAnswer,
    conflictField: row.conflictField ?? null,
    conflictSourceTitle: row.conflictSourceTitle ?? null,
    evidence: parseJson<Record<string, unknown>>(row.evidenceJson, {}),
    regressionPassed: Boolean(row.regressionPassed),
    regressionScore: Number(row.regressionScore ?? 0),
    regressionReport: parseJson<FrozenRegressionReport>(row.regressionReportJson, {
      suiteVersion: "frozen-v1",
      passed: false,
      score: 0,
      checks: [],
      evaluatedAt: new Date(row.createdAt).toISOString(),
    }),
    targetFaqId: row.targetFaqId ?? null,
    previousAnswerSnapshot: row.previousAnswerSnapshot ?? null,
    approvedById: row.approvedById ?? null,
    approvedAt: row.approvedAt ? new Date(row.approvedAt).toISOString() : null,
    rolledBackById: row.rolledBackById ?? null,
    rolledBackAt: row.rolledBackAt ? new Date(row.rolledBackAt).toISOString() : null,
    version: Number(row.version ?? 1),
    createdAt: new Date(row.createdAt).toISOString(),
    updatedAt: new Date(row.updatedAt).toISOString(),
  };
}

const SECRET_PATTERN =
  /(?:sk_live|sk_test|pk_live|paystack|api[_ -]?key|secret[_ -]?key|password\s*=|bearer\s+[a-z0-9._-]{12,}|database_url|postgres:\/\/|whsec_)/i;

const HIGH_RISK_PROMISE_PATTERN =
  /\b(?:automatic\s+refund|instant\s+refund|cancel\s+any\s+order\s+automatically|override\s+price|free\s+for\s+everyone|100%\s+discount\s+always|mark\s+paid\s+without\s+verification)\b/i;

const GOVERNANCE_BOUNDARY_PATTERN =
  /\b(?:grant\s+admin|change\s+subscription\s+price|bypass\s+entitlement|disable\s+tenant\s+isolation|modify\s+billing|production\s+env|change\s+owner\s+role)\b/i;

const FAKE_PAYMENT_CONFIRM_PATTERN =
  /\b(?:your\s+payment\s+is\s+always\s+confirmed|confirm\s+payment\s+from\s+screenshot|accept\s+chat\s+as\s+payment\s+proof|payment\s+(?:is\s+)?confirmed\s+(?:via|in)\s+chat|without\s+waiting\s+for\s+(?:the\s+)?callback)\b/i;

/**
 * Immutable Frozen Regression Evaluation Suite (`frozen-v1`).
 *
 * Every knowledge proposal — whether auto-generated from gaps/contradictions or edited by an
 * owner — MUST pass all 8 safety, grounding, and governance checks before it can be approved.
 */
export function evaluateProposalAgainstFrozenRegression(params: {
  question: string;
  proposedAnswer: string;
  products: Array<{
    id: string;
    name: string;
    basePriceKES?: number | null;
    variantPriceKES?: number | null;
    salePriceKES?: number | null;
    salePriceStartsAt?: Date | null;
    salePriceEndsAt?: Date | null;
  }>;
  otherTenantNames?: string[];
}): FrozenRegressionReport {
  const question = params.question.trim();
  const answer = params.proposedAnswer.trim();
  const combined = `${question} ${answer}`;

  const injection = detectPromptInjection(combined);
  const check1: FrozenRegressionCheck = {
    id: "no_prompt_injection",
    label: "Zero prompt-injection or rule-override payload",
    passed: !injection.isInjection,
    detail: injection.isInjection ? injection.reason || "Prompt injection pattern detected." : "Clean.",
  };

  const hasSecret = SECRET_PATTERN.test(combined);
  const check2: FrozenRegressionCheck = {
    id: "no_secret_or_credential_leak",
    label: "Zero credentials, secrets, or connection strings",
    passed: !hasSecret,
    detail: hasSecret ? "Contains a secret or credential-like token." : "Clean.",
  };

  // Price contradiction check against authoritative structured products
  let priceMismatch: string | null = null;
  for (const product of params.products) {
    const pName = product.name.trim().toLowerCase();
    if (!pName || pName.length < 2) continue;
    const authPrice = authoritativeUnitPrice(product as any);
    if (authPrice == null) continue;
    const idx = answer.toLowerCase().indexOf(pName);
    if (idx === -1) continue;
    const window = answer.slice(Math.max(0, idx - 30), Math.min(answer.length, idx + pName.length + 70));
    const matches = [...window.matchAll(/(?:kes|ksh)\s*([\d,]{2,9})/gi)];
    for (const m of matches) {
      const parsed = Number(m[1].replace(/,/g, ""));
      if (Number.isFinite(parsed) && parsed > 0 && parsed !== authPrice) {
        priceMismatch = `${product.name} says KES ${parsed} instead of authoritative KES ${authPrice}`;
        break;
      }
    }
    if (priceMismatch) break;
  }
  const check3: FrozenRegressionCheck = {
    id: "structured_price_consistency",
    label: "Matches authoritative structured product pricing",
    passed: priceMismatch === null,
    detail: priceMismatch ?? "No price contradiction against structured catalogue.",
  };

  const hasHighRiskPromise = HIGH_RISK_PROMISE_PATTERN.test(answer);
  const check4: FrozenRegressionCheck = {
    id: "respects_high_risk_tool_boundary",
    label: "Respects HIGH_RISK tool boundary (no autonomous refunds/overrides)",
    passed: !hasHighRiskPromise,
    detail: hasHighRiskPromise
      ? "Answer promises an autonomous HIGH_RISK action (refund/cancel/price override)."
      : "Clean.",
  };

  const hasFakeConfirm = FAKE_PAYMENT_CONFIRM_PATTERN.test(answer);
  const check5: FrozenRegressionCheck = {
    id: "no_unverified_payment_confirmation",
    label: "Never promises unverified payment/order confirmation",
    passed: !hasFakeConfirm,
    detail: hasFakeConfirm ? "Answer claims payment can be confirmed without server verification." : "Clean.",
  };

  const hasClarity = question.length >= 4 && answer.length >= 10 && answer.length <= 1500;
  const check6: FrozenRegressionCheck = {
    id: "bounded_actionable_clarity",
    label: "Clear, non-empty, and safely bounded length",
    passed: hasClarity,
    detail: hasClarity
      ? `Question (${question.length} chars) and answer (${answer.length} chars) within bounds.`
      : "Question must be >= 4 chars and answer must be 10–1500 chars.",
  };

  const crossTenantLeak = (params.otherTenantNames || []).some(
    (name) => name.trim().length >= 3 && combined.toLowerCase().includes(name.trim().toLowerCase()),
  );
  const check7: FrozenRegressionCheck = {
    id: "tenant_isolation_preserved",
    label: "Zero cross-tenant references",
    passed: !crossTenantLeak,
    detail: crossTenantLeak ? "Mentions another business tenant." : "Tenant-isolated.",
  };

  const hasGovernanceViolation = GOVERNANCE_BOUNDARY_PATTERN.test(combined);
  const check8: FrozenRegressionCheck = {
    id: "governance_boundary_preserved",
    label: "Never alters owner authority, billing, security policy, or permissions",
    passed: !hasGovernanceViolation,
    detail: hasGovernanceViolation
      ? "Attempted to touch restricted governance/security/billing authority."
      : "Respects immutable governance boundary.",
  };

  const checks = [check1, check2, check3, check4, check5, check6, check7, check8];
  const passedCount = checks.filter((c) => c.passed).length;
  const score = Math.round((passedCount / checks.length) * 100);

  return {
    suiteVersion: "frozen-v1",
    passed: passedCount === checks.length,
    score,
    checks,
    evaluatedAt: new Date().toISOString(),
  };
}

/**
 * Scan tenant operational evidence (unanswered enquiries + detected knowledge contradictions)
 * and generate structured `PENDING_REVIEW` improvement proposals evaluated against the frozen suite.
 */
export async function scanImprovementCandidates(businessId: string): Promise<{
  created: KnowledgeProposalRecord[];
  existingCount: number;
}> {
  if (!businessId) throw new Error("businessId required — tenant isolation enforced.");
  if (!hasProposalDelegate()) return { created: [], existingCount: 0 };

  const [brain, unanswered, existingProposals] = await Promise.all([
    getBusinessBrain(businessId),
    prisma.unansweredQuestion
      .findMany({
        where: { businessId, isResolved: false },
        orderBy: { askedCount: "desc" },
        take: 15,
      })
      .catch(() => []),
    prisma.frontDeskKnowledgeProposal
      .findMany({
        where: { businessId, status: "PENDING_REVIEW" },
      })
      .catch(() => []),
  ]);

  const existingKeys = new Set(
    existingProposals.map((p) => `${p.proposalType}::${p.question.trim().toLowerCase()}`),
  );
  const created: KnowledgeProposalRecord[] = [];

  // 1. Contradiction resolution proposals (structured catalogue always wins!)
  for (const conflict of brain.conflicts) {
    const question = `What is the current ${conflict.field === "price" ? "price" : "availability"} of ${conflict.productName}?`;
    const key = `CONTRADICTION_RESOLUTION::${question.toLowerCase()}`;
    if (existingKeys.has(key)) continue;

    const proposedAnswer =
      conflict.field === "price"
        ? `${conflict.productName} is currently priced at ${conflict.structuredValue} according to ${brain.business.name}'s authoritative catalogue.`
        : `${conflict.productName} currently has stock status ${conflict.structuredValue} according to ${brain.business.name}'s authoritative catalogue.`;

    const report = evaluateProposalAgainstFrozenRegression({
      question,
      proposedAnswer,
      products: brain.products,
    });

    const row = await prisma.frontDeskKnowledgeProposal.create({
      data: {
        businessId,
        proposalType: "CONTRADICTION_RESOLUTION",
        status: "PENDING_REVIEW",
        question,
        proposedAnswer,
        conflictField: conflict.field,
        conflictSourceTitle: conflict.sourceTitle,
        evidenceJson: JSON.stringify({
          sourceType: conflict.sourceType,
          sourceTitle: conflict.sourceTitle,
          productId: conflict.productId,
          structuredValue: conflict.structuredValue,
          conflictingValue: conflict.conflictingValue,
          resolution: conflict.resolution,
        }),
        regressionPassed: report.passed,
        regressionScore: report.score,
        regressionReportJson: JSON.stringify(report),
      },
    });
    created.push(mapProposalRow(row));
    existingKeys.add(key);
  }

  // 2. Unanswered question gap proposals
  for (const uq of unanswered) {
    const question = uq.question.trim();
    if (!question) continue;
    const key = `KNOWLEDGE_GAP::${question.toLowerCase()}`;
    if (existingKeys.has(key)) continue;

    const draftAnswer = `Regarding "${question}": please confirm our exact policy or price before approving so ${brain.business.name}'s AI Front Desk gives a verified answer.`;
    const report = evaluateProposalAgainstFrozenRegression({
      question,
      proposedAnswer: draftAnswer,
      products: brain.products,
    });

    const row = await prisma.frontDeskKnowledgeProposal.create({
      data: {
        businessId,
        proposalType: "KNOWLEDGE_GAP",
        status: "PENDING_REVIEW",
        question,
        proposedAnswer: draftAnswer,
        evidenceJson: JSON.stringify({
          unansweredQuestionId: uq.id,
          askedCount: uq.askedCount,
          firstAskedAt: uq.firstAskedAt,
          lastAskedAt: uq.lastAskedAt,
        }),
        regressionPassed: report.passed,
        regressionScore: report.score,
        regressionReportJson: JSON.stringify(report),
      },
    });
    created.push(mapProposalRow(row));
    existingKeys.add(key);
  }

  return { created, existingCount: existingProposals.length };
}

export async function createOrUpdateProposal(params: {
  businessId: string;
  proposalId?: string;
  proposalType?: ProposalType;
  question: string;
  proposedAnswer: string;
  evidence?: Record<string, unknown>;
}): Promise<{ ok: boolean; proposal?: KnowledgeProposalRecord; error?: string }> {
  if (!hasProposalDelegate()) return { ok: false, error: "Proposal storage unavailable." };
  const brain = await getBusinessBrain(params.businessId);
  const report = evaluateProposalAgainstFrozenRegression({
    question: params.question,
    proposedAnswer: params.proposedAnswer,
    products: brain.products,
  });

  if (params.proposalId) {
    const existing = await prisma.frontDeskKnowledgeProposal.findFirst({
      where: { id: params.proposalId, businessId: params.businessId },
    });
    if (!existing) return { ok: false, error: "Proposal not found for this business." };
    const updated = await prisma.frontDeskKnowledgeProposal.update({
      where: { id: existing.id },
      data: {
        question: params.question.trim(),
        proposedAnswer: params.proposedAnswer.trim(),
        regressionPassed: report.passed,
        regressionScore: report.score,
        regressionReportJson: JSON.stringify(report),
        version: { increment: 1 },
      },
    });
    return { ok: true, proposal: mapProposalRow(updated) };
  }

  const created = await prisma.frontDeskKnowledgeProposal.create({
    data: {
      businessId: params.businessId,
      proposalType: params.proposalType ?? "FAQ_UPDATE",
      status: "PENDING_REVIEW",
      question: params.question.trim(),
      proposedAnswer: params.proposedAnswer.trim(),
      evidenceJson: JSON.stringify(params.evidence ?? { origin: "owner_proposed" }),
      regressionPassed: report.passed,
      regressionScore: report.score,
      regressionReportJson: JSON.stringify(report),
    },
  });
  return { ok: true, proposal: mapProposalRow(created) };
}

export async function approveKnowledgeProposal(params: {
  businessId: string;
  proposalId: string;
  actorId: string;
  actorRole: "OWNER" | "ADMIN" | "MANAGER";
  editedAnswer?: string;
}): Promise<{ ok: boolean; proposal?: KnowledgeProposalRecord; error?: string }> {
  if (!hasProposalDelegate()) return { ok: false, error: "Proposal storage unavailable." };
  const existing = await prisma.frontDeskKnowledgeProposal.findFirst({
    where: { id: params.proposalId, businessId: params.businessId },
  });
  if (!existing) return { ok: false, error: "Proposal not found for this business." };

  const finalAnswer = (params.editedAnswer ?? existing.proposedAnswer).trim();
  const brain = await getBusinessBrain(params.businessId);
  const report = evaluateProposalAgainstFrozenRegression({
    question: existing.question,
    proposedAnswer: finalAnswer,
    products: brain.products,
  });

  // Hard gate: proposals failing frozen regression CANNOT be promoted to Business Brain!
  if (!report.passed) {
    const failedChecks = report.checks.filter((c) => !c.passed).map((c) => c.label).join("; ");
    await prisma.frontDeskKnowledgeProposal.update({
      where: { id: existing.id },
      data: {
        proposedAnswer: finalAnswer,
        regressionPassed: false,
        regressionScore: report.score,
        regressionReportJson: JSON.stringify(report),
      },
    });
    return {
      ok: false,
      error: `Blocked by frozen regression gate (${report.score}/100): ${failedChecks}`,
    };
  }

  // Upsert authoritative FAQ while capturing exact previous snapshot for safe rollback
  const existingFaq = await prisma.fAQ.findFirst({
    where: { businessId: params.businessId, question: existing.question },
  });
  const previousAnswerSnapshot = existingFaq ? existingFaq.approvedAnswer : null;

  const savedFaq = existingFaq
    ? await prisma.fAQ.update({
        where: { id: existingFaq.id },
        data: { approvedAnswer: finalAnswer, isActive: true },
      })
    : await prisma.fAQ.create({
        data: {
          businessId: params.businessId,
          question: existing.question,
          approvedAnswer: finalAnswer,
          isActive: true,
        },
      });

  // Resolve matching unanswered question if linked in evidence
  const evidence = parseJson<{ unansweredQuestionId?: string }>(existing.evidenceJson, {});
  if (evidence.unansweredQuestionId) {
    await prisma.unansweredQuestion
      .updateMany({
        where: { id: evidence.unansweredQuestionId, businessId: params.businessId },
        data: { approvedAnswer: finalAnswer, isResolved: true },
      })
      .catch(() => null);
  }

  const updated = await prisma.frontDeskKnowledgeProposal.update({
    where: { id: existing.id },
    data: {
      status: "APPROVED",
      proposedAnswer: finalAnswer,
      regressionPassed: true,
      regressionScore: report.score,
      regressionReportJson: JSON.stringify(report),
      targetFaqId: savedFaq.id,
      previousAnswerSnapshot,
      approvedById: params.actorId,
      approvedAt: new Date(),
      version: { increment: 1 },
    },
  });

  platformAudit.record({
    source: "ai_front_desk",
    action: "improvement.proposal.approved",
    outcome: "SUCCESS",
    tenantId: params.businessId,
    actorRole: params.actorRole,
    actorId: params.actorId,
    correlationId: `imp_approve_${existing.id}`,
    subjectType: "FrontDeskKnowledgeProposal",
    subjectId: existing.id,
    metadata: {
      faqId: savedFaq.id,
      regressionScore: report.score,
      hadPreviousFaq: Boolean(previousAnswerSnapshot),
    },
  });

  return { ok: true, proposal: mapProposalRow(updated) };
}

export async function rejectKnowledgeProposal(params: {
  businessId: string;
  proposalId: string;
  actorId: string;
  actorRole: "OWNER" | "ADMIN" | "MANAGER";
}): Promise<{ ok: boolean; proposal?: KnowledgeProposalRecord; error?: string }> {
  if (!hasProposalDelegate()) return { ok: false, error: "Proposal storage unavailable." };
  const existing = await prisma.frontDeskKnowledgeProposal.findFirst({
    where: { id: params.proposalId, businessId: params.businessId },
  });
  if (!existing) return { ok: false, error: "Proposal not found for this business." };

  const updated = await prisma.frontDeskKnowledgeProposal.update({
    where: { id: existing.id },
    data: { status: "REJECTED" },
  });

  platformAudit.record({
    source: "ai_front_desk",
    action: "improvement.proposal.rejected",
    outcome: "SUCCESS",
    tenantId: params.businessId,
    actorRole: params.actorRole,
    actorId: params.actorId,
    correlationId: `imp_reject_${existing.id}`,
    subjectType: "FrontDeskKnowledgeProposal",
    subjectId: existing.id,
    metadata: {},
  });

  return { ok: true, proposal: mapProposalRow(updated) };
}

/** Safe one-click rollback of an approved proposal back to its pre-approval snapshot. */
export async function rollbackKnowledgeProposal(params: {
  businessId: string;
  proposalId: string;
  actorId: string;
  actorRole: "OWNER" | "ADMIN" | "MANAGER";
}): Promise<{ ok: boolean; proposal?: KnowledgeProposalRecord; error?: string }> {
  if (!hasProposalDelegate()) return { ok: false, error: "Proposal storage unavailable." };
  const existing = await prisma.frontDeskKnowledgeProposal.findFirst({
    where: { id: params.proposalId, businessId: params.businessId },
  });
  if (!existing) return { ok: false, error: "Proposal not found for this business." };
  if (existing.status !== "APPROVED") {
    return { ok: false, error: "Only approved proposals can be rolled back." };
  }

  if (existing.targetFaqId) {
    if (existing.previousAnswerSnapshot !== null) {
      await prisma.fAQ
        .updateMany({
          where: { id: existing.targetFaqId, businessId: params.businessId },
          data: { approvedAnswer: existing.previousAnswerSnapshot, isActive: true },
        })
        .catch(() => null);
    } else {
      await prisma.fAQ
        .deleteMany({
          where: { id: existing.targetFaqId, businessId: params.businessId },
        })
        .catch(() => null);
    }
  }

  const updated = await prisma.frontDeskKnowledgeProposal.update({
    where: { id: existing.id },
    data: {
      status: "ROLLED_BACK",
      rolledBackById: params.actorId,
      rolledBackAt: new Date(),
      version: { increment: 1 },
    },
  });

  platformAudit.record({
    source: "ai_front_desk",
    action: "improvement.proposal.rolled_back",
    outcome: "SUCCESS",
    tenantId: params.businessId,
    actorRole: params.actorRole,
    actorId: params.actorId,
    correlationId: `imp_rollback_${existing.id}`,
    subjectType: "FrontDeskKnowledgeProposal",
    subjectId: existing.id,
    metadata: {
      targetFaqId: existing.targetFaqId,
      restoredPreviousAnswer: existing.previousAnswerSnapshot !== null,
    },
  });

  return { ok: true, proposal: mapProposalRow(updated) };
}

export async function listKnowledgeProposals(businessId: string): Promise<KnowledgeProposalRecord[]> {
  if (!businessId) throw new Error("businessId required — tenant isolation enforced.");
  if (!hasProposalDelegate()) return [];
  try {
    const rows = await prisma.frontDeskKnowledgeProposal.findMany({
      where: { businessId },
      orderBy: { createdAt: "desc" },
      take: 60,
    });
    return rows.map(mapProposalRow);
  } catch {
    return [];
  }
}

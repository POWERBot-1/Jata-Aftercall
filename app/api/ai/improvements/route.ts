import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { assertBusinessRole, canAccessBusiness } from "@/lib/tenant";
import {
  approveKnowledgeProposal,
  createOrUpdateProposal,
  listKnowledgeProposals,
  rejectKnowledgeProposal,
  rollbackKnowledgeProposal,
  scanImprovementCandidates,
} from "@/lib/frontdesk-improvement/improvementLoop";
import { logAudit } from "@/lib/audit";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  try {
    const user = await getCurrentUser();
    if (!user) {
      return NextResponse.json({ error: "Authentication required." }, { status: 401 });
    }
    const { searchParams } = new URL(req.url);
    const businessId = searchParams.get("businessId")?.trim();
    if (!businessId) {
      return NextResponse.json({ error: "businessId required." }, { status: 400 });
    }
    const allowed = await canAccessBusiness(user.id, businessId, user.role);
    if (!allowed) {
      return NextResponse.json({ error: "Forbidden — tenant isolation enforced." }, { status: 403 });
    }

    const proposals = await listKnowledgeProposals(businessId);
    return NextResponse.json({
      businessId,
      proposals,
      summary: {
        total: proposals.length,
        pendingReview: proposals.filter((p) => p.status === "PENDING_REVIEW").length,
        approved: proposals.filter((p) => p.status === "APPROVED").length,
        rolledBack: proposals.filter((p) => p.status === "ROLLED_BACK").length,
        regressionPassing: proposals.filter((p) => p.regressionPassed).length,
      },
    });
  } catch (err: unknown) {
    console.error("[api/ai/improvements GET] Failed to load improvement proposals:", err);
    return NextResponse.json(
      { error: "Unable to load improvement proposals. Please try again." },
      { status: 500 },
    );
  }
}

export async function POST(req: Request) {
  try {
    const user = await getCurrentUser();
    if (!user) {
      return NextResponse.json({ error: "Authentication required." }, { status: 401 });
    }
    const body = await req.json().catch(() => ({}));
    const { businessId, action } = body || {};
    if (!businessId || typeof businessId !== "string") {
      return NextResponse.json({ error: "businessId required." }, { status: 400 });
    }

    const roleCheck = await assertBusinessRole({
      userId: user.id,
      businessId,
      userRole: user.role,
      action: "edit_knowledge",
    });
    if (!roleCheck.allowed) {
      return NextResponse.json({ error: "Forbidden — edit_knowledge permission required." }, { status: 403 });
    }

    const actorRole =
      roleCheck.role === "ADMIN" ? "ADMIN" : roleCheck.role === "MANAGER" ? "MANAGER" : "OWNER";

    if (action === "scan") {
      const result = await scanImprovementCandidates(businessId);
      const proposals = await listKnowledgeProposals(businessId);
      return NextResponse.json({ ...result, proposals });
    }

    if (action === "create" || action === "evaluate") {
      if (typeof body.question !== "string" || typeof body.proposedAnswer !== "string") {
        return NextResponse.json({ error: "question and proposedAnswer required." }, { status: 400 });
      }
      const res = await createOrUpdateProposal({
        businessId,
        proposalId: typeof body.proposalId === "string" ? body.proposalId : undefined,
        question: body.question,
        proposedAnswer: body.proposedAnswer,
      });
      if (!res.ok) return NextResponse.json({ error: res.error }, { status: 400 });
      return NextResponse.json({ proposal: res.proposal });
    }

    if (action === "approve") {
      if (typeof body.proposalId !== "string" || !body.proposalId) {
        return NextResponse.json({ error: "proposalId required." }, { status: 400 });
      }
      const res = await approveKnowledgeProposal({
        businessId,
        proposalId: body.proposalId,
        actorId: user.id,
        actorRole,
        editedAnswer: typeof body.editedAnswer === "string" ? body.editedAnswer : undefined,
      });
      if (!res.ok) return NextResponse.json({ error: res.error }, { status: 422 });
      await logAudit({
        actorId: user.id,
        action: "AI_KNOWLEDGE_PROPOSAL_APPROVED",
        targetType: "FRONTDESK_KNOWLEDGE_PROPOSAL",
        targetId: body.proposalId,
        newValue: {
          status: res.proposal?.status,
          regressionScore: res.proposal?.regressionScore,
          targetFaqId: res.proposal?.targetFaqId,
        },
        metadata: { businessId },
      });
      return NextResponse.json({ proposal: res.proposal });
    }

    if (action === "reject") {
      if (typeof body.proposalId !== "string" || !body.proposalId) {
        return NextResponse.json({ error: "proposalId required." }, { status: 400 });
      }
      const res = await rejectKnowledgeProposal({
        businessId,
        proposalId: body.proposalId,
        actorId: user.id,
        actorRole,
      });
      if (!res.ok) return NextResponse.json({ error: res.error }, { status: 404 });
      return NextResponse.json({ proposal: res.proposal });
    }

    if (action === "rollback") {
      if (typeof body.proposalId !== "string" || !body.proposalId) {
        return NextResponse.json({ error: "proposalId required." }, { status: 400 });
      }
      const res = await rollbackKnowledgeProposal({
        businessId,
        proposalId: body.proposalId,
        actorId: user.id,
        actorRole,
      });
      if (!res.ok) return NextResponse.json({ error: res.error }, { status: 400 });
      await logAudit({
        actorId: user.id,
        action: "AI_KNOWLEDGE_PROPOSAL_ROLLED_BACK",
        targetType: "FRONTDESK_KNOWLEDGE_PROPOSAL",
        targetId: body.proposalId,
        newValue: { status: res.proposal?.status },
        metadata: { businessId },
      });
      return NextResponse.json({ proposal: res.proposal });
    }

    return NextResponse.json(
      { error: "Valid action required: scan | create | evaluate | approve | reject | rollback." },
      { status: 400 },
    );
  } catch (err: unknown) {
    console.error("[api/ai/improvements POST] Improvement operation failed:", err);
    return NextResponse.json(
      { error: "Unable to complete improvement operation. Please try again." },
      { status: 500 },
    );
  }
}

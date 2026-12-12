import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { assertBusinessRole, canAccessBusiness } from "@/lib/tenant";
import {
  applyHumanHandoffAction,
  getDurableConversation,
} from "@/lib/frontdesk-memory/store";
import { logAudit } from "@/lib/audit";

export const dynamic = "force-dynamic";

const ALLOWED_ACTIONS = new Set(["takeover", "reply", "resolve", "return_to_ai"]);

export async function GET(
  req: Request,
  context: { params: Promise<{ id: string }> },
) {
  try {
    const user = await getCurrentUser();
    if (!user) {
      return NextResponse.json({ error: "Authentication required." }, { status: 401 });
    }
    const { id } = await context.params;
    const { searchParams } = new URL(req.url);
    const businessId = searchParams.get("businessId")?.trim();
    if (!businessId) {
      return NextResponse.json({ error: "businessId required." }, { status: 400 });
    }

    const allowed = await canAccessBusiness(user.id, businessId, user.role);
    if (!allowed) {
      return NextResponse.json({ error: "Forbidden — tenant isolation enforced." }, { status: 403 });
    }

    const conversation = await getDurableConversation(businessId, id);
    if (!conversation) {
      return NextResponse.json({ error: "Conversation not found." }, { status: 404 });
    }

    return NextResponse.json({ conversation });
  } catch (err: unknown) {
    console.error("[api/ai/conversations/[id]/handoff GET] Failed to load conversation:", err);
    return NextResponse.json(
      { error: "Unable to load conversation. Please try again." },
      { status: 500 },
    );
  }
}

export async function POST(
  req: Request,
  context: { params: Promise<{ id: string }> },
) {
  try {
    const user = await getCurrentUser();
    if (!user) {
      return NextResponse.json({ error: "Authentication required." }, { status: 401 });
    }

    const { id } = await context.params;
    const body = await req.json().catch(() => ({}));
    const { businessId, action, message, note } = body || {};

    if (!businessId || typeof businessId !== "string") {
      return NextResponse.json({ error: "businessId required." }, { status: 400 });
    }
    if (typeof action !== "string" || !ALLOWED_ACTIONS.has(action)) {
      return NextResponse.json(
        { error: "Valid action required: takeover | reply | resolve | return_to_ai." },
        { status: 400 },
      );
    }

    const roleCheck = await assertBusinessRole({
      userId: user.id,
      businessId,
      userRole: user.role,
      action: "manage_orders",
    });
    if (!roleCheck.allowed) {
      return NextResponse.json({ error: "Forbidden — insufficient permissions." }, { status: 403 });
    }

    const actorRole =
      roleCheck.role === "ADMIN"
        ? "ADMIN"
        : roleCheck.role === "MANAGER"
          ? "MANAGER"
          : roleCheck.role === "STAFF"
            ? "STAFF"
            : "OWNER";

    const result = await applyHumanHandoffAction({
      businessId,
      conversationId: id,
      actorId: user.id,
      actorRole,
      action: action as "takeover" | "reply" | "resolve" | "return_to_ai",
      message: typeof message === "string" ? message : undefined,
      note: typeof note === "string" ? note : undefined,
    });

    if (!result.ok) {
      const status = result.error?.includes("not found") ? 404 : 400;
      return NextResponse.json({ error: result.error || "Handoff action failed." }, { status });
    }

    await logAudit({
      actorId: user.id,
      action: `AI_HANDOFF_${action.toUpperCase()}`,
      targetType: "FRONTDESK_CONVERSATION",
      targetId: result.conversation?.id || id,
      newValue: {
        status: result.conversation?.status,
        aiPausedForThread: result.conversation?.aiPausedForThread,
        assignedHumanId: result.conversation?.assignedHumanId,
      },
      metadata: { businessId },
    });

    return NextResponse.json({ conversation: result.conversation });
  } catch (err: unknown) {
    console.error("[api/ai/conversations/[id]/handoff POST] Failed to apply handoff action:", err);
    return NextResponse.json(
      { error: "Unable to apply handoff action. Please try again." },
      { status: 500 },
    );
  }
}

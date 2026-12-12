import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { assertBusinessRole, canAccessBusiness } from "@/lib/tenant";
import {
  cancelFollowUpTask,
  drainFrontDeskFollowUps,
  listFollowUpTasks,
  scheduleFollowUpTask,
  type FollowUpStatus,
} from "@/lib/frontdesk-workflows/followUpEngine";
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
    const status = (searchParams.get("status")?.trim() || "ALL") as FollowUpStatus | "ALL";
    if (!businessId) {
      return NextResponse.json({ error: "businessId required." }, { status: 400 });
    }

    const allowed = await canAccessBusiness(user.id, businessId, user.role);
    if (!allowed) {
      return NextResponse.json({ error: "Forbidden — tenant isolation enforced." }, { status: 403 });
    }

    const tasks = await listFollowUpTasks(businessId, status);
    return NextResponse.json({ businessId, tasks });
  } catch (err: unknown) {
    console.error("[api/ai/followups GET] Failed to load follow-up tasks:", err);
    return NextResponse.json(
      { error: "Unable to load follow-up tasks. Please try again." },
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
      action: "manage_orders",
    });
    if (!roleCheck.allowed) {
      return NextResponse.json({ error: "Forbidden — insufficient permissions." }, { status: 403 });
    }

    const actorRole =
      roleCheck.role === "ADMIN" ? "ADMIN" : roleCheck.role === "MANAGER" ? "MANAGER" : "OWNER";

    if (action === "cancel") {
      if (!body.taskId || typeof body.taskId !== "string") {
        return NextResponse.json({ error: "taskId required." }, { status: 400 });
      }
      const res = await cancelFollowUpTask({
        businessId,
        taskId: body.taskId,
        actorId: user.id,
        actorRole,
      });
      if (!res.ok) return NextResponse.json({ error: res.error }, { status: 404 });
      return NextResponse.json({ task: res.task });
    }

    if (action === "drain") {
      const summary = await drainFrontDeskFollowUps({ businessId, workerId: `owner_${user.id}` });
      await logAudit({
        actorId: user.id,
        action: "AI_FOLLOWUPS_DRAINED",
        targetType: "FRONTDESK_FOLLOWUP",
        targetId: businessId,
        newValue: summary,
        metadata: { businessId },
      });
      return NextResponse.json({ summary });
    }

    // Default: schedule a new owner-authorized follow-up task
    const scheduledFor = body.scheduledFor ? new Date(body.scheduledFor) : new Date(Date.now() + 3600_000);
    const created = await scheduleFollowUpTask({
      businessId,
      conversationId: typeof body.conversationId === "string" ? body.conversationId : null,
      customerName: typeof body.customerName === "string" ? body.customerName : null,
      customerPhone: typeof body.customerPhone === "string" ? body.customerPhone : null,
      channel: typeof body.channel === "string" ? body.channel : "web_chat",
      purpose: typeof body.purpose === "string" ? body.purpose : "Follow-up",
      messageDraft: typeof body.messageDraft === "string" ? body.messageDraft : "",
      scheduledFor,
      consentVerified: Boolean(body.consentVerified),
      authorizedBy: "OWNER",
      idempotencyKey: typeof body.idempotencyKey === "string" ? body.idempotencyKey : undefined,
      actorId: user.id,
    });

    if (!created.ok) {
      return NextResponse.json({ error: created.error }, { status: 400 });
    }

    return NextResponse.json(
      { task: created.task, idempotent: created.idempotent },
      { status: created.idempotent ? 200 : 201 },
    );
  } catch (err: unknown) {
    console.error("[api/ai/followups POST] Follow-up operation failed:", err);
    return NextResponse.json(
      { error: "Unable to complete follow-up operation. Please try again." },
      { status: 500 },
    );
  }
}

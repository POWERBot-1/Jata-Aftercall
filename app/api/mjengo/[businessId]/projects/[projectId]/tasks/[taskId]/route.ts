import { NextResponse } from "next/server";
import prisma from "@/lib/db";
import { getSession } from "@/lib/auth";
import { requireMjengoOwner } from "@/lib/mjengo/access";
import { verifyMjengoOrigin } from "@/lib/mjengo/csrf";
import { rateLimit } from "@/lib/rate-limit";
import { MJENGO_TASK_STATUSES } from "@/lib/mjengo/projects";

export const dynamic = "force-dynamic";
const noStore = { "cache-control": "private, no-store" } as const;
function reply(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: noStore });
}
type Context = { params: Promise<{ businessId: string; projectId: string; taskId: string }> };
const transitions: Record<string, string[]> = {
  TODO: ["IN_PROGRESS", "BLOCKED", "DONE"],
  IN_PROGRESS: ["TODO", "BLOCKED", "DONE"],
  BLOCKED: ["TODO", "IN_PROGRESS"],
  DONE: [],
};

export async function PATCH(req: Request, context: Context) {
  const origin = verifyMjengoOrigin(req);
  if (!origin.ok) return reply({ error: `Origin check failed: ${origin.reason}` }, 403);
  const limit = rateLimit(req, { key: "mjengo-project-task-update", max: 60, windowMs: 60_000 });
  if (!limit.allowed) return reply({ error: "Too many task updates." }, 429);
  const { businessId: rawBusinessId, projectId: rawProjectId, taskId: rawTaskId } = await context.params;
  const businessId = String(rawBusinessId ?? "").trim();
  const projectId = String(rawProjectId ?? "").trim();
  const taskId = String(rawTaskId ?? "").trim();
  const session = await getSession();
  if (!session) return reply({ error: "Sign in to continue." }, 401);
  if (!process.env.DATABASE_URL) return reply({ error: "Database unavailable." }, 503);
  const gate = await requireMjengoOwner(businessId, session);
  if (!gate.ok) return reply({ error: gate.error }, gate.status);

  let body: any;
  try { body = await req.json(); } catch { return reply({ error: "Invalid JSON." }, 400); }
  const status = typeof body.status === "string" ? body.status : "";
  const expectedUpdatedAt = typeof body.expectedUpdatedAt === "string" ? new Date(body.expectedUpdatedAt) : null;
  if (!(MJENGO_TASK_STATUSES as readonly string[]).includes(status) ||
      !expectedUpdatedAt || Number.isNaN(expectedUpdatedAt.getTime())) {
    return reply({ error: "A valid task status and expected update version are required." }, 400);
  }

  try {
    const result = await prisma.$transaction(async (tx: any) => {
      const current = await tx.mjengoProjectTask.findFirst({
        where: { id: taskId, projectId, businessId },
        include: { project: { select: { status: true } } },
      });
      if (!current) return { kind: "missing" as const };
      if (["COMPLETED", "CANCELLED"].includes(current.project.status)) return { kind: "closed" as const };
      if (new Date(current.updatedAt).getTime() !== expectedUpdatedAt.getTime()) return { kind: "stale" as const };
      if (status !== current.status && !transitions[current.status]?.includes(status)) {
        return { kind: "transition" as const, currentStatus: current.status };
      }
      if (status === current.status) return { kind: "unchanged" as const, task: current };
      const changed = await tx.mjengoProjectTask.updateMany({
        where: { id: taskId, projectId, businessId, updatedAt: expectedUpdatedAt },
        data: { status, completedAt: status === "DONE" ? new Date() : null },
      });
      if (changed.count !== 1) return { kind: "stale" as const };
      const task = await tx.mjengoProjectTask.findFirst({ where: { id: taskId, projectId, businessId } });
      await tx.mjengoProjectEvent.create({
        data: {
          businessId, projectId, eventType: "PROJECT_TASK_STATUS_CHANGED", actorId: session.userId,
          metadataJson: JSON.stringify({ taskId, fromStatus: current.status, toStatus: status }),
        },
      });
      return { kind: "updated" as const, task };
    });
    if (result.kind === "missing") return reply({ error: "Project task not found." }, 404);
    if (result.kind === "closed") return reply({ error: "Task progress cannot change after project completion or cancellation." }, 409);
    if (result.kind === "stale") return reply({ error: "Task changed in another session. Refresh before updating." }, 409);
    if (result.kind === "transition") return reply({ error: `Task cannot move from ${result.currentStatus} to ${status}.` }, 409);
    return reply({ task: result.task, unchanged: result.kind === "unchanged" });
  } catch {
    return reply({ error: "Task progress could not be updated." }, 503);
  }
}

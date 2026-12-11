import { NextResponse } from "next/server";
import prisma from "@/lib/db";
import { getSession } from "@/lib/auth";
import { requireMjengoOwner } from "@/lib/mjengo/access";
import { verifyMjengoOrigin } from "@/lib/mjengo/csrf";
import { rateLimit } from "@/lib/rate-limit";
import { MJENGO_PROJECT_STATUSES } from "@/lib/mjengo/projects";

export const dynamic = "force-dynamic";
const noStore = { "cache-control": "private, no-store" } as const;
function reply(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: noStore });
}
type Context = { params: Promise<{ businessId: string; projectId: string }> };

const transitions: Record<string, string[]> = {
  PLANNED: ["ACTIVE", "ON_HOLD", "CANCELLED"],
  ACTIVE: ["ON_HOLD", "COMPLETED", "CANCELLED"],
  ON_HOLD: ["ACTIVE", "CANCELLED"],
  COMPLETED: [],
  CANCELLED: [],
};

export async function PATCH(req: Request, context: Context) {
  const origin = verifyMjengoOrigin(req);
  if (!origin.ok) return reply({ error: `Origin check failed: ${origin.reason}` }, 403);
  const limit = rateLimit(req, { key: "mjengo-project-update", max: 30, windowMs: 60_000 });
  if (!limit.allowed) return reply({ error: "Too many project updates." }, 429);
  const { businessId: rawBusinessId, projectId: rawProjectId } = await context.params;
  const businessId = String(rawBusinessId ?? "").trim();
  const projectId = String(rawProjectId ?? "").trim();
  const session = await getSession();
  if (!session) return reply({ error: "Sign in to continue." }, 401);
  if (!process.env.DATABASE_URL) return reply({ error: "Database unavailable." }, 503);
  const gate = await requireMjengoOwner(businessId, session);
  if (!gate.ok) return reply({ error: gate.error }, gate.status);

  let body: any;
  try { body = await req.json(); } catch { return reply({ error: "Invalid JSON." }, 400); }
  const status = typeof body.status === "string" ? body.status : "";
  const expectedUpdatedAt = typeof body.expectedUpdatedAt === "string" ? new Date(body.expectedUpdatedAt) : null;
  if (!(MJENGO_PROJECT_STATUSES as readonly string[]).includes(status) ||
      !expectedUpdatedAt || Number.isNaN(expectedUpdatedAt.getTime())) {
    return reply({ error: "A valid project status and expected update version are required." }, 400);
  }

  try {
    const result = await prisma.$transaction(async (tx: any) => {
      const current = await tx.mjengoProject.findFirst({ where: { id: projectId, businessId } });
      if (!current) return { kind: "missing" as const };
      if (new Date(current.updatedAt).getTime() !== expectedUpdatedAt.getTime()) return { kind: "stale" as const };
      if (status !== current.status && !transitions[current.status]?.includes(status)) {
        return { kind: "transition" as const, currentStatus: current.status };
      }
      if (status === "COMPLETED" && current.status !== "COMPLETED") {
        const unfinishedTasks = await tx.mjengoProjectTask.count({
          where: { businessId, projectId, status: { not: "DONE" } },
        });
        if (unfinishedTasks > 0) return { kind: "incomplete" as const, unfinishedTasks };
      }
      if (status === current.status) return { kind: "unchanged" as const, project: current };
      const data: Record<string, unknown> = { status, updatedById: session.userId };
      if (status === "ACTIVE" && !current.actualStartAt) data.actualStartAt = new Date();
      if (status === "COMPLETED") data.actualEndAt = new Date();
      const changed = await tx.mjengoProject.updateMany({
        where: { id: projectId, businessId, updatedAt: expectedUpdatedAt },
        data,
      });
      if (changed.count !== 1) return { kind: "stale" as const };
      const project = await tx.mjengoProject.findFirst({ where: { id: projectId, businessId } });
      await tx.mjengoProjectEvent.create({
        data: {
          businessId, projectId, eventType: "PROJECT_STATUS_CHANGED", actorId: session.userId,
          metadataJson: JSON.stringify({ fromStatus: current.status, toStatus: status }),
        },
      });
      return { kind: "updated" as const, project };
    });
    if (result.kind === "missing") return reply({ error: "Project not found." }, 404);
    if (result.kind === "stale") return reply({ error: "Project changed in another session. Refresh before updating." }, 409);
    if (result.kind === "transition") return reply({ error: `Project cannot move from ${result.currentStatus} to ${status}.` }, 409);
    if (result.kind === "incomplete") return reply({ error: `Complete or cancel the ${result.unfinishedTasks} remaining task(s) before completing this project.` }, 409);
    return reply({ project: result.project, unchanged: result.kind === "unchanged" });
  } catch {
    return reply({ error: "Project status could not be updated." }, 503);
  }
}

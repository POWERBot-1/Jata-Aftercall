import { NextResponse } from "next/server";
import prisma from "@/lib/db";
import { getSession } from "@/lib/auth";
import { requireMjengoOwner } from "@/lib/mjengo/access";
import { verifyMjengoOrigin } from "@/lib/mjengo/csrf";
import { rateLimit } from "@/lib/rate-limit";
import { MJENGO_TASK_PRIORITIES, parsePositiveInteger, parseProjectDate, safeProjectText } from "@/lib/mjengo/projects";

export const dynamic = "force-dynamic";
const noStore = { "cache-control": "private, no-store" } as const;
function reply(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: noStore });
}
type Context = { params: Promise<{ businessId: string; projectId: string }> };

export async function POST(req: Request, context: Context) {
  const origin = verifyMjengoOrigin(req);
  if (!origin.ok) return reply({ error: `Origin check failed: ${origin.reason}` }, 403);
  const limit = rateLimit(req, { key: "mjengo-project-task-create", max: 40, windowMs: 60_000 });
  if (!limit.allowed) return reply({ error: "Too many task requests." }, 429);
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
  const title = safeProjectText(body.title, 120, true);
  const description = safeProjectText(body.description, 2000);
  const assignedToName = safeProjectText(body.assignedToName, 120);
  const priority = typeof body.priority === "string" ? body.priority : "NORMAL";
  const estimatedCostKES = parsePositiveInteger(body.estimatedCostKES ?? 0, true);
  const plannedStartAt = parseProjectDate(body.plannedStartAt);
  const dueAt = parseProjectDate(body.dueAt);
  if (!title || description === undefined || assignedToName === undefined ||
      !(MJENGO_TASK_PRIORITIES as readonly string[]).includes(priority) ||
      estimatedCostKES === null || plannedStartAt === undefined || dueAt === undefined) {
    return reply({ error: "Task fields are invalid. Check title, priority, dates and estimated cost." }, 400);
  }
  if (plannedStartAt && dueAt && dueAt < plannedStartAt) {
    return reply({ error: "Task due date must be on or after its planned start date." }, 400);
  }

  try {
    const result = await prisma.$transaction(async (tx: any) => {
      const project = await tx.mjengoProject.findFirst({ where: { id: projectId, businessId }, select: { id: true, status: true } });
      if (!project) return { kind: "missing" as const };
      if (["COMPLETED", "CANCELLED"].includes(project.status)) return { kind: "closed" as const };
      const task = await tx.mjengoProjectTask.create({
        data: {
          businessId, projectId, title, description, assignedToName, priority,
          estimatedCostKES, plannedStartAt, dueAt, createdById: session.userId,
        },
      });
      await tx.mjengoProjectEvent.create({
        data: {
          businessId, projectId, eventType: "PROJECT_TASK_CREATED", actorId: session.userId,
          metadataJson: JSON.stringify({ taskId: task.id, title, priority, estimatedCostKES }),
        },
      });
      return { kind: "created" as const, task };
    });
    if (result.kind === "missing") return reply({ error: "Project not found." }, 404);
    if (result.kind === "closed") return reply({ error: "Tasks cannot be added to a completed or cancelled project." }, 409);
    return reply({ task: result.task }, 201);
  } catch {
    return reply({ error: "Project task could not be saved." }, 503);
  }
}

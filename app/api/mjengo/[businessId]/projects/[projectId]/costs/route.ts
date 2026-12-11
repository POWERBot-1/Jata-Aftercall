import { NextResponse } from "next/server";
import prisma from "@/lib/db";
import { getSession } from "@/lib/auth";
import { requireMjengoOwner } from "@/lib/mjengo/access";
import { verifyMjengoOrigin } from "@/lib/mjengo/csrf";
import { rateLimit } from "@/lib/rate-limit";
import { MJENGO_PROJECT_COST_CATEGORIES, parsePositiveInteger, parseProjectDate, safeProjectText } from "@/lib/mjengo/projects";

export const dynamic = "force-dynamic";
const noStore = { "cache-control": "private, no-store" } as const;
function reply(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: noStore });
}
type Context = { params: Promise<{ businessId: string; projectId: string }> };

export async function POST(req: Request, context: Context) {
  const origin = verifyMjengoOrigin(req);
  if (!origin.ok) return reply({ error: `Origin check failed: ${origin.reason}` }, 403);
  const limit = rateLimit(req, { key: "mjengo-project-cost-create", max: 40, windowMs: 60_000 });
  if (!limit.allowed) return reply({ error: "Too many project cost requests." }, 429);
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
  const category = typeof body.category === "string" ? body.category : "";
  const description = safeProjectText(body.description, 1000, true);
  const amountKES = parsePositiveInteger(body.amountKES);
  const occurredAt = parseProjectDate(body.occurredAt);
  const reference = safeProjectText(body.reference, 120);
  const idempotencyKey = typeof body.idempotencyKey === "string" ? body.idempotencyKey.trim() : "";
  if (!(MJENGO_PROJECT_COST_CATEGORIES as readonly string[]).includes(category) ||
      !description || amountKES === null || occurredAt === undefined || reference === undefined ||
      !/^[A-Za-z0-9:_-]{12,120}$/.test(idempotencyKey)) {
    return reply({ error: "Cost fields are invalid. Use a supported category, description, positive KES amount and idempotency key." }, 400);
  }

  try {
    const result = await prisma.$transaction(async (tx: any) => {
      const project = await tx.mjengoProject.findFirst({ where: { id: projectId, businessId }, select: { id: true, status: true } });
      if (!project) return { kind: "missing" as const };
      if (["COMPLETED", "CANCELLED"].includes(project.status)) return { kind: "closed" as const };
      const cost = await tx.mjengoProjectCost.create({
        data: { businessId, projectId, category, description, amountKES, occurredAt: occurredAt ?? new Date(), reference, idempotencyKey, recordedById: session.userId },
      });
      await tx.mjengoProjectEvent.create({
        data: {
          businessId, projectId, eventType: "PROJECT_COST_RECORDED", actorId: session.userId,
          metadataJson: JSON.stringify({ costId: cost.id, category, amountKES }),
        },
      });
      return { kind: "created" as const, cost };
    });
    if (result.kind === "missing") return reply({ error: "Project not found." }, 404);
    if (result.kind === "closed") return reply({ error: "Costs cannot be added to a completed or cancelled project." }, 409);
    return reply({ cost: result.cost }, 201);
  } catch (error: any) {
    if (error?.code === "P2002") {
      const existing = await (prisma as any).mjengoProjectCost.findUnique({
        where: { businessId_idempotencyKey: { businessId, idempotencyKey } },
      }).catch(() => null);
      const sameRequest = existing &&
        existing.projectId === projectId &&
        existing.category === category &&
        existing.description === description &&
        Number(existing.amountKES) === amountKES &&
        (existing.reference ?? null) === reference &&
        (!occurredAt || new Date(existing.occurredAt).getTime() === occurredAt.getTime());
      if (sameRequest) return reply({ cost: existing, replayed: true }, 200);
      return reply({ error: "This cost idempotency key was already used for a different record." }, 409);
    }
    return reply({ error: "Project cost could not be recorded." }, 503);
  }
}

import { NextResponse } from "next/server";
import prisma from "@/lib/db";
import { getSession } from "@/lib/auth";
import { requireMjengoAccess, requireMjengoOwner } from "@/lib/mjengo/access";
import { verifyMjengoOrigin } from "@/lib/mjengo/csrf";
import { rateLimit } from "@/lib/rate-limit";
import { loadMjengoProjects, parsePositiveInteger, parseProjectDate, safeProjectText } from "@/lib/mjengo/projects";
import { assertBusinessRole } from "@/lib/tenant";

export const dynamic = "force-dynamic";
const noStore = { "cache-control": "private, no-store" } as const;
function reply(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: noStore });
}

type Context = { params: Promise<{ businessId: string }> };

export async function GET(_req: Request, context: Context) {
  const { businessId: raw } = await context.params;
  const businessId = String(raw ?? "").trim();
  const session = await getSession();
  if (!session) return reply({ error: "Sign in to continue." }, 401);
  const gate = await requireMjengoAccess(businessId, session);
  if (!gate.ok) return reply({ error: gate.error }, gate.status);
  const financeGate = await assertBusinessRole({ userId: session.userId, businessId, userRole: session.role, action: "manage_billing" });
  const result = await loadMjengoProjects(businessId, { includeFinancials: financeGate.allowed });
  if (!result.available) return reply({ error: "Project records are temporarily unavailable." }, 503);
  return reply({ businessId, canViewFinancials: financeGate.allowed, projects: result.projects });
}

export async function POST(req: Request, context: Context) {
  const origin = verifyMjengoOrigin(req);
  if (!origin.ok) return reply({ error: `Origin check failed: ${origin.reason}` }, 403);
  const limit = rateLimit(req, { key: "mjengo-project-create", max: 20, windowMs: 60_000 });
  if (!limit.allowed) return reply({ error: "Too many project requests." }, 429);
  const { businessId: raw } = await context.params;
  const businessId = String(raw ?? "").trim();
  const session = await getSession();
  if (!session) return reply({ error: "Sign in to continue." }, 401);
  if (!process.env.DATABASE_URL) return reply({ error: "Database unavailable." }, 503);
  const gate = await requireMjengoOwner(businessId, session);
  if (!gate.ok) return reply({ error: gate.error }, gate.status);

  let body: any;
  try { body = await req.json(); } catch { return reply({ error: "Invalid JSON." }, 400); }
  const name = safeProjectText(body.name, 120, true);
  const description = safeProjectText(body.description, 4000);
  const clientName = safeProjectText(body.clientName, 120);
  const siteAddress = safeProjectText(body.siteAddress, 500);
  const rawCode = safeProjectText(body.code, 32);
  const code = rawCode === null ? null : rawCode;
  const budgetKES = parsePositiveInteger(body.budgetKES ?? 0, true);
  const plannedStartAt = parseProjectDate(body.plannedStartAt);
  const plannedEndAt = parseProjectDate(body.plannedEndAt);
  if (!name || description === undefined || clientName === undefined || siteAddress === undefined ||
      rawCode === undefined || budgetKES === null || plannedStartAt === undefined || plannedEndAt === undefined) {
    return reply({ error: "Project fields are invalid. Check the name, dates, KES budget and text lengths." }, 400);
  }
  if (code && !/^[A-Za-z0-9_-]{2,32}$/.test(code)) {
    return reply({ error: "Project code must be 2–32 letters, numbers, dashes or underscores." }, 400);
  }
  if (plannedStartAt && plannedEndAt && plannedEndAt < plannedStartAt) {
    return reply({ error: "Planned end date must be on or after the planned start date." }, 400);
  }

  try {
    const project = await prisma.$transaction(async (tx: any) => {
      const created = await tx.mjengoProject.create({
        data: {
          businessId, name, code, description, clientName, siteAddress,
          budgetKES, plannedStartAt, plannedEndAt, status: "PLANNED",
          createdById: session.userId, updatedById: session.userId,
        },
      });
      await tx.mjengoProjectEvent.create({
        data: {
          businessId, projectId: created.id, eventType: "PROJECT_CREATED", actorId: session.userId,
          metadataJson: JSON.stringify({ name, code, budgetKES }),
        },
      });
      return created;
    });
    return reply({ project }, 201);
  } catch (error: any) {
    if (error?.code === "P2002") return reply({ error: "That project code is already in use for this business." }, 409);
    return reply({ error: "Project could not be saved. No payment or external action was initiated." }, 503);
  }
}

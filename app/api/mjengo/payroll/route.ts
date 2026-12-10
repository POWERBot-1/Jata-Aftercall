import { NextResponse } from "next/server";
import prisma from "@/lib/db";
import { getSession } from "@/lib/auth";
import { requireMjengoOwner } from "@/lib/mjengo/access";
import { verifyMjengoOrigin } from "@/lib/mjengo/csrf";
import { rateLimit } from "@/lib/rate-limit";

export const dynamic = "force-dynamic";
const noStore = { "cache-control": "private, no-store" } as const;
function reply(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: noStore });
}
function validDate(value: unknown): Date | null {
  if (typeof value !== "string" || value.length > 40) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}
function validAmount(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 && value <= 2_000_000_000;
}

export async function GET(req: Request) {
  const businessId = new URL(req.url).searchParams.get("businessId")?.trim() || "";
  const session = await getSession();
  if (!session) return reply({ error: "Sign in to continue." }, 401);
  const gate = await requireMjengoOwner(businessId, session);
  if (!gate.ok) return reply({ error: gate.error }, gate.status);
  try {
    const runs = await (prisma as any).mjengoPayrollRun.findMany({
      where: { businessId },
      orderBy: [{ periodStart: "desc" }, { createdAt: "desc" }],
      take: 25,
      include: { lines: { orderBy: { staffNameSnapshot: "asc" } }, events: { orderBy: { createdAt: "asc" } } },
    });
    return reply({ businessId, runs }, 200);
  } catch {
    return reply({ error: "Payroll ledger is unavailable. No payroll figures were generated." }, 503);
  }
}

export async function POST(req: Request) {
  const origin = verifyMjengoOrigin(req);
  if (!origin.ok) return reply({ error: `Origin check failed: ${origin.reason}` }, 403);
  const limit = rateLimit(req, { key: "mjengo-payroll", max: 12, windowMs: 60_000 });
  if (!limit.allowed) return reply({ error: "Too many payroll requests." }, 429);
  const session = await getSession();
  if (!session) return reply({ error: "Sign in to continue." }, 401);
  if (!process.env.DATABASE_URL) return reply({ error: "Database unavailable." }, 503);

  let body: any;
  try { body = await req.json(); } catch { return reply({ error: "Invalid JSON." }, 400); }
  const businessId = typeof body.businessId === "string" ? body.businessId.trim() : "";
  const gate = await requireMjengoOwner(businessId, session);
  if (!gate.ok) return reply({ error: gate.error }, gate.status);

  const periodStart = validDate(body.periodStart);
  const periodEnd = validDate(body.periodEnd);
  const idempotencyKey = typeof body.idempotencyKey === "string" ? body.idempotencyKey.trim() : "";
  if (!periodStart || !periodEnd || periodEnd < periodStart) {
    return reply({ error: "A valid payroll period is required." }, 400);
  }
  if (!/^[A-Za-z0-9:_-]{8,120}$/.test(idempotencyKey)) {
    return reply({ error: "A valid idempotency key is required." }, 400);
  }
  if (!Array.isArray(body.lines) || body.lines.length < 1 || body.lines.length > 100) {
    return reply({ error: "Add between 1 and 100 staff payroll lines." }, 400);
  }

  const seen = new Set<string>();
  const requested = body.lines.map((line: any) => {
    const staffId = typeof line?.staffId === "string" ? line.staffId.trim() : "";
    const grossKES = line?.grossKES;
    const deductionsKES = line?.deductionsKES;
    if (!staffId || staffId.length > 128 || seen.has(staffId) ||
        !validAmount(grossKES) || !validAmount(deductionsKES) || deductionsKES > grossKES) {
      return null;
    }
    seen.add(staffId);
    const deductionNote = typeof line.deductionNote === "string" ? line.deductionNote.trim().slice(0, 500) : null;
    return { staffId, grossKES, deductionsKES, netKES: grossKES - deductionsKES, deductionNote };
  });
  if (requested.some((line: any) => !line)) {
    return reply({ error: "Each staff member must be unique and have valid gross and deduction amounts." }, 400);
  }

  const grossKES = requested.reduce((sum: number, line: any) => sum + line.grossKES, 0);
  const deductionsKES = requested.reduce((sum: number, line: any) => sum + line.deductionsKES, 0);
  if (!Number.isSafeInteger(grossKES) || !Number.isSafeInteger(deductionsKES) || grossKES > 2_147_483_647 || deductionsKES > 2_147_483_647) {
    return reply({ error: "Payroll totals exceed the supported amount." }, 400);
  }

  try {
    const staff = await prisma.posStaff.findMany({
      where: { businessId, isActive: true, id: { in: requested.map((line: any) => line.staffId) } },
      select: { id: true, name: true },
    });
    if (staff.length !== requested.length) {
      return reply({ error: "One or more staff records are inactive, missing, or belong to another business." }, 403);
    }
    const staffById = new Map<string, { id: string; name: string }>(staff.map((member: any) => [member.id, { id: member.id, name: member.name }]));
    const lines = requested.map((line: any) => ({
      // Bind both tenant relations explicitly; nested staff connect does not infer Business.
      business: { connect: { id: businessId } },
      staff: { connect: { id_businessId: { id: line.staffId, businessId } } },
      staffNameSnapshot: staffById.get(line.staffId)!.name,
      grossKES: line.grossKES,
      deductionsKES: line.deductionsKES,
      netKES: line.netKES,
      deductionNote: line.deductionNote,
    }));

    const result = await prisma.$transaction(async (tx: any) => {
      const existing = await tx.mjengoPayrollRun.findUnique({
        where: { businessId_idempotencyKey: { businessId, idempotencyKey } },
        include: { lines: true },
      });
      if (existing) return { run: existing, replayed: true };
      const run = await tx.mjengoPayrollRun.create({
        data: {
          businessId, periodStart, periodEnd, status: "DRAFT",
          grossKES, deductionsKES, netKES: grossKES - deductionsKES,
          idempotencyKey, createdById: session.userId,
          lines: { create: lines },
        },
        include: { lines: true },
      });
      await tx.mjengoPayrollEvent.create({
        data: {
          businessId, runId: run.id, eventType: "PAYROLL_DRAFT_CREATED",
          fromStatus: "NONE", toStatus: "DRAFT", actorId: session.userId,
          reason: "Owner-entered payroll draft created.",
        },
      });
      return { run, replayed: false };
    });
    return reply(result, result.replayed ? 200 : 201);
  } catch (error: any) {
    if (error?.code === "P2002") {
      const replay = await (prisma as any).mjengoPayrollRun.findUnique({
        where: { businessId_idempotencyKey: { businessId, idempotencyKey } },
        include: { lines: true, events: { orderBy: { createdAt: "asc" } } },
      }).catch(() => null);
      if (replay) return reply({ run: replay, replayed: true }, 200);
      return reply({ error: "A payroll run already exists for this business and period. Review it before creating another." }, 409);
    }
    return reply({ error: "Payroll draft could not be saved. No payment or statutory remittance was initiated." }, 503);
  }
}

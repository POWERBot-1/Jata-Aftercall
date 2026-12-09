import { NextResponse } from "next/server";
import prisma from "@/lib/db";
import { getSession } from "@/lib/auth";
import { requireMjengoAccess } from "@/lib/mjengo/access";
import { verifyMjengoOrigin } from "@/lib/mjengo/csrf";
import { rateLimit } from "@/lib/rate-limit";
import { confirmHighRiskAction } from "@/lib/payments/reauth";

export const dynamic = "force-dynamic";
const noStore = { "cache-control": "private, no-store" } as const;
function reply(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: noStore });
}
type RouteContext = { params: Promise<{ businessId: string; runId: string }> };

export async function POST(req: Request, context: RouteContext) {
  const origin = verifyMjengoOrigin(req);
  if (!origin.ok) return reply({ error: `Origin check failed: ${origin.reason}` }, 403);
  const limit = rateLimit(req, { key: "mjengo-payroll-transition", max: 8, windowMs: 60_000 });
  if (!limit.allowed) return reply({ error: "Too many payroll transition requests." }, 429);

  const { businessId, runId } = await context.params;
  const session = await getSession();
  if (!session) return reply({ error: "Sign in to continue." }, 401);
  const gate = await requireMjengoAccess(businessId, session);
  if (!gate.ok) return reply({ error: gate.error }, gate.status);

  let body: any;
  try { body = await req.json(); } catch { return reply({ error: "Invalid JSON." }, 400); }
  const action = body?.action;
  const reason = typeof body?.reason === "string" ? body.reason.trim().slice(0, 300) : "";
  if (!["approve", "attest_payment"].includes(action) || reason.length < 4) {
    return reply({ error: "Choose a valid payroll action and provide a reason." }, 400);
  }
  const payoutReference = typeof body?.payoutReference === "string" ? body.payoutReference.trim() : "";
  if (action === "attest_payment" && !/^[A-Za-z0-9._:/-]{4,120}$/.test(payoutReference)) {
    return reply({ error: "A valid external payment reference is required for payment attestation." }, 400);
  }

  const confirmation = await confirmHighRiskAction({
    businessId,
    actorId: session.userId,
    actorName: session.name ?? null,
    roleKey: session.role ?? "OWNER",
    password: body.password,
    confirm: body.confirm,
  });
  if (confirmation.ok === false) return reply({ error: confirmation.message, code: confirmation.code }, 403);

  const fromStatus = action === "approve" ? "DRAFT" : "APPROVED";
  const toStatus = action === "approve" ? "APPROVED" : "PAYMENT_ATTESTED";
  try {
    const updated = await prisma.$transaction(async (tx: any) => {
      const existing = await tx.mjengoPayrollRun.findFirst({
        where: { id: runId, businessId },
        select: { id: true, status: true },
      });
      if (!existing) throw Object.assign(new Error("PAYROLL_RUN_NOT_FOUND"), { code: "NOT_FOUND" });
      if (existing.status !== fromStatus) throw Object.assign(new Error("PAYROLL_STATUS_CONFLICT"), { code: "CONFLICT" });

      const data = action === "approve"
        ? { status: toStatus, approvedById: session.userId, approvedAt: new Date() }
        : { status: toStatus, paymentAttestedById: session.userId, paidAt: new Date(), payoutReference };
      const changed = await tx.mjengoPayrollRun.updateMany({
        where: { id: runId, businessId, status: fromStatus },
        data,
      });
      if (changed.count !== 1) throw Object.assign(new Error("PAYROLL_STATUS_CONFLICT"), { code: "CONFLICT" });

      await tx.mjengoPayrollEvent.create({
        data: {
          businessId,
          runId,
          eventType: action === "approve" ? "PAYROLL_APPROVED" : "PAYMENT_OWNER_ATTESTED",
          fromStatus,
          toStatus,
          actorId: session.userId,
          reason,
          metadataJson: action === "attest_payment" ? JSON.stringify({ payoutReference, confirmationMethod: confirmation.method }) : JSON.stringify({ confirmationMethod: confirmation.method }),
        },
      });
      return tx.mjengoPayrollRun.findFirst({
        where: { id: runId, businessId },
        include: { lines: true, events: { orderBy: { createdAt: "asc" } } },
      });
    });
    return reply({
      run: updated,
      notice: action === "attest_payment"
        ? "Payment is recorded as owner-attested. This is not bank or provider confirmation."
        : "Payroll draft approved. No money has been transferred.",
    });
  } catch (error: any) {
    if (error?.code === "NOT_FOUND") return reply({ error: "Payroll run not found for this business." }, 404);
    if (error?.code === "CONFLICT" || error?.code === "P2002") return reply({ error: "Payroll status changed. Refresh and review the current run." }, 409);
    return reply({ error: "Payroll transition could not be saved." }, 503);
  }
}

import { NextResponse } from "next/server";
import { getSession } from "@/lib/auth";
import { requireMjengoAccess } from "@/lib/mjengo/access";
import { verifyMjengoOrigin } from "@/lib/mjengo/csrf";
import { rateLimit } from "@/lib/rate-limit";
import { confirmHighRiskAction } from "@/lib/payments/reauth";
import { paymentDetail } from "@/lib/payments/store";
import { refundSummary, requestRefund } from "@/lib/payments/refunds";

export const dynamic = "force-dynamic";
const noStore = { "cache-control": "private, no-store" } as const;
function reply(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: noStore });
}
type RouteContext = { params: Promise<{ businessId: string; transactionId: string }> };

async function authorize(businessId: string) {
  const session = await getSession();
  if (!session) return { ok: false as const, response: reply({ error: "Sign in to continue." }, 401) };
  const gate = await requireMjengoAccess(businessId, session);
  if (!gate.ok) return { ok: false as const, response: reply({ error: gate.error }, gate.status) };
  return { ok: true as const, session };
}

export async function GET(req: Request, context: RouteContext) {
  const { businessId, transactionId } = await context.params;
  const auth = await authorize(businessId);
  if (!auth.ok) return auth.response;
  try {
    const detail = await paymentDetail(businessId, transactionId);
    if (!detail) return reply({ error: "Payment not found for this business." }, 404);
    return reply({ payment: detail.payment, refund: refundSummary(detail.payment, detail.refunds) });
  } catch {
    return reply({ error: "Payment and refund records are unavailable." }, 503);
  }
}

export async function POST(req: Request, context: RouteContext) {
  const origin = verifyMjengoOrigin(req);
  if (!origin.ok) return reply({ error: `Origin check failed: ${origin.reason}` }, 403);
  const limit = rateLimit(req, { key: "mjengo-refund", max: 5, windowMs: 60_000 });
  if (!limit.allowed) return reply({ error: "Too many refund requests." }, 429);
  const { businessId, transactionId } = await context.params;
  const auth = await authorize(businessId);
  if (!auth.ok) return auth.response;
  let body: any;
  try { body = await req.json(); } catch { return reply({ error: "Invalid JSON." }, 400); }
  const amountKES = typeof body?.amountKES === "number" ? body.amountKES : Number(body?.amountKES ?? NaN);
  const reason = typeof body?.reason === "string" ? body.reason.trim() : "";
  if (!Number.isFinite(amountKES) || amountKES <= 0 || reason.length < 4 || reason.length > 300) {
    return reply({ error: "A valid refund amount and a reason of 4-300 characters are required." }, 400);
  }
  const confirmation = await confirmHighRiskAction({
    businessId,
    actorId: auth.session.userId,
    actorName: auth.session.name ?? null,
    roleKey: auth.session.role ?? "OWNER",
    password: body.password,
    confirm: body.confirm,
  });
  if (confirmation.ok === false) return reply({ error: confirmation.message, code: confirmation.code }, 403);

  const outcome = await requestRefund({
    businessId,
    transactionId,
    amountKES,
    reason,
    actor: {
      actorId: auth.session.userId,
      actorName: auth.session.name ?? null,
      roleKey: auth.session.role ?? "OWNER",
      permissions: ["REFUND_PAYMENT"],
      confirmed: true,
    },
  });
  if (outcome.ok === true) return reply(outcome, 200);
  if (outcome.ok === false) return reply(outcome, outcome.code === "NOT_FOUND" ? 404 : 409);
  return reply({ error: "Refund outcome is unavailable." }, 503);
}

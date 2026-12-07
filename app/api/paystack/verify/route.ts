import { NextResponse } from "next/server";
import prisma from "@/lib/db";
import { getSession } from "@/lib/auth";
import { assertBusinessOwnership, TenantError } from "@/lib/tenant";
import { activateSubscriptionForPayment, verifyTransaction } from "@/lib/paystack";
import { logAudit } from "@/lib/audit";
import { classifyProviderStatus, isSettleablePaymentStatus, validatePaymentEvidence } from "@/lib/paymentVerification";
import { getPlanById } from "@/lib/pricing";
import { POS_PLAN_KEY } from "@/lib/pos/entitlement";
import { MJENGO_PLAN_KEY } from "@/lib/mjengo/entitlement";
import { isAutopilotPlanKey } from "@/lib/autopilot/entitlement";
import { verifyOrderPayment } from "@/lib/experience/payments";
import { emitPaymentVerified } from "@/lib/automation/enquiryEvents";

export async function GET(req: Request) {
  const session = await getSession();
  if (!session) return NextResponse.json({ error: "Please sign in to check this payment." }, { status: 401 });
  const { searchParams } = new URL(req.url);
  const reference = searchParams.get("reference")?.trim() || "";
  if (!reference || reference.length > 100) return NextResponse.json({ error: "A valid payment reference is required." }, { status: 400 });

  const payment = await prisma.payment.findUnique({ where: { reference } });
  if (!payment) return NextResponse.json({ error: "Payment not found." }, { status: 404 });
  // A Business POS payment settles the POS subscription, not the AFTERCALL one (§4, §45, §80).
  // Reading the right row keeps the confirmation honest, and telling the browser which workspace
  // to return to sends the owner back to the POS they just paid for instead of a page that does
  // not mention it (§43, §67). Both are derived server-side from the stored plan — never from a
  // query string, so there is nothing a caller can aim at another business.
  const resolvedPlanKey = await planKeyOf(payment.planId);
  const isPosPayment = resolvedPlanKey === POS_PLAN_KEY;
  const isAutopilotPayment = isAutopilotPlanKey(resolvedPlanKey);
  // MJENGO OS keeps its own subscription row (ErpSubscription with planKey='MJENGO_OS'). Without
  // this branch the confirmation for a MJENGO payment read the ordinary AFTERCALL Subscription,
  // which is always empty for that product — so it would report "no subscription" and re-enter the
  // repair path on every refresh, and the owner would never be sent to the workspace they paid for.
  const isMjengoPayment = resolvedPlanKey === MJENGO_PLAN_KEY;
  const posBusinessId = isPosPayment ? payment.businessId ?? null : null;
  const autopilotBusinessId = isAutopilotPayment ? payment.businessId ?? null : null;
  const mjengoBusinessId = isMjengoPayment ? payment.businessId ?? null : null;
  const posReturn = {
    ...(posBusinessId ? { posBusinessId } : {}),
    ...(autopilotBusinessId ? { autopilotBusinessId } : {}),
    ...(mjengoBusinessId ? { mjengoBusinessId } : {}),
  };
  if (payment.userId !== session.userId && session.role !== "ADMIN") {
    return NextResponse.json({ error: "You are not authorized to view this payment." }, { status: 403 });
  }
  if (payment.businessId) {
    try { await assertBusinessOwnership(payment.businessId, session); }
    catch (error) {
      const status = error instanceof TenantError ? error.status : 403;
      return NextResponse.json({ error: status === 404 ? "Business not found." : "You are not authorized to view this payment." }, { status });
    }
  }

  // Order and booking payments settle through the order flow. They must never reach the subscription activation below.
  if (payment.orderId || payment.bookingId) {
    const result = await verifyOrderPayment(reference);
    return NextResponse.json({ status: result.state === "SUCCESS" ? "PAID" : result.state, ...posReturn });
  }

  if (payment.status === "PAID") {
    const subscription = payment.businessId
      ? posBusinessId
        ? await prisma.posSubscription.findUnique({ where: { businessId: payment.businessId }, select: { status: true } })
        : autopilotBusinessId
          ? await prisma.autopilotSubscription.findUnique({ where: { businessId: payment.businessId }, select: { status: true } })
          : mjengoBusinessId
            // The row is shared 1:1 per business, so the plan key decides whether this payment's
            // product is actually the one that is live. A different key reports no subscription,
            // which is truthful and sends the owner to support instead of showing a false ACTIVE.
            ? await prisma.erpSubscription
                .findUnique({ where: { businessId: payment.businessId }, select: { status: true, planKey: true } })
                .then((row) => (row && row.planKey === MJENGO_PLAN_KEY ? row : null))
            : await prisma.subscription.findUnique({ where: { businessId: payment.businessId }, select: { status: true } })
      : null;
    if (payment.businessId && !subscription) {
      try {
        const transaction = await verifyTransaction(reference);
        const evidence = validatePaymentEvidence(payment, transaction);
        if (transaction.status !== "success" || evidence.ok === false) {
          return NextResponse.json({ error: "Payment is recorded but could not be safely reconciled. Please contact support." }, { status: 503 });
        }
        const repaired = await activateSubscriptionForPayment(payment.id, undefined, {
          paystackId: String(transaction.id), providerConfirmedAt: transaction.paid_at, raw: { status: transaction.status, reference: transaction.reference, amount: transaction.amount, currency: transaction.currency, id: transaction.id },
        });
        return NextResponse.json({ status: "PAID", subscriptionStatus: (repaired.subscription as { status?: string } | null)?.status ?? null, idempotent: true, ...posReturn });
      } catch {
        return NextResponse.json({ error: "Payment is recorded but subscription status needs attention. Please try again or contact support." }, { status: 503 });
      }
    }
    return NextResponse.json({ status: "PAID", subscriptionStatus: subscription?.status ?? null, idempotent: true, ...posReturn });
  }
  /*
   * A stored terminal state is re-checked with the provider instead of being repeated back.
   *
   * The confirmation page is often the customer's first look after a slow or interrupted
   * payment: a charge that Paystack later confirms as successful must settle here even though our
   * row still says FAILED/CANCELLED/EXPIRED — the same rule the order/booking path already
   * applies (verifyOrderPayment). REFUNDED (money returned) and anything else non-settleable is
   * reported as stored, and a verified failure below still ends as a failure.
   */
  const storedSettleable = isSettleablePaymentStatus(payment.status);
  if (payment.status !== "PENDING" && !storedSettleable) return NextResponse.json({ status: payment.status, ...posReturn });

  const mockRequested = searchParams.get("mock") === "success";
  if (payment.status === "PENDING" && mockRequested && process.env.NODE_ENV !== "production" && !process.env.PAYSTACK_SECRET_KEY) {
    try {
      const result = await activateSubscriptionForPayment(payment.id, undefined, { raw: { testMock: true }, paystackId: `mock_${payment.reference}` });
      await logAudit({ actorId: payment.userId, action: "PAYMENT_TEST_MOCK_VERIFIED", targetType: "PAYMENT", targetId: payment.id });
      return NextResponse.json({ status: "PAID", subscriptionStatus: (result.subscription as { status?: string } | null)?.status ?? "ACTIVE", testMode: true, ...posReturn });
    } catch {
      return NextResponse.json({ error: "This test payment could not be completed." }, { status: 409 });
    }
  }

  try {
    const transaction = await verifyTransaction(reference);
    const evidence = validatePaymentEvidence(payment, transaction);
    if (evidence.ok === false) {
      if (evidence.reason !== "REFERENCE_MISMATCH") {
        await prisma.payment.updateMany({ where: { id: payment.id, status: payment.status }, data: { status: "FAILED" } });
      }
      const action = evidence.reason === "AMOUNT_MISMATCH" ? "PAYMENT_AMOUNT_MISMATCH" : evidence.reason === "CURRENCY_MISMATCH" ? "PAYMENT_CURRENCY_MISMATCH" : "PAYMENT_REFERENCE_MISMATCH";
      await logAudit({ actorId: payment.userId, action, targetType: "PAYMENT", targetId: payment.id });
      return NextResponse.json({ status: "FAILED", error: "Paystack verification did not match this payment.", ...posReturn }, { status: 400 });
    }
    const outcome = classifyProviderStatus(transaction.status);
    if (outcome.kind === "in_progress") {
      // Still in progress at Paystack: leave the payment PENDING so a later success
      // (verify retry or charge.success webhook) can still settle it.
      return NextResponse.json({ status: "PENDING", message: "Paystack is still processing this payment. Your subscription is not active yet.", ...posReturn });
    }
    if (outcome.kind === "final_failure") {
      await prisma.payment.updateMany({ where: { id: payment.id, status: payment.status }, data: { status: outcome.status } });
      return NextResponse.json({ status: outcome.status, message: outcome.status === "CANCELLED" ? "Payment was cancelled." : "Payment was not completed.", ...posReturn });
    }

    const settled = await activateSubscriptionForPayment(payment.id, undefined, {
      paystackId: String(transaction.id), providerConfirmedAt: transaction.paid_at, raw: { status: transaction.status, reference: transaction.reference, amount: transaction.amount, currency: transaction.currency, id: transaction.id },
    });
    await logAudit({ actorId: payment.userId, action: "PAYMENT_VERIFIED", targetType: "PAYMENT", targetId: payment.id });
    // Announce only a genuinely provider-verified settlement. `activateSubscriptionForPayment`
    // writes through a compare-and-set, so a replay that settled nothing reports
    // `alreadySettled` and is deliberately not re-announced here — an idempotent settlement must
    // not become a duplicate `payment.verified` event.
    if (!settled.alreadySettled && payment.businessId) {
      await emitPaymentVerified({ businessId: payment.businessId, paymentId: payment.id });
    }
    return NextResponse.json({ status: "PAID", subscriptionStatus: (settled.subscription as { status?: string } | null)?.status ?? "ACTIVE", idempotent: settled.alreadySettled, ...posReturn });
  } catch {
    console.error("payment verification failed");
    return NextResponse.json({ error: "Payment verification is temporarily unavailable. Refresh this page to check again." }, { status: 502 });
  }
}

export async function POST(req: Request) { return GET(req); }

/**
 * The plan key behind a payment, or null.
 *
 * `Payment` stores `planId` as a plain column — it has no Prisma relation to `PlanConfig`, so
 * there is nothing to `include`. A lookup that fails degrades to the ordinary AFTERCALL answer
 * rather than breaking somebody's payment check (§80).
 */
async function planKeyOf(planId: string | null | undefined): Promise<string | null> {
  if (!planId) return null;
  try {
    return (await getPlanById(planId))?.key ?? null;
  } catch (error) {
    console.error("plan lookup failed during payment verification", error);
    return null;
  }
}

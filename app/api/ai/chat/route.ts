import { NextResponse } from "next/server";
import prisma from "@/lib/db";
import { getCurrentUser } from "@/lib/auth";
import { canAccessBusiness } from "@/lib/tenant";
import { authorizeAIFrontDeskOperation } from "@/lib/ai-publication";
import { normalizeIncomingChannelMessage, processNormalizedChannelEvent } from "@/lib/ai-channels";
import { rateLimit } from "@/lib/rate-limit";
import { handleAIFrontDeskTurnWithGraph } from "@/lib/frontdesk-graph/orchestratedTurn";
import { findDuplicateExternalMessage } from "@/lib/frontdesk-memory/store";
import { tenantChannelQuotas } from "@/lib/orchestration/reliability";
import { newCorrelationId } from "@/lib/integration/contracts";

/**
 * Whether this turn should be orchestrated by the stateful Front Desk graph.
 *
 * The graph runtime is additive by construction: `handleAIFrontDeskTurnWithGraph` always calls
 * the existing authoritative engine first and only then adds orchestration, returning the
 * engine's own answer if the graph cannot run. So it cannot make a working turn worse — it can
 * only add steps, effects and an interrupt record on top of a turn that already happened.
 *
 * The flag exists because "cannot make it worse" is a claim that deserves to be measured on real
 * traffic before it is assumed. With the flag off, this route behaves exactly as it did before
 * the graph existed. With it on, diagnostics gain a `graph` block an owner can read.
 */
function graphEnabledFor(env: NodeJS.ProcessEnv = process.env): boolean {
  return String(env.AI_FRONTDESK_GRAPH ?? "").toLowerCase() === "true";
}

export async function POST(req: Request) {
  const correlationId = req.headers.get("x-correlation-id")?.trim() || newCorrelationId("chat");
  try {
    const rl = rateLimit(req, { key: "ai-chat", max: 30, windowMs: 60_000 });
    if (!rl.allowed) return rl.response!;

    let body: Record<string, unknown>;
    try {
      const parsed = await req.json();
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        return NextResponse.json({ error: "Invalid JSON payload." }, { status: 400 });
      }
      body = parsed as Record<string, unknown>;
    } catch {
      return NextResponse.json({ error: "Invalid JSON payload." }, { status: 400 });
    }

    const {
      businessId,
      slug,
      message,
      conversationId,
      channel,
      preview,
      mode,
      customerName,
      customerPhone,
      orderId,
      paymentReference,
      clientMessageId,
      externalMessageId,
    } = body as Record<string, any>;

    let resolvedBusinessId = typeof businessId === "string" ? businessId.trim() : "";
    if (!resolvedBusinessId && typeof slug === "string" && slug.trim()) {
      const bySlug = await prisma.business?.findUnique?.({
        where: { slug: slug.trim() },
        select: { id: true },
      }).catch(() => null);
      if (bySlug?.id) resolvedBusinessId = bySlug.id;
    }

    if (!resolvedBusinessId || !message || typeof message !== "string" || !message.trim()) {
      return NextResponse.json({ error: "businessId and message required." }, { status: 400 });
    }

    const user = await getCurrentUser().catch(() => null);
    const isOwnerConsole = Boolean(preview) || mode === "ask_my_bot";

    if (user) {
      const allowed = await canAccessBusiness(user.id, resolvedBusinessId, user.role);
      if (!allowed) {
        return NextResponse.json(
          { error: "Forbidden — tenant isolation prevents cross-business access." },
          { status: 403 },
        );
      }
    } else if (isOwnerConsole) {
      return NextResponse.json(
        { error: "Authentication required for Preview Mode and Ask My Bot diagnostics." },
        { status: 401 },
      );
    }

    // Per-tenant fairness & concurrency guard so one noisy business cannot starve another
    const tenantQuota = tenantChannelQuotas.acquire(resolvedBusinessId, "web_chat", "jata_web_chat");
    if (tenantQuota.allowed === false) {
      return NextResponse.json(
        { error: "This chat desk is receiving high traffic. Please try again shortly.", code: tenantQuota.code },
        { status: 429, headers: { "x-correlation-id": correlationId } },
      );
    }

    try {
      // Every non-preview turn is a live customer operation and must pass the same gate,
      // whether the caller is anonymous or signed in. Before this check, an authenticated owner
      // (or a logged-in customer of the tenant) skipped the entitlement test entirely, so a
      // signed-in session — not a paid subscription — decided whether the desk answered for real.
      // Owner Preview and "Ask My Bot" stay available to the tenant itself (§2, §3, §49).
      const authorization = await authorizeAIFrontDeskOperation({
        businessId: resolvedBusinessId,
        preview: isOwnerConsole,
      });
      if (!authorization.allowed) {
        const reply = "I don't have that information yet. Let me connect you with the business.";
        // Anonymous customers never learn the tenant's billing situation — only that the desk is
        // unavailable. The signed-in owner gets the precise reason so they can act on it.
        const errMessage = user
          ? authorization.reason
          : authorization.code === "BILLING_UNAVAILABLE"
            ? "This AI Front Desk is temporarily unavailable. Please contact the business directly."
            : "This AI Front Desk is currently unavailable. Please contact the business directly.";
        return NextResponse.json(
          {
            error: errMessage,
            code: authorization.code,
            reply,
            responseType: "ACTION_REQUIRED",
            source: "fallback",
            confidence: "low",
            escalatedToHuman: true,
            blocked: true,
          },
          // 402 = the desk itself is unpaid/paused; 404 = it is not published; 503 = we could not
          // verify billing and therefore refuse rather than fail open.
          {
            status:
              authorization.code === "SUBSCRIPTION_REQUIRED"
                ? 402
                : authorization.code === "BILLING_UNAVAILABLE"
                  ? 503
                  : 404,
            headers: { "x-correlation-id": correlationId },
          },
        );
      }

      // Reconnect & duplicate delivery suppression for web chat retries
      const dedupeMessageId =
        typeof externalMessageId === "string" && externalMessageId.trim()
          ? externalMessageId.trim()
          : typeof clientMessageId === "string" && clientMessageId.trim()
            ? clientMessageId.trim()
            : null;
      if (dedupeMessageId) {
        const dup = await findDuplicateExternalMessage(resolvedBusinessId, dedupeMessageId);
        if (dup.duplicate) {
          return NextResponse.json(
            {
              ok: true,
              duplicate: true,
              conversationId: dup.conversationId ?? conversationId ?? null,
              correlationId,
            },
            { status: 200, headers: { "x-correlation-id": correlationId } },
          );
        }
      }

      const normalizedEvent = normalizeIncomingChannelMessage({
        businessId: resolvedBusinessId,
        channel: channel || "web_chat",
        message,
        conversationId,
        customerName,
        customerPhone,
        preview: isOwnerConsole,
        orderId,
        paymentReference,
      });

      const graphRequested = graphEnabledFor();

      const graphTurn = graphRequested
        ? await handleAIFrontDeskTurnWithGraph({
            businessId: resolvedBusinessId,
            message,
            conversationId: conversationId ?? null,
            channel: channel || "web_chat",
            preview: isOwnerConsole,
            mode: mode === "ask_my_bot" ? "ask_my_bot" : "customer",
            customerName: customerName ?? null,
            customerPhone: customerPhone ?? null,
            orderId: orderId ?? null,
            paymentReference: paymentReference ?? null,
            externalMessageId: dedupeMessageId,
            correlationId,
          })
        : null;

      const turn = graphTurn ?? (await processNormalizedChannelEvent(normalizedEvent)).turnResult;

      return NextResponse.json(
        {
          reply: turn.reply,
          responseType: turn.responseType,
          source: turn.source,
          confidence: turn.confidence,
          escalatedToHuman: turn.escalatedToHuman,
          conversationId: turn.conversationId,
          conversationStatus: turn.conversationStatus,
          suggestedActions: turn.suggestedActions,
          cartSummary: turn.cartSummary,
          preview: turn.preview,
          correlationId,
          // Diagnostics are owner-visible only: a customer must never see tool names, step ids or
          // internal outcomes, which would tell them how to probe the desk.
          diagnostics: user
            ? {
                ...turn.diagnostics,
                ...(graphTurn
                  ? {
                      graph: {
                        outcome: graphTurn.graphDiagnostics.outcome,
                        steps: graphTurn.graphDiagnostics.steps,
                        effects: graphTurn.graphDiagnostics.effects,
                        interrupted: graphTurn.graphDiagnostics.interrupted,
                        degraded: graphTurn.graphDiagnostics.degraded,
                        correlationId: graphTurn.graphDiagnostics.correlationId,
                      },
                    }
                  : {}),
              }
            : undefined,
        },
        { headers: { "x-correlation-id": correlationId } },
      );
    } finally {
      tenantQuota.release();
    }
  } catch (err: unknown) {
    const rawMsg = err instanceof Error ? err.message : "";
    console.error("[api/ai/chat POST] Chat request failed:", err);
    if (rawMsg.toLowerCase().includes("business not found")) {
      return NextResponse.json(
        { error: "Business not found." },
        { status: 404, headers: { "x-correlation-id": correlationId } },
      );
    }
    return NextResponse.json(
      { error: "Unable to process chat request. Please try again." },
      { status: 500, headers: { "x-correlation-id": correlationId } },
    );
  }
}

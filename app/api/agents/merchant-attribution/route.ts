import { NextResponse } from "next/server";
import { getSession } from "@/lib/auth";
import prisma from "@/lib/db";
import { isSameOriginRequest } from "@/lib/agent-application";
import { rateLimitByIdentity } from "@/lib/rate-limit";
import { recordMerchantSaleAttribution } from "@/lib/agents/merchant-sale-attribution";

export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  if (!isSameOriginRequest(req)) return NextResponse.json({ error: "Request not allowed." }, { status: 403 });
  const session = await getSession();
  if (!session) return NextResponse.json({ error: "Sign in required." }, { status: 401 });
  if (process.env.AGENT_MERCHANT_ATTRIBUTION_ENABLED !== "true") {
    return NextResponse.json({ error: "Merchant referral attribution is unavailable." }, { status: 503 });
  }
  const limit = rateLimitByIdentity(session.userId, { key: "agent-merchant-attribution", max: 5, windowMs: 60_000 });
  if (!limit.allowed) return limit.response;
  const raw = await req.text();
  if (!raw || raw.length > 4096) return NextResponse.json({ error: "Invalid request." }, { status: 400 });
  let input: unknown;
  try { input = JSON.parse(raw); } catch { return NextResponse.json({ error: "Invalid request." }, { status: 400 }); }
  if (!input || typeof input !== "object" || Array.isArray(input)) return NextResponse.json({ error: "Invalid request." }, { status: 400 });
  const body = input as Record<string, unknown>;
  if (typeof body.businessId !== "string" || !body.businessId.trim()) {
    return NextResponse.json({ error: "A business is required." }, { status: 400 });
  }
  try {
    const attributed = await prisma.$transaction((tx) => recordMerchantSaleAttribution(tx, {
      input,
      businessId: body.businessId as string,
      merchantUserId: session.userId,
    }));
    if (!attributed) return NextResponse.json({ error: "Referral is invalid, expired, not consented, or not eligible." }, { status: 409 });
    return NextResponse.json({ ok: true, attribution: "RECORDED", commission: "NOT_DETERMINED" }, {
      headers: { "Cache-Control": "no-store" },
    });
  } catch (error) {
    if (error && typeof error === "object" && "code" in error && error.code === "P2002") {
      return NextResponse.json({ error: "This business already has an attribution record." }, { status: 409 });
    }
    return NextResponse.json({ error: "Merchant referral attribution is temporarily unavailable." }, { status: 503 });
  }
}

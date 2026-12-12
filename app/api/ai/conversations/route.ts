import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { canAccessBusiness } from "@/lib/tenant";
import { listDurableConversations } from "@/lib/frontdesk-memory/store";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  try {
    const user = await getCurrentUser();
    if (!user) {
      return NextResponse.json({ error: "Authentication required." }, { status: 401 });
    }

    const { searchParams } = new URL(req.url);
    const businessId = searchParams.get("businessId")?.trim();
    const status = searchParams.get("status")?.trim() || "ALL";
    const includePreview = searchParams.get("includePreview") === "true";

    if (!businessId) {
      return NextResponse.json({ error: "businessId required." }, { status: 400 });
    }

    const allowed = await canAccessBusiness(user.id, businessId, user.role);
    if (!allowed) {
      return NextResponse.json({ error: "Forbidden — tenant isolation enforced." }, { status: 403 });
    }

    const conversations = await listDurableConversations(businessId, {
      status,
      includePreview,
      limit: 50,
    });

    return NextResponse.json({
      businessId,
      conversations,
      counts: {
        total: conversations.length,
        waitingForHuman: conversations.filter((c) => c.status === "WAITING_FOR_HUMAN").length,
        humanOwned: conversations.filter((c) => c.status === "HUMAN_OWNED").length,
        active: conversations.filter((c) => c.status === "ACTIVE").length,
        resolved: conversations.filter((c) => c.status === "RESOLVED").length,
      },
    });
  } catch (err: unknown) {
    console.error("[api/ai/conversations GET] Failed to load conversations:", err);
    return NextResponse.json(
      { error: "Unable to load conversations. Please try again." },
      { status: 500 },
    );
  }
}

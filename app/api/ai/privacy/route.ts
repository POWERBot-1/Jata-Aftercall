import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { assertBusinessRole } from "@/lib/tenant";
import { deleteCustomerConversationsForBusiness } from "@/lib/ai-conversation";
import { eraseCustomerMemoryAndHistory } from "@/lib/frontdesk-memory/store";
import { logAudit } from "@/lib/audit";

export async function DELETE(req: Request) {
  try {
    const user = await getCurrentUser();
    if (!user) {
      return NextResponse.json({ error: "Authentication required." }, { status: 401 });
    }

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

    const businessId = typeof body.businessId === "string" ? body.businessId.trim() : "";
    const customerPhone = typeof body.customerPhone === "string" ? body.customerPhone.trim() : "";
    if (!businessId || !customerPhone) {
      return NextResponse.json({ error: "businessId and customerPhone required." }, { status: 400 });
    }

    const roleCheck = await assertBusinessRole({
      userId: user.id,
      businessId,
      userRole: user.role,
      action: "manage_settings",
    });
    if (!roleCheck.allowed) {
      return NextResponse.json({ error: "Forbidden — tenant isolation enforced." }, { status: 403 });
    }

    const deletedCount = deleteCustomerConversationsForBusiness(businessId, customerPhone);
    const durableErased = await eraseCustomerMemoryAndHistory({
      businessId,
      customerKeyOrPhone: customerPhone,
      actorId: user.id,
    });

    await logAudit({
      actorId: user.id,
      action: "CUSTOMER_DATA_DELETED",
      targetType: "CUSTOMER_PRIVACY",
      targetId: businessId,
      metadata: {
        businessId,
        deletedConversations: deletedCount + durableErased.deletedConversations,
        deletedMemories: durableErased.deletedMemories,
      },
    });

    return NextResponse.json({
      ok: true,
      businessId,
      deletedConversations: deletedCount + durableErased.deletedConversations,
      deletedMemories: durableErased.deletedMemories,
    });
  } catch (err: unknown) {
    console.error("[api/ai/privacy DELETE] Failed to process customer privacy request:", err);
    return NextResponse.json(
      { error: "Unable to process customer privacy request. Please try again." },
      { status: 500 },
    );
  }
}

import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { assertBusinessRole, canAccessBusiness } from "@/lib/tenant";
import {
  MEMORY_CONSENT_STATUSES,
  eraseCustomerMemoryAndHistory,
  listCustomerMemories,
  updateCustomerMemoryConsent,
  type MemoryConsentStatus,
} from "@/lib/frontdesk-memory/store";
import { deleteCustomerConversationsForBusiness } from "@/lib/ai-conversation";
import { logAudit } from "@/lib/audit";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  try {
    const user = await getCurrentUser();
    if (!user) {
      return NextResponse.json({ error: "Authentication required." }, { status: 401 });
    }
    const { searchParams } = new URL(req.url);
    const businessId = searchParams.get("businessId")?.trim();
    if (!businessId) {
      return NextResponse.json({ error: "businessId required." }, { status: 400 });
    }
    const allowed = await canAccessBusiness(user.id, businessId, user.role);
    if (!allowed) {
      return NextResponse.json({ error: "Forbidden — tenant isolation enforced." }, { status: 403 });
    }

    const memories = await listCustomerMemories(businessId, 60);
    return NextResponse.json({ businessId, memories });
  } catch (err: unknown) {
    console.error("[api/ai/memory GET] Failed to load customer memories:", err);
    return NextResponse.json(
      { error: "Unable to load customer memories. Please try again." },
      { status: 500 },
    );
  }
}

export async function PATCH(req: Request) {
  try {
    const user = await getCurrentUser();
    if (!user) {
      return NextResponse.json({ error: "Authentication required." }, { status: 401 });
    }
    const body = await req.json().catch(() => ({}));
    const { businessId, customerKey, consentStatus } = body || {};
    if (!businessId || !customerKey || typeof businessId !== "string" || typeof customerKey !== "string") {
      return NextResponse.json({ error: "businessId and customerKey required." }, { status: 400 });
    }
    if (
      typeof consentStatus !== "string" ||
      !(MEMORY_CONSENT_STATUSES as readonly string[]).includes(consentStatus)
    ) {
      return NextResponse.json(
        { error: "consentStatus must be TRANSACTIONAL_ONLY, OPTED_IN, or REVOKED." },
        { status: 400 },
      );
    }

    const roleCheck = await assertBusinessRole({
      userId: user.id,
      businessId,
      userRole: user.role,
      action: "manage_settings",
    });
    if (!roleCheck.allowed) {
      return NextResponse.json({ error: "Forbidden — insufficient permissions." }, { status: 403 });
    }

    const updated = await updateCustomerMemoryConsent({
      businessId,
      customerKey,
      consentStatus: consentStatus as MemoryConsentStatus,
      actorId: user.id,
      actorRole: roleCheck.role === "ADMIN" ? "ADMIN" : roleCheck.role === "MANAGER" ? "MANAGER" : "OWNER",
    });
    if (!updated) {
      return NextResponse.json({ error: "Customer memory record not found." }, { status: 404 });
    }

    return NextResponse.json({ memory: updated });
  } catch (err: unknown) {
    console.error("[api/ai/memory PATCH] Failed to update customer memory consent:", err);
    return NextResponse.json(
      { error: "Unable to update customer memory consent. Please try again." },
      { status: 500 },
    );
  }
}

export async function DELETE(req: Request) {
  try {
    const user = await getCurrentUser();
    if (!user) {
      return NextResponse.json({ error: "Authentication required." }, { status: 401 });
    }
    const { searchParams } = new URL(req.url);
    const businessId = searchParams.get("businessId")?.trim();
    const customerKey = searchParams.get("customerKey")?.trim();
    if (!businessId || !customerKey) {
      return NextResponse.json({ error: "businessId and customerKey required." }, { status: 400 });
    }

    const roleCheck = await assertBusinessRole({
      userId: user.id,
      businessId,
      userRole: user.role,
      action: "manage_settings",
    });
    if (!roleCheck.allowed) {
      return NextResponse.json({ error: "Forbidden — insufficient permissions." }, { status: 403 });
    }

    const erased = await eraseCustomerMemoryAndHistory({
      businessId,
      customerKeyOrPhone: customerKey,
      actorId: user.id,
    });
    const inMemoryDeleted = deleteCustomerConversationsForBusiness(businessId, customerKey.replace(/^phone:/, ""));

    await logAudit({
      actorId: user.id,
      action: "AI_CUSTOMER_MEMORY_ERASED",
      targetType: "FRONTDESK_CUSTOMER_MEMORY",
      targetId: customerKey,
      newValue: { ...erased, inMemoryDeleted },
      metadata: { businessId },
    });

    return NextResponse.json({ ok: true, ...erased, inMemoryDeleted });
  } catch (err: unknown) {
    console.error("[api/ai/memory DELETE] Failed to delete customer memory:", err);
    return NextResponse.json(
      { error: "Unable to delete customer memory. Please try again." },
      { status: 500 },
    );
  }
}

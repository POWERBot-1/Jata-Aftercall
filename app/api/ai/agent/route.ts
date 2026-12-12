import { NextResponse } from "next/server";
import prisma from "@/lib/db";
import { getCurrentUser } from "@/lib/auth";
import { assertBusinessRole, canAccessBusiness } from "@/lib/tenant";
import { AI_TOOL_REGISTRY, nonHighRiskToolNames } from "@/lib/ai/toolRegistry";
import {
  loadOrDefaultFrontDeskAgent,
  saveFrontDeskAgentConfig,
} from "@/lib/frontdesk-agents/frontDeskPlanner";
import { listThreadsForTenant } from "@/lib/frontdesk-graph/prismaCheckpointStore";
import { getFrontDeskChannelReadiness } from "@/lib/frontdesk-channels/adapters";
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

    const business = await prisma.business.findUnique({
      where: { id: businessId },
      select: { id: true, name: true },
    });
    if (!business) {
      return NextResponse.json({ error: "Business not found." }, { status: 404 });
    }

    const [agent, readinessMatrix, checkpoints, auditEvents] = await Promise.all([
      loadOrDefaultFrontDeskAgent(businessId, business.name),
      getFrontDeskChannelReadiness(businessId),
      listThreadsForTenant(businessId, 20).catch(() => []),
      prisma.integrationAuditEvent
        .findMany({
          where: { businessId, source: "ai_front_desk" },
          orderBy: { createdAt: "desc" },
          take: 25,
          select: {
            id: true,
            action: true,
            outcome: true,
            actorRole: true,
            subjectType: true,
            subjectId: true,
            correlationId: true,
            durationMs: true,
            createdAt: true,
          },
        })
        .catch(() => []),
    ]);

    const toolCatalogue = (Object.keys(AI_TOOL_REGISTRY) as Array<keyof typeof AI_TOOL_REGISTRY>).map((key) => ({
      name: key,
      category: AI_TOOL_REGISTRY[key].category,
      description: AI_TOOL_REGISTRY[key].description,
      grantableToAgent: AI_TOOL_REGISTRY[key].category !== "HIGH_RISK",
    }));

    return NextResponse.json({
      businessId,
      agent,
      graphEnabledInEnv: String(process.env.AI_FRONTDESK_GRAPH ?? "").toLowerCase() === "true",
      readinessMatrix,
      checkpoints,
      auditEvents,
      toolCatalogue,
      grantableTools: nonHighRiskToolNames(),
    });
  } catch (err: unknown) {
    console.error("[api/ai/agent GET] Failed to load AI Front Desk agent settings:", err);
    return NextResponse.json(
      { error: "Unable to load AI Front Desk agent settings. Please try again." },
      { status: 500 },
    );
  }
}

export async function PUT(req: Request) {
  try {
    const user = await getCurrentUser();
    if (!user) {
      return NextResponse.json({ error: "Authentication required." }, { status: 401 });
    }

    const body = await req.json().catch(() => ({}));
    const { businessId, name, instructions, modelKey, allowedTools, languages, maxSteps, isEnabled } = body || {};

    if (!businessId || typeof businessId !== "string") {
      return NextResponse.json({ error: "businessId required." }, { status: 400 });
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

    const saved = await saveFrontDeskAgentConfig({
      businessId,
      actorId: user.id,
      actorRole: roleCheck.role === "ADMIN" ? "ADMIN" : roleCheck.role === "MANAGER" ? "MANAGER" : "OWNER",
      name: typeof name === "string" ? name : "AI Front Desk",
      instructions: typeof instructions === "string" ? instructions : "",
      modelKey: typeof modelKey === "string" && modelKey.trim() ? modelKey.trim() : null,
      allowedTools: Array.isArray(allowedTools) ? allowedTools.map(String) : nonHighRiskToolNames(),
      languages: Array.isArray(languages) ? languages.map(String) : ["en", "sw"],
      maxSteps: typeof maxSteps === "number" ? maxSteps : 6,
      isEnabled: isEnabled !== undefined ? Boolean(isEnabled) : true,
    });

    if (!saved.ok) {
      return NextResponse.json(
        { error: saved.errors?.join("; ") || "Invalid agent configuration.", errors: saved.errors },
        { status: 400 },
      );
    }

    await logAudit({
      actorId: user.id,
      action: "AI_FRONTDESK_AGENT_UPDATED",
      targetType: "FRONTDESK_AGENT",
      targetId: saved.agent?.id || businessId,
      newValue: {
        name: saved.agent?.name,
        allowedTools: saved.agent?.allowedTools,
        languages: saved.agent?.languages,
        maxSteps: saved.agent?.maxSteps,
      },
      metadata: { businessId },
    });

    return NextResponse.json({ agent: saved.agent });
  } catch (err: unknown) {
    console.error("[api/ai/agent PUT] Failed to save AI Front Desk agent settings:", err);
    return NextResponse.json(
      { error: "Unable to save AI Front Desk agent settings. Please try again." },
      { status: 500 },
    );
  }
}

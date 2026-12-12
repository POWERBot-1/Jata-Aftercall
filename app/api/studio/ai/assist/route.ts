/**
 * AI content assistance endpoint for catalogue & media copy suggestions.
 *
 * Returns suggestions only. Never writes to the catalogue, never alters prices,
 * stock, or availability, and requires explicit owner review before saving.
 */

import { NextResponse } from "next/server";
import { getSession } from "@/lib/auth";
import { guardStudioWebsiteMutation } from "@/lib/experience/ensure-default-website";
import { publicErrorMessage, SAFE_ERRORS } from "@/lib/safeError";
import { isCategoryKey } from "@/lib/experience/categories";
import {
  ASSIST_LABELS,
  ASSIST_KINDS,
  requestTouchesCommercialData,
  type AssistKind,
  type AssistRequest,
} from "@/lib/experience/contentAssist";
import { writeStudioCopy } from "@/lib/ai/copyLab";
import { designContextFromDraftJson } from "@/lib/ai/designContext";
import { containsInlineImageDataUrl, INLINE_MEDIA_PERSISTENCE_CODE, INLINE_MEDIA_PERSISTENCE_MESSAGE } from "@/lib/media/persistence-policy";
import prisma from "@/lib/db";

export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  const session = await getSession();
  if (!session) return NextResponse.json({ error: SAFE_ERRORS.signIn }, { status: 401 });

  let body: AssistRequest & { businessId?: string };
  try {
    body = (await req.json()) as AssistRequest & { businessId?: string };
  } catch {
    return NextResponse.json({ error: "We couldn't read that request." }, { status: 400 });
  }

  const businessId = typeof body?.businessId === "string" ? body.businessId.trim() : "";
  const guard = await guardStudioWebsiteMutation(session, businessId, "read");
  if (!guard.ok) return NextResponse.json({ error: guard.error }, { status: guard.status });

  if (!body?.kind || !ASSIST_KINDS.includes(body.kind as AssistKind)) {
    return NextResponse.json({ error: "Choose what you would like help writing." }, { status: 400 });
  }
  if (requestTouchesCommercialData(body)) {
    return NextResponse.json({ error: "Assistance only writes descriptions and copy — never prices or stock." }, { status: 400 });
  }
  if (containsInlineImageDataUrl(body)) {
    return NextResponse.json({ error: INLINE_MEDIA_PERSISTENCE_MESSAGE, code: INLINE_MEDIA_PERSISTENCE_CODE }, { status: 503 });
  }

  try {
    const business = await prisma.business.findUnique({
      where: { id: businessId },
      select: { name: true, category: true },
    }).catch(() => null);
    const designContext = designContextFromDraftJson(null, {
      businessName: typeof body.businessName === "string" ? body.businessName.slice(0, 120) : business?.name ?? "",
      categoryKey: isCategoryKey(body.categoryKey) ? body.categoryKey : null,
    });

    const outcome = await writeStudioCopy({
      businessId,
      userId: session.userId,
      designContext,
      kind: body.kind,
      categoryKey: isCategoryKey(body.categoryKey) ? body.categoryKey : null,
      businessName: typeof body.businessName === "string" ? body.businessName.slice(0, 120) : business?.name ?? null,
      subjectName: typeof body.name === "string" ? body.name.slice(0, 120) : null,
      notes: typeof body.notes === "string" ? body.notes.slice(0, 300) : null,
      attributes: Array.isArray(body.attributes) ? body.attributes.slice(0, 8).map((entry) => String(entry).slice(0, 60)) : undefined,
      location: typeof body.location === "string" ? body.location.slice(0, 80) : null,
      question: typeof body.question === "string" ? body.question.slice(0, 200) : null,
      count: 3,
    });

    return NextResponse.json({
      suggestions: outcome.suggestions,
      label: ASSIST_LABELS[body.kind],
      requiresApproval: true,
      deterministic: outcome.deterministic,
      provider: outcome.provider,
      rejected: outcome.rejected,
      note: outcome.note || "Review and edit before saving. Nothing is published until you publish.",
    });
  } catch (error) {
    const mapped = publicErrorMessage(error, SAFE_ERRORS.saveFailed);
    return NextResponse.json({ error: mapped.message }, { status: mapped.status });
  }
}

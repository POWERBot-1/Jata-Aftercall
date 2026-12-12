/**
 * Native OpenPage generation & conversational refinement endpoint.
 *
 * OpenPage's browser-side Gemini key and standalone /api/generate endpoint are intentionally
 * not used. The editor requests tenant-authorized generation or refinement from JATA's
 * server-side design engine, grounded strictly in the business's own DB records (profile,
 * products, services, uploaded media, and public merchant payment instructions).
 */
import { NextResponse } from "next/server";
import { getSession } from "@/lib/auth";
import { assertStudioWebsiteAccess } from "@/lib/experience/tenant";
import { getInteractiveEntitlement } from "@/lib/experience/entitlement";
import { rateLimit } from "@/lib/rate-limit";
import prisma from "@/lib/db";
import { publicErrorMessage, SAFE_ERRORS } from "@/lib/safeError";
import { loadStudioGenerationContext } from "@/lib/openpage/serverContext";
import { understandBrief } from "@/lib/openpage/requirements";
import { interpretDesignBrief } from "@/lib/openpage/aiInterpretation";
import { buildNativeOpenPageSite, refineNativeOpenPageSite, type GroundedPaymentInfo } from "@/lib/openpage/native-builder";
import type { SiteConfig } from "@/vendor/openpage/src/blocks/types";

export const dynamic = "force-dynamic";

function parsePublicPaymentInfo(raw: unknown): GroundedPaymentInfo | null {
  if (typeof raw !== "string" || !raw.trim()) return null;
  const out: GroundedPaymentInfo = {
    mpesaPaybill: null,
    mpesaAccount: null,
    mpesaTill: null,
    mpesaPochi: null,
    bankName: null,
    bankAccount: null,
    bankAccountName: null,
    paymentLink: null,
    cashOnDelivery: false,
    instructions: null,
  };
  const leftovers: string[] = [];
  for (const part of raw.split("|").map((p) => p.trim()).filter(Boolean)) {
    const pb = part.match(/^M-Pesa Paybill:\s*([^\s(]+)(?:\s*\(Account:\s*([^)]+)\))?$/i);
    if (pb) { out.mpesaPaybill = pb[1].trim(); out.mpesaAccount = pb[2]?.trim() || null; continue; }
    const till = part.match(/^M-Pesa Buy Goods Till:\s*(.+)$/i);
    if (till) { out.mpesaTill = till[1].trim(); continue; }
    const pochi = part.match(/^Pochi la Biashara:\s*(.+)$/i);
    if (pochi) { out.mpesaPochi = pochi[1].trim(); continue; }
    const bank = part.match(/^Bank:\s*(.+?)\s*\(Acc:\s*([^)]+)\)$/i);
    if (bank) { out.bankName = bank[1].trim(); out.bankAccount = bank[2].trim(); continue; }
    const link = part.match(/^Payment Link:\s*(.+)$/i);
    if (link) { out.paymentLink = link[1].trim(); continue; }
    if (/cash on delivery|pay on arrival/i.test(part)) { out.cashOnDelivery = true; continue; }
    if (!/^Payment method:/i.test(part)) leftovers.push(part);
  }
  if (leftovers.length > 0) out.instructions = leftovers.join(" · ");
  return out;
}

function parseHours(raw: string | null): Record<string, string> | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, string>) : null;
  } catch {
    return null;
  }
}

export async function POST(request: Request) {
  const session = await getSession();
  if (!session) return NextResponse.json({ error: SAFE_ERRORS.signIn }, { status: 401 });

  const limit = rateLimit(request, { key: "openpage-native-generate", max: 12, windowMs: 60_000 });
  if (!limit.allowed) return limit.response!;

  let body: Record<string, unknown>;
  try { body = await request.json(); } catch {
    return NextResponse.json({ error: "We couldn't read that website brief." }, { status: 400 });
  }
  const websiteId = typeof body.websiteId === "string" ? body.websiteId.trim() : "";
  const prompt = typeof body.prompt === "string" ? body.prompt.trim().slice(0, 1200) : "";
  const mode = body.mode === "refine" ? "refine" : "generate";
  if (!websiteId) return NextResponse.json({ error: "Choose a website first." }, { status: 400 });
  if (prompt.length < 4) return NextResponse.json({ error: "Describe the website or edit you want to make." }, { status: 400 });

  try {
    const access = await assertStudioWebsiteAccess(websiteId, session, "edit");
    const entitlement = await getInteractiveEntitlement(access.businessId);
    if (!entitlement.entitled) {
      return NextResponse.json({ error: entitlement.reason, code: "website_studio_entitlement_required" }, { status: 402 });
    }

    const loaded = await loadStudioGenerationContext(access.businessId);
    if ("error" in loaded) {
      return NextResponse.json({ error: loaded.error, ...(loaded.code ? { code: loaded.code } : {}) }, { status: loaded.status });
    }
    const { context } = loaded;

    // Tenant-scoped reads ONLY for access.businessId (never private credentials).
    const [businessExtras, products, services, mediaAssets, paymentConfig, nativeDocument] = await Promise.all([
      prisma.business.findUnique({
        where: { id: access.businessId },
        select: { logoUrl: true, coverUrl: true },
      }),
      prisma.product.findMany({
        where: { businessId: access.businessId, isActive: true },
        orderBy: [{ isFeatured: "desc" }, { sortOrder: "asc" }],
        take: 12,
        select: { id: true, name: true, description: true, category: true, basePriceKES: true, imageUrl: true },
      }),
      prisma.service.findMany({
        where: { businessId: access.businessId, isActive: true },
        orderBy: [{ isFeatured: "desc" }, { sortOrder: "asc" }],
        take: 12,
        select: { id: true, title: true, description: true, category: true, priceLabel: true, priceFrom: true, depositKES: true, pricingType: true },
      }),
      prisma.mediaAsset.findMany({
        where: { businessId: access.businessId },
        orderBy: { createdAt: "desc" },
        take: 24,
        select: { id: true, url: true, kind: true, alt: true },
      }),
      prisma.merchantPaymentConfig.findUnique({
        where: { businessId: access.businessId },
        select: { publicInfo: true, isActive: true },
      }).catch(() => null),
      prisma.openPageSiteDocument.findUnique({
        where: { websiteId: access.websiteId },
        select: { draftJson: true, draftVersion: true },
      }),
    ]);

    const parsedPayment =
      paymentConfig && paymentConfig.isActive !== false ? parsePublicPaymentInfo(paymentConfig.publicInfo) : null;

    const groundedBusiness = {
      id: context.business.id,
      name: context.business.name,
      slug: context.business.slug,
      categoryKey: context.business.categoryKey,
      description: context.business.description,
      location: context.business.location,
      phone: context.business.phone,
      whatsapp: context.business.whatsapp,
      logoUrl: businessExtras?.logoUrl ?? null,
      coverUrl: businessExtras?.coverUrl ?? null,
      openingHours: parseHours(context.business.openingHours),
    };

    if (mode === "refine" && body.currentConfig && typeof body.currentConfig === "object") {
      const refined = refineNativeOpenPageSite({
        instruction: prompt,
        currentConfig: body.currentConfig as SiteConfig,
        business: groundedBusiness,
        media: mediaAssets,
        payment: parsedPayment,
      });
      return NextResponse.json({
        config: refined.config,
        source: "template",
        provider: { key: "jata-local", label: "JATA Website Studio", modelKey: "openpage-native-refiner" },
        reply: refined.reply,
        changes: refined.changes,
        suggestions: refined.suggestions,
        saved: false,
        baseDraftVersion: nativeDocument?.draftVersion ?? 0,
        reviewPolicy: "Refined layout is a draft. Verify all business facts, prices, contact details, images and claims before publishing.",
      });
    }

    const requirements = understandBrief(prompt, context.facts);
    const interpretation = await interpretDesignBrief({
      businessId: access.businessId,
      prompt,
      facts: context.facts,
      requirements,
    });
    const provider = interpretation?.provider ?? { key: "jata-local", label: "JATA built-in", modelKey: "openpage-native-builder" };
    const built = buildNativeOpenPageSite({
      prompt,
      requirements,
      business: groundedBusiness,
      products,
      services,
      media: mediaAssets,
      payment: parsedPayment,
      directionNote: interpretation?.note || null,
      providerLabel: provider.label,
    });

    return NextResponse.json({
      config: built.config,
      source: interpretation?.usedModel ? "ai" : "template",
      provider,
      directionNote: interpretation?.note || null,
      buildSummary: built.buildSummary,
      reply: `Built a ${built.config.pages?.length ?? 1}-page website (${built.buildSummary.pagesCreated.join(", ")}) using the ${built.buildSummary.interpretedStyle} direction. Review every block, upload or generate photos in the Media tab, and publish when ready.`,
      changes: built.buildSummary.pagesCreated.map((p) => `Page ready: ${p}`),
      suggestions: [
        "Add a photo gallery",
        "Add customer payment details",
        "Make it lighter and minimal",
        "Add an FAQ section",
      ],
      notes: [...built.buildSummary.missingFacts, ...built.buildSummary.guardrails].slice(0, 12),
      saved: false,
      baseDraftVersion: nativeDocument?.draftVersion ?? 0,
      reviewPolicy: "Generated layout is a draft. Verify all business facts, product content, prices, contact details, images and claims before publishing.",
    });
  } catch (error) {
    const mapped = publicErrorMessage(error, SAFE_ERRORS.saveFailed);
    if (mapped.status === 500) console.error("openpage native generation failed");
    return NextResponse.json({ error: mapped.message }, { status: mapped.status });
  }
}

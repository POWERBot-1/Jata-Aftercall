import { notFound } from "next/navigation";
import type { Metadata } from "next";
import prisma from "@/lib/db";
import { getSession } from "@/lib/auth";
import { resolveTheme } from "@/lib/themes";
import BusinessPage from "@/components/BusinessPage";
import { publicPageDecision, type PublicBusinessAccess, type PublicViewer } from "@/lib/publication";
import { ensureReferralCode, referralPath } from "@/lib/referral";
import { getAIFrontDeskPublication } from "@/lib/ai-publication";
import { requestCache } from "@/lib/request-cache";
import { DemoShowcaseBand } from "@/components/storefront/DemoShowcaseBand";
import { buildDemoShowcase, DEMO_SHOWCASES } from "@/lib/demoShowcase";
import { DEMO_BUSINESSES, DEMO_PAYMENT_PREFIX } from "@/lib/demoData";
import { isCurrentPublicOffer, isVerifiedDemoRecord } from "@/lib/demoContent";
import { resolveDemoContacts, isPublicDemoRow } from "@/lib/demoContact";
import { loadRequestableCatalogue } from "@/lib/business-hub/catalogue";
import { listLivePromotions } from "@/lib/business-hub/promotions";
import { isLoyaltyEnabled } from "@/lib/business-hub/loyalty";
import { publicLoyaltyRewards } from "@/lib/business-hub/loyaltyPoints";
import { accentForLegacyTheme, resolveHeroImage, storefrontThemeFor } from "@/lib/storefront/theme";
import {
  getDefaultOpenPageSite,
  resolveOpenPagePublicConfig,
  validateStoredOpenPageDraft,
} from "@/lib/openpage/public-site";
import { resolveLegacySiteAsOpenPageConfig } from "@/lib/openpage/migrate-legacy";
import { getInteractiveEntitlement } from "@/lib/experience/entitlement";
import { OpenPagePublicSite } from "@/components/studio/openpage/OpenPagePublicSite";
import type { SiteConfig } from "@/vendor/openpage/src/blocks/types";

export const dynamic = "force-dynamic";

type Props = { params: Promise<{ slug: string }>; searchParams?: Promise<{ preview?: string }> };

// M11 #418: one per-request load shared by `generateMetadata` and the page body, so
// the SSR root segment completes with the metadata and the hydration bootstrap
// scripts are emitted after the content (see lib/request-cache.ts).
const getBusiness = requestCache(async (slug: string) => {
  return prisma.business.findUnique({
    where: { slug },
    include: {
      owner: { select: { email: true } },
      payments: {
        where: { NOT: { reference: { startsWith: DEMO_PAYMENT_PREFIX } } },
        select: { reference: true },
        take: 1,
      },
      services: { orderBy: { sortOrder: "asc" } },
      offer: true,
      subscription: true,
      members: { select: { userId: true, role: true } },
    },
  });
});

// Once a default Studio site exists, its per-site publication state is authoritative.
// Do not fall through to the classic BusinessPage when that Studio site is unpublished.
const getDefaultStudioWebsite = requestCache(async (businessId: string) => {
  return prisma.studioWebsite.findFirst({
    where: { businessId, isDefault: true, status: "UNPUBLISHED" },
    select: { id: true, status: true },
  });
});

const getDefaultOpenPageSiteCached = requestCache(getDefaultOpenPageSite);

const resolveLegacySiteCached = requestCache(
  async (businessId: string, allowDraft: boolean, preferDraft: boolean) => {
    try {
      return await resolveLegacySiteAsOpenPageConfig(businessId, { allowDraft, preferDraft });
    } catch {
      return null;
    }
  },
);

function accessOf(business: NonNullable<Awaited<ReturnType<typeof getBusiness>>>): PublicBusinessAccess {
  return {
    isPublished: business.isPublished,
    ownerId: business.ownerId,
    ownerMemberIds: business.members.filter((member) => member.role === "OWNER").map((member) => member.userId),
  };
}

function verifiedDemoFixture(business: NonNullable<Awaited<ReturnType<typeof getBusiness>>>) {
  const identity = {
    slug: business.slug,
    name: business.name,
    ownerEmail: business.owner?.email,
    paymentReferences: business.payments?.map((payment) => payment.reference) ?? [],
  };
  const verified = isVerifiedDemoRecord(identity) || isPublicDemoRow(identity);
  return verified ? DEMO_BUSINESSES.find((demo) => demo.slug === business.slug) : undefined;
}

async function viewerFromSessionUncached(): Promise<PublicViewer> {
  const session = await getSession();
  if (!session) return null;
  return { userId: session.userId, role: session.role };
}

// M11 #418: shared per-request with generateMetadata and the body (lib/request-cache.ts).
const viewerFromSession = requestCache(viewerFromSessionUncached);

// M11 #418: the classic-fallback tail (referral mint + AI entitlement) is part of the same
// per-request data load metadata awaits — no body-only await may lag the root segment.
const classicPageExtras = requestCache(async (businessId: string) => {
  const code = await ensureReferralCode(businessId);
  let aiFrontDeskLive = false;
  try {
    // The link is offered only for a Front Desk that would actually answer: published, switched
    // on and covered by a server-verified subscription. An entitled-but-draft desk 404s at
    // /b/<slug>/ai, so linking it would hand the customer a dead button.
    aiFrontDeskLive = (await getAIFrontDeskPublication(businessId)).publiclyOperational === true;
  } catch {
    aiFrontDeskLive = false;
  }
  return { code, aiFrontDeskLive };
});

/**
 * Business Hub data for the classic page (§A–§E), loaded once per request and shared by
 * `generateMetadata` and the body.
 *
 * Every call is scoped by the business id and returns only public data:
 *   • the catalogue a customer may request from — the product catalogue plus the services the
 *     page itself lists, priced by the platform's own pricing rule,
 *   • LIVE promotions only — an expired promotion never reaches this page,
 *   • whether the owner has enabled loyalty (a read; nothing is created by a page view).
 * A failure here degrades the page to its previous behaviour rather than blanking it.
 */
const businessHubExtras = requestCache(async (businessId: string) => {
  const [products, promotions, loyaltyEnabled, points] = await Promise.all([
    loadRequestableCatalogue(businessId, { take: 24 }).catch(() => []),
    listLivePromotions(businessId).catch(() => []),
    isLoyaltyEnabled(businessId).catch(() => false),
    // The Loyalty Rewards section is rendered in every state, so this returns the STATE rather
    // than a boolean: `active` publishes the configured programme, `inactive` announces that
    // points are not available yet, and `unknown` — a lookup that failed — keeps the section with
    // a neutral message. It fails closed: only `active` offers a customer the card-code lookup.
    publicLoyaltyRewards(businessId),
  ]);
  return { products, promotions, loyaltyEnabled, points };
});

function canPreviewDraft(business: NonNullable<Awaited<ReturnType<typeof getBusiness>>>, viewer: PublicViewer): boolean {
  if (!viewer) return false;
  if (viewer.role === "ADMIN") return true;
  if (viewer.userId === business.ownerId) return true;
  return (business.members || []).some((member) => member.userId === viewer.userId);
}

export async function generateMetadata({ params, searchParams }: Props): Promise<Metadata> {
  const { slug } = await params;
  const business = await getBusiness(slug);
  if (!business) return { title: "Page not found", robots: { index: false, follow: false } };
  const viewer = await viewerFromSession();
  const decision = publicPageDecision({ business: accessOf(business), viewer });
  if (decision === "missing" || decision === "not_found") {
    return { title: "Page not found", robots: { index: false, follow: false } };
  }

  // Metadata must select the same authorized draft as the page, including after publication.
  // A public/foreign preview query cannot select draft SEO or alter live indexing.
  const draftAllowed = canPreviewDraft(business, viewer);
  const preferDraft = draftAllowed && (await searchParams)?.preview === "draft";
  const nativeSite = await getDefaultOpenPageSiteCached(business.id);
  if (nativeSite?.status === "SUSPENDED") return { title: "Page not found", robots: { index: false, follow: false } };
  const native = resolveOpenPagePublicConfig(nativeSite, {
    allowDraft: draftAllowed,
    preferDraft: draftAllowed && (preferDraft || decision === "preview"),
  });
  if (native && (!native.isPreview ? (await getInteractiveEntitlement(business.id)).entitled : true)) {
    const siteName = typeof native.config.name === "string" ? native.config.name : business.name;
    const siteSeo = (native.config as { seo?: { title?: string; description?: string; ogImage?: string } }).seo;
    const homePage = ((native.config as { pages?: Array<{ path?: string; seo?: { title?: string; description?: string; ogImage?: string } }> }).pages ?? [])
      .find((entry) => !entry.path || entry.path === "/");
    const seoTitle = homePage?.seo?.title?.trim() || siteSeo?.title?.trim() || `${siteName} | ${business.name}`;
    const seoDescription = homePage?.seo?.description?.trim() || siteSeo?.description?.trim() || business.description || `${siteName} — ${business.location || business.category}.`;
    const seoImage = homePage?.seo?.ogImage?.trim() || siteSeo?.ogImage?.trim() || undefined;
    return {
      title: seoTitle,
      description: seoDescription,
      alternates: { canonical: `/b/${business.slug}` },
      openGraph: {
        title: seoTitle,
        description: seoDescription,
        ...(seoImage ? { images: [{ url: seoImage }] } : {}),
      },
      robots: native.isPreview ? { index: false, follow: false } : undefined,
    };
  }
  if (nativeSite?.status === "PUBLISHED" && (nativeSite.publishedJson !== null || nativeSite.publishedVersion > 0)) {
    return { title: "Page not found", robots: { index: false, follow: false } };
  }
  const wantDraft = draftAllowed && (preferDraft || decision === "preview");
  if (wantDraft && nativeSite?.draftJson && !validateStoredOpenPageDraft(nativeSite.draftJson).valid) {
    return { title: `Draft preview error · ${business.name}`, robots: { index: false, follow: false } };
  }
  // Seamless OpenPage rendering for any unmigrated legacy BusinessExperience website.
  const legacyOpenPage = await resolveLegacySiteCached(business.id, draftAllowed, wantDraft);
  if (legacyOpenPage && (legacyOpenPage.isPreview || (await getInteractiveEntitlement(business.id)).entitled)) {
    const seoTitle = legacyOpenPage.config.seo?.title?.trim() || `${legacyOpenPage.config.name || business.name} | ${business.name}`;
    const seoDescription = legacyOpenPage.config.seo?.description?.trim() || business.description || `${business.name} — ${business.location || business.category}.`;
    return {
      title: seoTitle,
      description: seoDescription,
      alternates: { canonical: `/b/${business.slug}` },
      robots: legacyOpenPage.isPreview ? { index: false, follow: false } : undefined,
    };
  }
  if (!legacyOpenPage && await getDefaultStudioWebsite(business.id)) {
    return { title: "Page not found", robots: { index: false, follow: false } };
  }
  // Share the classic-fallback tail with the body (M11 #418): one per-request load total. The
  // Business Hub read is shared for the same reason, and it is awaited on every classic render
  // (not only the public one) because the body awaits it on every classic render too — a
  // body-only await is what lags the root segment behind the head.
  await Promise.all([
    decision === "public" ? classicPageExtras(business.id) : Promise.resolve(null),
    businessHubExtras(business.id),
  ]);

  const title = `${business.name} | ${business.location || business.category}`;
  const demoFixture = verifiedDemoFixture(business);
  const description =
    demoFixture?.description ||
    business.description ||
    `${business.name} — ${business.category} in ${business.location || "Kenya"}. WhatsApp, call, directions, services & offers.`;
  return {
    title,
    description,
    openGraph: {
      title,
      description,
      url: `/b/${business.slug}`,
      type: "website",
      siteName: "JATA AFTERCALL",
      images: [{ url: "/og.jpg", width: 1200, height: 630, alt: `${business.name} — JATA AFTERCALL` }],
    },
    twitter: { card: "summary_large_image", title, description, images: ["/og.jpg"] },
    alternates: { canonical: `/b/${business.slug}` },
    robots: decision === "preview" || preferDraft ? { index: false, follow: false } : undefined,
  };
}

export default async function PublicBusinessPage({ params, searchParams }: Props) {
  const { slug } = await params;
  const business = await getBusiness(slug);
  const viewer = await viewerFromSession();
  const decision = publicPageDecision({ business: business ? accessOf(business) : null, viewer });
  if (!business || decision === "missing" || decision === "not_found") notFound();

  // ── Interactive Business: category-aware experience (§4, §39) ──
  // The existing /b/<slug> route is preserved; a business with a published experience is
  // rendered by the experience engine, everyone else keeps the classic AFTERCALL page.
  const draftAllowed = canPreviewDraft(business, viewer);
  // Owners (and only owners) can ask to see their unpublished draft next to the live site.
  const previewParam = (await searchParams)?.preview;
  const preferDraft = draftAllowed && previewParam === "draft";
  const nativeSite = await getDefaultOpenPageSiteCached(business.id);
  if (nativeSite?.status === "SUSPENDED") notFound();
  const native = resolveOpenPagePublicConfig(nativeSite, {
    allowDraft: draftAllowed,
    preferDraft: draftAllowed && (preferDraft || decision === "preview"),
  });
  if (native) {
    if (!native.isPreview && !(await getInteractiveEntitlement(business.id)).entitled) notFound();
    const aiPub = native.isPreview
      ? { publiclyOperational: false }
      : await getAIFrontDeskPublication(business.id).catch(() => ({ publiclyOperational: false }));
    return (
      <OpenPagePublicSite
        config={native.config as unknown as SiteConfig}
        pagePath="/"
        basePath={`/b/${business.slug}`}
        preview={native.isPreview}
        aiFrontDeskLive={aiPub.publiclyOperational}
      />
    );
  }
  if (nativeSite?.status === "PUBLISHED" && (nativeSite.publishedJson !== null || nativeSite.publishedVersion > 0)) notFound();

  const wantDraft = draftAllowed && (preferDraft || decision === "preview");
  if (wantDraft && nativeSite?.draftJson) {
    const draftValidation = validateStoredOpenPageDraft(nativeSite.draftJson);
    if (!draftValidation.valid) {
      return (
        <main className="mx-auto flex min-h-[60vh] max-w-xl flex-col items-center justify-center p-6 text-center" data-openpage-draft-error="true">
          <div className="w-full rounded-2xl border border-red-300 bg-red-50 p-6 space-y-3">
            <p className="text-xs font-semibold uppercase tracking-wide text-red-700">Private Draft Preview</p>
            <h1 className="text-lg font-bold text-zinc-900">Your saved draft could not be previewed</h1>
            <p className="text-sm text-zinc-700">
              {draftValidation.error || "The saved draft configuration is invalid."} Customers cannot see this draft. Open Website Studio to repair or regenerate your draft.
            </p>
            <div className="pt-2">
              <a
                href={`/dashboard/businesses/${business.id}/studio`}
                className="inline-flex items-center rounded-lg bg-zinc-900 px-4 py-2 text-xs font-semibold text-white hover:bg-zinc-800"
              >
                Open Website Studio
              </a>
            </div>
          </div>
        </main>
      );
    }
  }

  // Seamless OpenPage rendering for any unmigrated legacy BusinessExperience website.
  const legacyOpenPage = await resolveLegacySiteCached(business.id, draftAllowed, wantDraft);

  if (legacyOpenPage) {
    if (!legacyOpenPage.isPreview && !(await getInteractiveEntitlement(business.id)).entitled) {
      // Expired/inactive Website Studio entitlement falls back gracefully to the classic public page.
    } else {
      const aiPub = legacyOpenPage.isPreview
        ? { publiclyOperational: false }
        : await getAIFrontDeskPublication(business.id).catch(() => ({ publiclyOperational: false }));
      return (
        <OpenPagePublicSite
          config={legacyOpenPage.config}
          pagePath="/"
          basePath={`/b/${business.slug}`}
          preview={legacyOpenPage.isPreview}
          aiFrontDeskLive={aiPub.publiclyOperational}
        />
      );
    }
  }

  if (!legacyOpenPage && await getDefaultStudioWebsite(business.id)) notFound();

  // Graceful expiry check — lazy evaluation (§40)
  let showExpiredBanner = false;
  if (business.subscription) {
    const now = new Date();
    if (business.subscription.expiresAt && now > business.subscription.expiresAt) {
      showExpiredBanner = true;
    }
  }

  // The public storefront inherits the JATA AFTERCALL platform identity from ONE place: the
  // business keeps its name, imagery, copy and (validated) accent; the platform keeps the
  // structure. `resolveTheme` stays the legacy business theme for the classic panels; the page's
  // chrome now comes from the storefront tokens so the page belongs to the product.
  const theme = resolveTheme(business.theme);
  const storefront = storefrontThemeFor({
    businessName: business.name,
    category: business.category,
    accentHex: accentForLegacyTheme(business.theme),
  });
  // IMAGE IS EVERYTHING — with nothing invented. Only imagery the platform actually holds for this
  // business is used. First choice is the business's own uploaded cover. A verified demo fixture
  // falls back to its own illustrative photograph, always captioned as illustrative — it is the
  // platform's asset for that fixture, never a generated stand-in for a real business. Every other
  // page without a cover gets the intentional fallback composition, not a stock photograph.
  const demoHero = verifiedDemoFixture(business) ? DEMO_SHOWCASES[business.slug] : undefined;
  const hero = resolveHeroImage({
    coverUrl: business.coverUrl,
    demoImage: demoHero ? { path: demoHero.image, alt: demoHero.imageAlt } : null,
  });

  // Stage 2: the referral CTA is shown to public visitors of an eligible (published, not
  // suspended) page. The code is minted lazily on first eligible use. Shared with
  // generateMetadata through the request cache (M11 #418).
  let referralHref: string | null = null;
  let aiFrontDeskLive = false;
  if (decision === "public") {
    const extras = await classicPageExtras(business.id);
    if (extras.code) referralHref = referralPath(extras.code);
    aiFrontDeskLive = extras.aiFrontDeskLive;
  }

  const demoFixture = verifiedDemoFixture(business);
  const isDemoBusiness = Boolean(demoFixture);
  const isPropertyDemo = demoFixture?.slug === "john-kamau-properties";
  // Read-only presentation resolution for VERIFIED fictional demo rows whose production data
  // still holds the historical 0700 000 00x placeholders. No database write, no effect on a real
  // customer row, and no invented number for an unverifiable business (Phase 15 proposal only).
  const displayedContacts = resolveDemoContacts(
    {
      slug: business.slug,
      name: business.name,
      ownerEmail: business.owner?.email,
      paymentReferences: business.payments?.map((payment) => payment.reference) ?? [],
    },
    { phone: business.phone, whatsapp: business.whatsapp },
  );
  const activeServices = business.services.filter(
    (service) => service.isActive === true && Boolean(service.title?.trim()),
  );
  const displayedServices = demoFixture
    ? activeServices.map((service) => {
        const sample = demoFixture.services.find((entry) => entry.title === service.title);
        return {
          ...service,
          description:
            sample?.description ??
            (isPropertyDemo
              ? "Fictional property category only; this is not an available listing."
              : "Fictional sample service entry; details and prices are examples only."),
        };
      })
    : activeServices;
  // Business Hub: catalogue, live promotions and the loyalty switch (§A, §C, §D).
  const hub = await businessHubExtras(business.id);

  const currentOffer = isCurrentPublicOffer(business.offer) ? business.offer : null;
  const demoOffer =
    demoFixture && !isPropertyDemo && currentOffer
      ? { title: demoFixture.offer.title, subtitle: demoFixture.offer.subtitle }
      : null;
  const displayedOffer = demoFixture ? demoOffer : currentOffer;

  // The showcase requires both the verified seed identity and a public route with active services.
  // Its sample offer text comes from the fixture, never arbitrary persisted wording.
  const showcase = demoFixture
    ? buildDemoShowcase({
        slug: business.slug,
        decision,
        isVerifiedDemo: true,
        business: { name: business.name, category: business.category, location: business.location },
        services: displayedServices,
        offer: business.offer,
      })
    : null;

  return (
    <>
      {isDemoBusiness ? (
        <p role="note" className="bg-amber-100 px-4 py-2 text-center text-xs font-semibold text-amber-950">
          Fictional demo page. Names, contact details, services, offers and prices are synthetic examples — not a live
          business or current offer, quote, property listing or availability.
        </p>
      ) : null}
      {showcase ? <DemoShowcaseBand {...showcase} /> : null}
      {decision === "preview" && (
        <div className="bg-zinc-900 py-2 text-center text-xs font-semibold text-white">Draft preview. Only you can see this unpublished page.</div>
      )}
      {showExpiredBanner && business.isPublished && (
        <div className="bg-amber-100 py-2 text-center text-xs font-semibold text-amber-900">
          This page&apos;s subscription has expired — contact the owner to renew.
        </div>
      )}
      <BusinessPage
        business={{
          id: business.id,
          slug: business.slug,
          name: business.name,
          category: business.category,
          phone: displayedContacts.phone,
          whatsapp: displayedContacts.whatsapp,
          location: business.location,
          lat: business.lat,
          lng: business.lng,
          description: demoFixture?.description ?? business.description,
          theme: business.theme,
          aftercallMsg: business.aftercallMsg,
          openingHours: business.openingHours,
          socialLinks: business.socialLinks,
          logoUrl: business.logoUrl,
        }}
        services={displayedServices}
        offer={displayedOffer}
        theme={storefront.tokens}
        artLabel={storefront.art.label}
        hero={hero}
        referralHref={referralHref}
        aiFrontDeskLive={aiFrontDeskLive}
        demoPage={isDemoBusiness}
        products={hub.products}
        promotions={hub.promotions}
        loyaltyEnabled={hub.loyaltyEnabled}
        pointsEnabled={hub.points.status === "active"}
        loyaltyRewards={hub.points}
      />
    </>
  );
}

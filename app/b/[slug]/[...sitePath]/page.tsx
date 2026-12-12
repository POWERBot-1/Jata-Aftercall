import { notFound } from "next/navigation";
import type { Metadata } from "next";
import prisma from "@/lib/db";
import { getSession } from "@/lib/auth";
import { publicPageDecision } from "@/lib/publication";
import { getDefaultOpenPageSite, resolveOpenPagePublicConfig } from "@/lib/openpage/public-site";
import { resolveLegacySiteAsOpenPageConfig } from "@/lib/openpage/migrate-legacy";
import { getInteractiveEntitlement } from "@/lib/experience/entitlement";
import { getAIFrontDeskPublication } from "@/lib/ai-publication";
import { OpenPagePublicSite } from "@/components/studio/openpage/OpenPagePublicSite";
import type { SiteConfig } from "@/vendor/openpage/src/blocks/types";

export const dynamic = "force-dynamic";

type Props = {
  params: Promise<{ slug: string; sitePath: string[] }>;
  searchParams?: Promise<{ preview?: string }>;
};

async function loadOpenPageSubRoute(
  slug: string,
  sitePath: string[],
  previewRequested: boolean,
): Promise<{ config: SiteConfig; businessName: string; isPreview: boolean; aiFrontDeskLive: boolean; pagePath: string } | null> {
  const business = await prisma.business.findUnique({
    where: { slug },
    select: {
      id: true,
      ownerId: true,
      isPublished: true,
      status: true,
      members: { select: { userId: true, role: true } },
      name: true,
    },
  });
  if (!business || business.status === "SUSPENDED") return null;
  const session = await getSession();
  const viewer = session ? { userId: session.userId, role: session.role } : null;
  const decision = publicPageDecision({
    business: {
      isPublished: business.isPublished,
      ownerId: business.ownerId,
      ownerMemberIds: business.members.filter((member) => member.role === "OWNER").map((member) => member.userId),
    },
    viewer,
  });
  if (decision === "missing" || decision === "not_found") return null;

  const draftAllowed = Boolean(
    viewer &&
      (viewer.role === "ADMIN" ||
        viewer.userId === business.ownerId ||
        business.members.some((member) => member.userId === viewer.userId)),
  );
  const preferDraft = draftAllowed && (previewRequested || decision === "preview");

  // 1. Canonical multi-page OpenPage document on the default StudioWebsite
  const nativeSite = await getDefaultOpenPageSite(business.id);
  if (nativeSite?.status === "SUSPENDED") return null;
  const native = resolveOpenPagePublicConfig(nativeSite, { allowDraft: draftAllowed, preferDraft });
  if (native) {
    if (!native.isPreview && !(await getInteractiveEntitlement(business.id)).entitled) return null;
    const config = native.config as unknown as SiteConfig;
    const expectedPath = `/${sitePath.filter(Boolean).join("/")}`;
    const normalizePath = (value: string) => `/${value.split("/").filter(Boolean).join("/")}`;
    if ((config.pages ?? []).some((page) => normalizePath(page.path) === normalizePath(expectedPath))) {
      const aiPub = native.isPreview
        ? { publiclyOperational: false }
        : await getAIFrontDeskPublication(business.id).catch(() => ({ publiclyOperational: false }));
      return {
        config,
        businessName: business.name,
        isPreview: native.isPreview,
        aiFrontDeskLive: aiPub.publiclyOperational,
        pagePath: expectedPath,
      };
    }
  }

  // 2. Non-default StudioWebsite addressed by single-segment websiteSlug (rendered canonically via OpenPage)
  if (sitePath.length === 1) {
    const websiteSlug = sitePath[0];
    const secondary = await prisma.studioWebsite.findFirst({
      where: { businessId: business.id, slug: websiteSlug, isDefault: false },
      select: {
        id: true,
        slug: true,
        status: true,
        openPageDocument: {
          select: { draftJson: true, publishedJson: true, draftVersion: true, publishedVersion: true },
        },
      },
    });
    if (secondary && secondary.status !== "SUSPENDED") {
      const secondaryResolved = resolveOpenPagePublicConfig(
        {
          websiteId: secondary.id,
          slug: secondary.slug,
          status: secondary.status,
          draftJson: secondary.openPageDocument?.draftJson ?? null,
          publishedJson: secondary.openPageDocument?.publishedJson ?? null,
          draftVersion: secondary.openPageDocument?.draftVersion ?? 0,
          publishedVersion: secondary.openPageDocument?.publishedVersion ?? 0,
        },
        { allowDraft: draftAllowed, preferDraft },
      );
      if (secondaryResolved) {
        if (!secondaryResolved.isPreview && !(await getInteractiveEntitlement(business.id)).entitled) return null;
        return {
          config: secondaryResolved.config as unknown as SiteConfig,
          businessName: business.name,
          isPreview: secondaryResolved.isPreview,
          aiFrontDeskLive: false,
          pagePath: "/",
        };
      }
      const legacySecondary = await resolveLegacySiteAsOpenPageConfig(business.id, {
        allowDraft: draftAllowed,
        preferDraft,
        websiteSlug,
      });
      if (legacySecondary) {
        if (!legacySecondary.isPreview && !(await getInteractiveEntitlement(business.id)).entitled) return null;
        return {
          config: legacySecondary.config,
          businessName: business.name,
          isPreview: legacySecondary.isPreview,
          aiFrontDeskLive: false,
          pagePath: "/",
        };
      }
    }
  }

  return null;
}

export async function generateMetadata({ params, searchParams }: Props): Promise<Metadata> {
  const { slug, sitePath } = await params;
  const previewRequested = (await searchParams)?.preview === "draft";
  const siteSlug = sitePath.join("/");
  const resolved = await loadOpenPageSubRoute(slug, sitePath, previewRequested);
  if (!resolved) {
    return { title: "Website not found | JATA AFTERCALL", robots: { index: false, follow: false } };
  }
  const siteName = typeof resolved.config.name === "string" ? resolved.config.name : resolved.businessName;
  const normalizePath = (value: string) => `/${value.split("/").filter(Boolean).join("/")}`;
  const matchedPage = (resolved.config.pages ?? []).find(
    (entry) => normalizePath(entry.path) === normalizePath(resolved.pagePath),
  );
  const seoTitle =
    matchedPage?.seo?.title?.trim() ||
    resolved.config.seo?.title?.trim() ||
    `${matchedPage?.name ? `${matchedPage.name} · ` : ""}${siteName} | ${resolved.businessName}`;
  const seoDescription =
    matchedPage?.seo?.description?.trim() ||
    resolved.config.seo?.description?.trim() ||
    `${siteName} — ${resolved.businessName}`;
  const seoImage = matchedPage?.seo?.ogImage?.trim() || resolved.config.seo?.ogImage?.trim() || undefined;
  return {
    title: seoTitle,
    description: seoDescription,
    alternates: { canonical: `/b/${slug}/${siteSlug}` },
    openGraph: {
      title: seoTitle,
      description: seoDescription,
      ...(seoImage ? { images: [{ url: seoImage }] } : {}),
    },
    robots: resolved.isPreview ? { index: false, follow: false } : undefined,
  };
}

export default async function PublicStudioWebsitePage({ params, searchParams }: Props) {
  const { slug, sitePath } = await params;
  const previewRequested = (await searchParams)?.preview === "draft";
  const resolved = await loadOpenPageSubRoute(slug, sitePath, previewRequested);
  if (!resolved) notFound();

  return (
    <OpenPagePublicSite
      config={resolved.config}
      pagePath={resolved.pagePath}
      basePath={`/b/${slug}`}
      preview={resolved.isPreview}
      aiFrontDeskLive={resolved.aiFrontDeskLive}
    />
  );
}

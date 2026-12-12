import { notFound } from "next/navigation";
import type { Metadata } from "next";
import { loadStorefront, type StorefrontData } from "@/lib/experience/storefront";
import { seoMetadataFor } from "@/lib/experience/structuredData";
import { ExperienceSite } from "@/components/storefront/ExperienceSite";
import prisma from "@/lib/db";
import { getSession } from "@/lib/auth";
import { publicPageDecision } from "@/lib/publication";
import { getDefaultOpenPageSite, resolveOpenPagePublicConfig } from "@/lib/openpage/public-site";
import { getInteractiveEntitlement } from "@/lib/experience/entitlement";
import { OpenPagePublicSite } from "@/components/studio/openpage/OpenPagePublicSite";
import type { SiteConfig } from "@/vendor/openpage/src/blocks/types";

export const dynamic = "force-dynamic";

type Props = {
  params: Promise<{ slug: string; sitePath: string[] }>;
  searchParams?: Promise<{ preview?: string }>;
};

async function loadPublicSite(slug: string, siteSlug: string): Promise<StorefrontData | null> {
  if (siteSlug.includes("/")) return null;
  try {
    return await loadStorefront(slug, { websiteSlug: siteSlug });
  } catch {
    return null;
  }
}

async function loadNativeOpenPagePath(
  slug: string,
  sitePath: string[],
  previewRequested: boolean,
): Promise<{ config: SiteConfig; businessName: string; isPreview: boolean } | null> {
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

  const nativeSite = await getDefaultOpenPageSite(business.id);
  if (!nativeSite || nativeSite.status === "SUSPENDED") return null;
  const native = resolveOpenPagePublicConfig(nativeSite, { allowDraft: draftAllowed, preferDraft });
  if (!native) return null;
  if (!native.isPreview && !(await getInteractiveEntitlement(business.id)).entitled) return null;

  const config = native.config as unknown as SiteConfig;
  const expectedPath = `/${sitePath.filter(Boolean).join("/")}`;
  const normalizePath = (value: string) => `/${value.split("/").filter(Boolean).join("/")}`;
  if (!(config.pages ?? []).some((page) => normalizePath(page.path) === normalizePath(expectedPath))) return null;
  return { config, businessName: business.name, isPreview: native.isPreview };
}

export async function generateMetadata({ params, searchParams }: Props): Promise<Metadata> {
  const { slug, sitePath } = await params;
  const previewRequested = (await searchParams)?.preview === "draft";
  const siteSlug = sitePath.join("/");
  const native = await loadNativeOpenPagePath(slug, sitePath, previewRequested);
  if (native) {
    const siteName = typeof native.config.name === "string" ? native.config.name : native.businessName;
    return {
      title: `${siteName} | ${native.businessName}`,
      alternates: { canonical: `/b/${slug}/${siteSlug}` },
      robots: native.isPreview ? { index: false, follow: false } : undefined,
    };
  }
  const site = await loadPublicSite(slug, siteSlug);
  if (!site) return { title: "Website not found | JATA AFTERCALL", robots: { index: false, follow: false } };
  return seoMetadataFor({
    business: site.business,
    document: site.document,
    isPreview: false,
    canonicalPath: `/b/${site.business.slug}/${siteSlug}`,
  }) as Metadata;
}

export default async function PublicStudioWebsitePage({ params, searchParams }: Props) {
  const { slug, sitePath } = await params;
  const previewRequested = (await searchParams)?.preview === "draft";
  const siteSlug = sitePath.join("/");
  const native = await loadNativeOpenPagePath(slug, sitePath, previewRequested);
  if (native) {
    return (
      <OpenPagePublicSite
        config={native.config}
        pagePath={`/${sitePath.join("/")}`}
        basePath={`/b/${slug}`}
        preview={native.isPreview}
      />
    );
  }
  const site = await loadPublicSite(slug, siteSlug);
  if (!site) notFound();
  return <ExperienceSite data={site} previewNotice={null} />;
}

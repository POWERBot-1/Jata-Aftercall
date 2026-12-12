import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Wand2 } from "lucide-react";
import prisma from "@/lib/db";
import { loadWorkspace } from "@/lib/experience/workspace";
import { StudioTabs } from "@/components/dashboard/StudioTabs";
import { MediaLibrary } from "@/components/dashboard/MediaLibrary";
import { StudioHeroImagePanel } from "@/components/dashboard/StudioHeroImagePanel";
import { extractHeroImageFromSiteConfig } from "@/lib/openpage/hero-image";

export const metadata: Metadata = { title: "Gallery" };
export const dynamic = "force-dynamic";

/**
 * Business Media Gallery (100% read-only SSR).
 *
 * Shows the Website Studio opening-image chooser (category starter gallery + direct photo
 * upload via POST /api/media) followed by every uploaded, generated, and enhanced image in
 * JATA's durable MediaAsset store.
 */
export default async function PhotosPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const workspace = await loadWorkspace(id);
  if (!workspace) notFound();

  // Strictly read-only query of the default Website Studio site (zero DB writes on GET/SSR).
  const defaultSite = await prisma.studioWebsite.findFirst({
    where: { businessId: id, isDefault: true },
    select: {
      id: true,
      openPageDocument: {
        select: { draftJson: true, draftVersion: true },
      },
    },
  });

  const heroImageUrl =
    extractHeroImageFromSiteConfig(defaultSite?.openPageDocument?.draftJson) ||
    workspace.document.brand.heroImageUrl ||
    null;

  return (
    <div className="space-y-6">
      <header className="space-y-2">
        <p className="jata-kicker">Website studio</p>
        <h1 className="text-xl font-bold">Gallery</h1>
        <p className="text-sm text-zinc-600">
          Your images for {workspace.business.name} — opening image first, then every photo and created image you have saved for Website Studio.
        </p>
      </header>
      <StudioTabs businessId={id} capabilities={workspace.profile.capabilities} />
      <StudioHeroImagePanel
        businessId={id}
        businessName={workspace.business.name}
        websiteId={defaultSite?.id ?? null}
        categoryKey={workspace.profile.key}
        heroImageUrl={heroImageUrl}
        draftVersion={defaultSite?.openPageDocument?.draftVersion ?? null}
      />
      <section className="jata-card flex flex-wrap items-center justify-between gap-3">
        <div className="space-y-1">
          <h2 className="text-sm font-semibold">Place hero &amp; section photos in Website Studio</h2>
          <p className="text-xs text-zinc-600">
            Every photo you upload or generate below is immediately available inside the Website Studio Media panel for your hero, gallery, and feature blocks.
          </p>
        </div>
        <Link href={`/dashboard/businesses/${id}/studio`} className="jata-btn jata-btn-primary text-xs">
          <Wand2 size={14} /> Open Website Studio
        </Link>
      </section>
      <MediaLibrary businessId={id} heroImageUrl={heroImageUrl} />
    </div>
  );
}

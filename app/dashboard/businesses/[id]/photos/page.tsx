import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Wand2 } from "lucide-react";
import { loadWorkspace } from "@/lib/experience/workspace";
import { StudioTabs } from "@/components/dashboard/StudioTabs";
import { MediaLibrary } from "@/components/dashboard/MediaLibrary";

export const metadata: Metadata = { title: "Gallery" };
export const dynamic = "force-dynamic";

/**
 * Business Media Gallery.
 *
 * Stores every uploaded photo, generated image, and enhanced visual in JATA's durable
 * MediaAsset store so OpenPage Website Studio blocks can select and place them directly.
 */
export default async function PhotosPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const workspace = await loadWorkspace(id);
  if (!workspace) notFound();

  return (
    <div className="space-y-6">
      <header className="space-y-2">
        <p className="jata-kicker">Website studio</p>
        <h1 className="text-xl font-bold">Gallery</h1>
        <p className="text-sm text-zinc-600">
          Your images for {workspace.business.name} — upload photos, generate visuals, and place them directly onto any block in Website Studio.
        </p>
      </header>
      <StudioTabs businessId={id} capabilities={workspace.profile.capabilities} />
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
      <MediaLibrary businessId={id} heroImageUrl={workspace.document.brand.heroImageUrl || null} />
    </div>
  );
}

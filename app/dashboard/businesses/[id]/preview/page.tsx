import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft, ExternalLink, Wand2 } from "lucide-react";
import { loadWorkspace } from "@/lib/experience/workspace";
import { getDefaultOpenPageSite } from "@/lib/openpage/public-site";
import { StudioTabs } from "@/components/dashboard/StudioTabs";
import { PreviewClient } from "@/components/dashboard/PreviewClient";
import { EntitlementBanner } from "@/components/dashboard/EntitlementBanner";

export const dynamic = "force-dynamic";

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }): Promise<Metadata> {
  const { id } = await params;
  await loadWorkspace(id);
  return { title: "Preview Website" };
}

export default async function PreviewPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const workspace = await loadWorkspace(id);
  if (!workspace) notFound();

  const nativeSite = await getDefaultOpenPageSite(workspace.business.id);
  const hasNativeDraft = Boolean(nativeSite?.draftJson || nativeSite?.publishedJson);
  const hasAnyDraft = hasNativeDraft || Boolean(workspace.experience);

  const draftVersion = hasNativeDraft ? (nativeSite?.draftVersion ?? 0) : (workspace.experience?.draftVersion ?? 0);
  const publishedVersion = hasNativeDraft ? (nativeSite?.publishedVersion ?? 0) : (workspace.experience?.publishedVersion ?? 0);
  const isLive =
    (nativeSite?.status === "PUBLISHED" && Boolean(nativeSite.publishedJson)) ||
    (!nativeSite && workspace.business.isPublished && publishedVersion > 0);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Link href={`/dashboard/businesses/${id}/studio`} className="jata-btn jata-btn-ghost !px-2 !py-1 text-xs">
          <ArrowLeft size={13} /> Back to Website Studio Editor
        </Link>
        {isLive ? (
          <Link
            href={`/b/${workspace.business.slug}`}
            target="_blank"
            rel="noopener noreferrer"
            className="jata-btn jata-btn-secondary !px-2.5 !py-1 text-xs"
          >
            <ExternalLink size={13} /> View Live Website
          </Link>
        ) : null}
      </div>

      <header className="space-y-2">
        <p className="jata-kicker">Website studio</p>
        <h1 className="text-xl font-bold">Preview Website</h1>
        <p className="text-sm text-zinc-600">
          Private draft preview across mobile, tablet, and desktop widths. Customers never see draft changes until you publish.
        </p>
      </header>

      <StudioTabs businessId={id} capabilities={workspace.profile.capabilities} />
      <EntitlementBanner businessId={id} entitlement={workspace.entitlement} isPublished={workspace.business.isPublished} />

      {!hasAnyDraft ? (
        <section className="jata-card space-y-3">
          <h2 className="text-base font-semibold">No saved website draft yet</h2>
          <p className="text-sm text-zinc-600">
            Describe your ideal website or add your first block in Website Studio. As soon as your draft saves, you can inspect it privately here across mobile, tablet, and desktop views.
          </p>
          <Link href={`/dashboard/businesses/${id}/studio`} className="jata-btn jata-btn-primary text-xs">
            <Wand2 size={14} /> Create / Edit Website
          </Link>
        </section>
      ) : (
        <PreviewClient
          businessId={id}
          websiteId={nativeSite?.websiteId}
          slug={workspace.business.slug}
          draftVersion={draftVersion}
          publishedVersion={publishedVersion}
        />
      )}
    </div>
  );
}

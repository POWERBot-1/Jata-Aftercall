import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { loadWorkspace } from "@/lib/experience/workspace";
import { getDefaultOpenPageSite } from "@/lib/openpage/public-site";
import { StudioTabs } from "@/components/dashboard/StudioTabs";
import { PreviewClient } from "@/components/dashboard/PreviewClient";
import { EntitlementBanner } from "@/components/dashboard/EntitlementBanner";

export const dynamic = "force-dynamic";

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }): Promise<Metadata> {
  const { id } = await params;
  await loadWorkspace(id);
  return { title: "Preview" };
}

export default async function PreviewPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const workspace = await loadWorkspace(id);
  if (!workspace) notFound();

  const nativeSite = await getDefaultOpenPageSite(workspace.business.id);
  const hasNativeDraft = Boolean(nativeSite?.draftJson || nativeSite?.publishedJson);
  if (!workspace.experience && !hasNativeDraft) {
    redirect(`/dashboard/businesses/${id}/studio`);
  }

  const draftVersion = hasNativeDraft ? (nativeSite?.draftVersion ?? 0) : (workspace.experience?.draftVersion ?? 0);
  const publishedVersion = hasNativeDraft ? (nativeSite?.publishedVersion ?? 0) : (workspace.experience?.publishedVersion ?? 0);

  return (
    <div className="space-y-6">
      <header className="space-y-2">
        <p className="jata-kicker">Website studio</p>
        <h1 className="text-xl font-bold">Preview</h1>
        <p className="text-sm text-zinc-600">Mobile first — most of your customers will meet you on a phone.</p>
      </header>
      <StudioTabs businessId={id} capabilities={workspace.profile.capabilities} />
      <EntitlementBanner businessId={id} entitlement={workspace.entitlement} isPublished={workspace.business.isPublished} />
      <PreviewClient
        businessId={id}
        slug={workspace.business.slug}
        draftVersion={draftVersion}
        publishedVersion={publishedVersion}
      />
    </div>
  );
}

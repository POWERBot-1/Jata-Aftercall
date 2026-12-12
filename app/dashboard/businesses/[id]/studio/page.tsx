import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft, ExternalLink, Eye, Globe } from "lucide-react";
import { loadWorkspace } from "@/lib/experience/workspace";
import { ensureDefaultStudioWebsite } from "@/lib/experience/ensure-default-website";
import { resolveLegacySiteAsOpenPageConfig } from "@/lib/openpage/migrate-legacy";
import { getDefaultOpenPageSite } from "@/lib/openpage/public-site";
import { StudioTabs } from "@/components/dashboard/StudioTabs";
import { EntitlementBanner } from "@/components/dashboard/EntitlementBanner";
import { OpenPageEditor } from "@/components/studio/openpage/OpenPageEditor";
import { usesServiceEnquiries } from "@/lib/experience/enquiries";

export const dynamic = "force-dynamic";

type Props = {
  params: Promise<{ id: string }>;
  searchParams?: Promise<{ prompt?: string }>;
};

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { id } = await params;
  await loadWorkspace(id);
  return { title: "Website Studio" };
}

/**
 * The exclusive Website Studio editor surface.
 * Authenticated, authorized business owners and editors can create, generate, edit,
 * and privately preview their website draft BEFORE paying. Public live publication
 * remains strictly payment-gated behind Website Studio entitlement.
 *
 * Strictly read-only with respect to legacy document migration: never performs silent
 * document migrations during SSR page loads.
 */
export default async function WebsiteStudioPage({ params, searchParams }: Props) {
  const { id } = await params;
  const query = searchParams ? await searchParams : undefined;
  const initialPrompt = typeof query?.prompt === "string" ? query.prompt.trim().slice(0, 1200) : undefined;

  const workspace = await loadWorkspace(id);
  if (!workspace) notFound();

  const studioWebsite = await ensureDefaultStudioWebsite(workspace.business.id, workspace.session);
  if (!studioWebsite) notFound();

  const nativeSite = await getDefaultOpenPageSite(workspace.business.id);
  const legacyLive =
    !nativeSite?.publishedJson
      ? await resolveLegacySiteAsOpenPageConfig(workspace.business.id, {
          allowDraft: false,
          preferDraft: false,
        }).catch(() => null)
      : null;
  const isLive =
    (nativeSite?.status === "PUBLISHED" && Boolean(nativeSite.publishedJson)) ||
    Boolean(legacyLive) ||
    (!nativeSite && workspace.business.isPublished);
  const upgradeUrl = `/dashboard/subscription?businessId=${encodeURIComponent(workspace.business.id)}`;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <Link href="/dashboard/studio" className="jata-btn jata-btn-ghost !px-2 !py-1 text-xs">
            <ArrowLeft size={13} /> All Website Studio sites
          </Link>
          <span className="text-xs font-semibold text-[color:var(--ws-text)]">
            {workspace.business.name}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Link
            href={`/dashboard/businesses/${workspace.business.id}/preview`}
            className="jata-btn jata-btn-secondary !px-2.5 !py-1 text-xs"
          >
            <Eye size={13} /> Preview Website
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
          ) : (
            <span
              className="inline-flex items-center gap-1 rounded-lg border border-[color:var(--ws-line)] px-2.5 py-1 text-xs text-[color:var(--ws-muted)]"
              title="Publish your draft in Website Studio to make /b/ live for customers."
            >
              <Globe size={12} /> Private draft
            </span>
          )}
        </div>
      </div>

      <StudioTabs
        businessId={workspace.business.id}
        capabilities={workspace.profile.capabilities}
        showEnquiries={usesServiceEnquiries(workspace.profile.key)}
      />

      {workspace.entitlement.status !== "NONE" ? (
        <EntitlementBanner
          businessId={workspace.business.id}
          entitlement={workspace.entitlement}
          isPublished={workspace.business.isPublished}
        />
      ) : null}

      <OpenPageEditor
        key={studioWebsite.websiteId}
        websiteId={studioWebsite.websiteId}
        businessId={workspace.business.id}
        websiteName={`${workspace.business.name} Website`}
        publicUrl={`/b/${workspace.business.slug}`}
        entitled={workspace.entitlement.entitled}
        upgradeUrl={upgradeUrl}
        initialPrompt={initialPrompt}
      />

      {!workspace.entitlement.entitled ? (
        <section className="rounded-2xl border border-[color:var(--ws-line)] bg-[color:var(--ws-paper)] p-4 space-y-3">
          <p className="text-xs font-semibold text-[color:var(--ws-text)]">
            Plans &amp; publishing — build and preview privately before activating
          </p>
          <div className="grid gap-3 sm:grid-cols-2 text-xs">
            <div className="rounded-xl border border-[color:var(--ws-line)] p-3 space-y-1">
              <p className="font-semibold text-[color:var(--ws-text)]">Public Business Page — KES 149 / 30 days</p>
              <p className="text-[color:var(--ws-muted)]">
                Single business profile page with WhatsApp, Call, Directions, services, and offers.
              </p>
            </div>
            <div className="rounded-xl border border-emerald-500/40 bg-emerald-500/5 p-3 space-y-1">
              <p className="font-semibold text-[color:var(--ws-text)]">Website Studio — KES 999 / 30 days</p>
              <p className="text-[color:var(--ws-muted)]">
                Publish your multi-page Website Studio site live on <span className="font-mono">/b/{workspace.business.slug}</span> with SEO controls, customer M-Pesa/Paystack settings, and version rollback.
              </p>
            </div>
          </div>
        </section>
      ) : null}
    </div>
  );
}

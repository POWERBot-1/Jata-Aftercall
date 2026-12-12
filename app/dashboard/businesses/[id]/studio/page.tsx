import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft, ExternalLink, Eye, Globe, Lock } from "lucide-react";
import { loadWorkspace } from "@/lib/experience/workspace";
import { ensureDefaultStudioWebsite } from "@/lib/experience/ensure-default-website";
import { getDefaultOpenPageSite } from "@/lib/openpage/public-site";
import { planDisplayName } from "@/lib/pricing";
import { StudioTabs } from "@/components/dashboard/StudioTabs";
import { EntitlementBanner } from "@/components/dashboard/EntitlementBanner";
import { OpenPageEditor } from "@/components/studio/openpage/OpenPageEditor";
import { formatKES } from "@/lib/format";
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
 * The exclusive Website Studio editor surface (OpenPage-powered).
 * OpenPage owns native multi-page visual composition, prompt-to-site generation,
 * media placement, SEO metadata, and customer payment configuration. JATA retains
 * tenant identity, server-verified subscription entitlements, and database persistence.
 */
export default async function WebsiteStudioPage({ params, searchParams }: Props) {
  const { id } = await params;
  const query = searchParams ? await searchParams : undefined;
  const initialPrompt = typeof query?.prompt === "string" ? query.prompt.trim().slice(0, 1200) : undefined;

  const workspace = await loadWorkspace(id);
  if (!workspace) notFound();

  const [studioWebsite, nativeSite] = await Promise.all([
    ensureDefaultStudioWebsite(workspace.business.id, workspace.session),
    getDefaultOpenPageSite(workspace.business.id),
  ]);
  if (!studioWebsite) notFound();

  const isLive =
    (nativeSite?.status === "PUBLISHED" && Boolean(nativeSite.publishedJson)) ||
    (!nativeSite && workspace.business.isPublished);

  const currentPlan = workspace.subscription?.plan ?? null;
  const currentPlanSummary = currentPlan
    ? `${planDisplayName(currentPlan)} (${formatKES(Number(currentPlan.priceKES))})`
    : null;
  const isBusinessPagePlan = currentPlan?.key === "MONTHLY" || currentPlan?.key === "ANNUAL";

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
              <Globe size={12} /> Not published yet
            </span>
          )}
        </div>
      </div>

      <StudioTabs
        businessId={workspace.business.id}
        capabilities={workspace.profile.capabilities}
        showEnquiries={usesServiceEnquiries(workspace.profile.key)}
      />

      <EntitlementBanner
        businessId={workspace.business.id}
        entitlement={workspace.entitlement}
        isPublished={workspace.business.isPublished}
      />

      {workspace.entitlement.entitled ? (
        <OpenPageEditor
          key={studioWebsite.websiteId}
          websiteId={studioWebsite.websiteId}
          businessId={workspace.business.id}
          websiteName={`${workspace.business.name} Website`}
          publicUrl={`/b/${workspace.business.slug}`}
          initialPrompt={initialPrompt}
        />
      ) : (
        <section className="rounded-2xl border border-[color:var(--ws-line)] bg-[color:var(--ws-paper)] p-5 space-y-4">
          <div className="flex items-start gap-3">
            <div className="mt-0.5 rounded-xl border border-amber-500/30 bg-amber-500/10 p-2 text-amber-700">
              <Lock size={18} />
            </div>
            <div className="space-y-1.5">
              <h2 className="text-base font-semibold text-[color:var(--ws-text)]">Website Studio is locked</h2>
              <p className="text-sm text-[color:var(--ws-muted)] leading-relaxed">
                {isBusinessPagePlan && currentPlanSummary ? (
                  <>
                    <strong>{workspace.business.name}</strong> currently has the <strong>{currentPlanSummary}</strong> plan, which covers your <strong>Public Business Page</strong> (<span className="font-mono">/b/{workspace.business.slug}</span>) — not Website Studio. Activate <strong>Website Studio (KES 999 / 30 days)</strong> to unlock the full OpenPage prompt-to-website builder, visual multi-page editor, image tools, SEO controls, and live publishing. Your existing website content remains untouched.
                  </>
                ) : (
                  <>
                    Activate <strong>Website Studio (KES 999 / 30 days)</strong> to open the full OpenPage visual block editor, prompt-to-website generation, and multi-page publishing on <span className="font-mono">/b/{workspace.business.slug}</span>. Your existing website content remains untouched.
                  </>
                )}
              </p>
            </div>
          </div>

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
                Full OpenPage visual multi-page editor, natural-language website builder, image upload &amp; generation, SEO metadata, customer M-Pesa/Paystack settings, private draft preview &amp; version rollback.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Link
              href={`/dashboard/subscription?businessId=${workspace.business.id}`}
              className="jata-btn jata-btn-primary text-xs"
            >
              Activate Website Studio — KES 999 / 30 days
            </Link>
            <Link
              href="/products/website-studio/showcase"
              className="jata-btn jata-btn-ghost text-xs"
            >
              View live Website Studio showcase
            </Link>
            <Link
              href="/dashboard/studio"
              className="jata-btn jata-btn-ghost text-xs"
            >
              Back to Website Studio hub
            </Link>
          </div>
        </section>
      )}
    </div>
  );
}

/**
 * `<img>` is used deliberately where the image URL is owner-supplied (a business cover or
 * logo) or comes from a fixed local registry with explicit width/height. next/image would
 * require the optimizer to fetch arbitrary remote URLs and would not respect the aspect-ratio
 * container these images fill, so the raw element with `loading="lazy"` is the safer choice.
 */
/* eslint-disable @next/next/no-img-element */
import type { Metadata } from "next";
import Link from "next/link";
import prisma from "@/lib/db";
import { getSession } from "@/lib/auth";
import { getBusinessUrl } from "@/lib/url";
import { getInteractiveEntitlement, type EntitlementState } from "@/lib/experience/entitlement";
import { formatKES } from "@/lib/format";
import { planDisplayName } from "@/lib/pricing";
import { experienceStatusLabel } from "@/lib/statusLabels";
import { StatusPill } from "@/components/ui/StatusPill";
import { WorkspaceEmpty, WorkspaceHero, WorkspacePanel } from "@/components/workspace/WorkspaceUI";
import { WorkspaceDoor } from "@/components/workspace/WorkspaceDoor";
import { OpenPagePromptHero, WEBSITE_STUDIO_HERO_HEADLINE } from "@/components/studio/openpage/OpenPagePromptHero";
import { WORKSPACE_HERO_PHOTO, WORKSPACE_PHOTOS, categoryLabel, photoForCategory } from "@/lib/workspaceImagery";
import { ArrowRight, ExternalLink, Eye, Globe, Image as ImageIcon, Lock, ShoppingBag, Wand2 } from "lucide-react";

export const metadata: Metadata = { title: "Website Studio" };
export const dynamic = "force-dynamic";

/**
 * Website Studio Hub (OpenPage-powered).
 *
 * Leads directly with the prompt-first OpenPage creation experience and separates
 * Create / Edit Website, Preview Website (private draft), and View Live Website (published only).
 */
export default async function StudioIndexPage() {
  const session = await getSession();
  if (!session) return null;

  const businesses = await prisma.business.findMany({
    where: session.role === "ADMIN" ? {} : { ownerId: session.userId },
    select: {
      id: true,
      name: true,
      slug: true,
      category: true,
      location: true,
      coverUrl: true,
      isPublished: true,
      subscription: {
        select: {
          status: true,
          expiresAt: true,
          plan: { select: { key: true, name: true, priceKES: true, durationDays: true } },
        },
      },
    },
    orderBy: { createdAt: "desc" },
  });

  type ExperienceRow = {
    businessId: string;
    status: string;
    draftVersion: number;
    publishedVersion: number;
    draftJson: string | null;
    publishedJson: string | null;
  };
  type NativeWebsiteRow = {
    businessId: string;
    status: string;
    openPageDocument: {
      draftJson: string | null;
      publishedJson: string | null;
      draftVersion: number;
      publishedVersion: number;
    } | null;
  };

  const resolvedEntitlements: Array<readonly [string, EntitlementState]> = await Promise.all(
    businesses.map(async (business) => [business.id, await getInteractiveEntitlement(business.id)] as const),
  );
  const [experiences, nativeWebsites] = await Promise.all([
    prisma.businessExperience
      .findMany({
        where: { businessId: { in: businesses.map((business) => business.id) } },
        select: { businessId: true, status: true, draftVersion: true, publishedVersion: true, draftJson: true, publishedJson: true },
      })
      .catch(() => [] as ExperienceRow[]) as Promise<ExperienceRow[]>,
    prisma.studioWebsite
      .findMany({
        where: { businessId: { in: businesses.map((business) => business.id) }, isDefault: true },
        select: {
          businessId: true,
          status: true,
          openPageDocument: { select: { draftJson: true, publishedJson: true, draftVersion: true, publishedVersion: true } },
        },
      })
      .catch(() => [] as NativeWebsiteRow[]) as Promise<NativeWebsiteRow[]>,
  ]);

  const experienceByBusiness = new Map(experiences.map((row) => [row.businessId, row]));
  const nativeByBusiness = new Map(nativeWebsites.map((row) => [row.businessId, row]));
  const entitlementByBusiness = new Map(resolvedEntitlements);

  const liveCount = businesses.filter((business) => {
    const native = nativeByBusiness.get(business.id);
    if (native?.status === "PUBLISHED") return Boolean(native.openPageDocument?.publishedJson);
    if (native && native.status !== "DRAFT") return false;
    return business.isPublished;
  }).length;

  const promptBusinesses = businesses.map((business) => ({
    id: business.id,
    name: business.name,
    slug: business.slug,
    entitled: Boolean(entitlementByBusiness.get(business.id)?.entitled),
  }));

  return (
    <div className="ws-stack">
      <WorkspaceHero
        compact
        kicker="Website studio"
        title={
          <>
            {WEBSITE_STUDIO_HERO_HEADLINE}
          </>
        }
        subtitle="Describe your business in plain language or compose visually with OpenPage blocks, multi-page layouts, your own photos, and customer M-Pesa & card payment options. Drafts stay private until you publish."
        photo={WORKSPACE_HERO_PHOTO}
        actions={
          <>
            {businesses[0] ? (
              <Link href={`/dashboard/businesses/${businesses[0].id}/studio`} className="ws-btn-amber">
                <Wand2 size={16} aria-hidden="true" /> Create / Edit Website
              </Link>
            ) : (
              <Link href="/onboarding" className="ws-btn-amber">
                <Wand2 size={16} aria-hidden="true" /> Create your business
              </Link>
            )}
            <Link href="/dashboard/subscription" className="ws-btn-outline">
              Manage plan
            </Link>
            <Link href="/products/website-studio/showcase" className="ws-btn-outline">
              Explore Showcase
            </Link>
          </>
        }
        meta={`${businesses.length} ${businesses.length === 1 ? "business" : "businesses"} · ${liveCount} live ${
          businesses.length === 1 ? "site" : "sites"
        } · drafts stay private until published`}
      />

      {businesses.length > 0 ? (
        <OpenPagePromptHero
          mode="hub"
          businesses={promptBusinesses}
          defaultBusinessId={businesses[0]?.id}
        />
      ) : null}

      {businesses.length === 0 ? (
        <WorkspaceEmpty
          title="No business yet"
          text="Create your business first, then describe your ideal website in Website Studio."
          photo={WORKSPACE_PHOTOS.professional}
          actions={
            <Link href="/onboarding" className="jata-btn jata-btn-primary">
              Create business
            </Link>
          }
        />
      ) : (
        <>
          <ul className="ws-stack">
            {businesses.map((business) => {
              const experience = experienceByBusiness.get(business.id) || null;
              const native = nativeByBusiness.get(business.id) || null;
              const entitlement = entitlementByBusiness.get(business.id);
              const isEntitled = Boolean(entitlement?.entitled);
              const currentPlan = business.subscription?.plan ?? null;
              const currentPlanLabel = currentPlan
                ? `${planDisplayName(currentPlan)} (${formatKES(Number(currentPlan.priceKES))} / ${currentPlan.durationDays} days)`
                : null;
              const state = experienceStatusLabel(native?.status || experience?.status || "DRAFT");
              const nativePublished = native?.status === "PUBLISHED" && Boolean(native.openPageDocument?.publishedJson);
              const legacyFallbackLive = (!native || native.status === "DRAFT") && business.isPublished;
              const siteIsLive = nativePublished || legacyFallbackLive;
              const hasDraft = Boolean(native?.openPageDocument?.draftJson || experience?.draftJson);
              const hasUnpublishedChanges = native
                ? Boolean(native.openPageDocument?.draftJson) && native.openPageDocument?.draftJson !== native.openPageDocument?.publishedJson
                : Boolean(experience?.draftJson) && experience?.draftJson !== experience?.publishedJson;
              const publishedVersion = native?.openPageDocument?.publishedVersion ?? experience?.publishedVersion ?? 0;

              return (
                <WorkspaceDoor
                  key={business.id}
                  coverUrl={business.coverUrl}
                  photo={photoForCategory(business.category)}
                  title={business.name}
                  meta={`${categoryLabel(business.category)}${business.location ? ` · ${business.location}` : ""} · ${getBusinessUrl(business.slug)}`}
                  pills={
                    <>
                      <StatusPill tone={siteIsLive ? "success" : "neutral"} icon={<Globe size={11} />}>
                        {siteIsLive ? "Live" : "Draft"}
                      </StatusPill>
                      {state.label !== (siteIsLive ? "Live" : "Draft") ? (
                        <StatusPill tone={state.tone}>{state.label}</StatusPill>
                      ) : null}
                      <StatusPill tone={isEntitled ? "success" : "warning"}>
                        {isEntitled ? "Website Studio: Active" : "Website Studio: Upgrade required"}
                      </StatusPill>
                      {hasUnpublishedChanges ? <StatusPill tone="warning">Unpublished changes</StatusPill> : null}
                      {publishedVersion > 0 ? <StatusPill tone="neutral">Version {publishedVersion}</StatusPill> : null}
                    </>
                  }
                  note={
                    <div className="space-y-1">
                      <p className="ws-muted ws-tiny">
                        {!isEntitled
                          ? currentPlan?.key === "MONTHLY" || currentPlan?.key === "ANNUAL"
                            ? `Current plan: ${currentPlanLabel} (Public Business Page only). Website Studio is a separate plan (KES 999 / 30 days) that unlocks the OpenPage visual builder and multi-page publishing.`
                            : entitlement?.reason || "Activate Website Studio (KES 999 / 30 days) to edit and publish multi-page websites."
                          : hasUnpublishedChanges
                            ? "You have saved draft changes customers cannot see yet. Use Preview Website to check them before publishing."
                            : siteIsLive
                              ? "Your website is live. Edits in Website Studio stay private in your draft until you publish."
                              : "This website is currently a private draft. Create or edit in Website Studio, preview it privately, then publish when ready."}
                      </p>
                    </div>
                  }
                  actions={
                    <>
                      <Link className="jata-btn jata-btn-primary" href={`/dashboard/businesses/${business.id}/studio`}>
                        {isEntitled ? <Wand2 size={15} aria-hidden="true" /> : <Lock size={15} aria-hidden="true" />}
                        {isEntitled ? "Create / Edit Website" : "Open Website Studio"}
                        <ArrowRight size={15} aria-hidden="true" />
                      </Link>
                      <Link className="jata-btn jata-btn-secondary" href={`/dashboard/businesses/${business.id}/preview`}>
                        <Eye size={15} aria-hidden="true" /> Preview Website
                      </Link>
                      {siteIsLive ? (
                        <Link
                          className="jata-btn jata-btn-secondary"
                          href={getBusinessUrl(business.slug)}
                          target="_blank"
                          rel="noopener noreferrer"
                        >
                          <ExternalLink size={15} aria-hidden="true" /> View Live Website
                        </Link>
                      ) : (
                        <span
                          className="jata-btn jata-btn-ghost opacity-60 cursor-not-allowed"
                          aria-disabled="true"
                          title={hasDraft ? "Publish your draft inside Website Studio before viewing the live URL." : "Create and publish your website first."}
                        >
                          <Globe size={15} aria-hidden="true" /> Not live yet
                        </span>
                      )}
                      {!isEntitled ? (
                        <Link className="jata-btn jata-btn-ghost" href={`/dashboard/subscription?businessId=${business.id}`}>
                          Activate Website Studio
                        </Link>
                      ) : null}
                      <Link className="jata-btn jata-btn-ghost" href={`/dashboard/businesses/${business.id}/photos`}>
                        <ImageIcon size={15} aria-hidden="true" /> Photos
                      </Link>
                      <Link className="jata-btn jata-btn-ghost" href={`/dashboard/businesses/${business.id}/items`}>
                        <ShoppingBag size={15} aria-hidden="true" /> Products &amp; Services
                      </Link>
                    </>
                  }
                />
              );
            })}
          </ul>

          <WorkspacePanel title="Plans & publishing clarity" meta="Public Business Page vs Website Studio">
            <div className="grid gap-3 sm:grid-cols-2 mb-3">
              <div className="rounded-xl border border-[color:var(--ws-line)] bg-[color:var(--ws-paper)] p-3 text-xs space-y-1">
                <p className="font-bold text-[color:var(--ws-text)]">Public Business Page — KES 149 / 30 days (Monthly)</p>
                <p className="ws-muted">
                  One mobile-first business profile page at <span className="font-mono">/b/&lt;slug&gt;</span> with WhatsApp, Call, Directions, Share, services, and offers. Does not include the OpenPage multi-page editor.
                </p>
              </div>
              <div className="rounded-xl border border-emerald-500/40 bg-[color:var(--ws-paper)] p-3 text-xs space-y-1">
                <p className="font-bold text-[color:var(--ws-text)]">Website Studio — KES 999 / 30 days</p>
                <p className="ws-muted">
                  Full OpenPage visual multi-page website builder, prompt-to-website generation, image upload &amp; generation workflow, SEO controls, customer payment configuration, private draft preview, and one-click publishing with rollback.
                </p>
              </div>
            </div>
            <ol className="grid gap-2 sm:grid-cols-3">
              <Step n={1} title="Create / Edit Website" text="Describe your ideal website or build visually with OpenPage blocks, pages, media, SEO, and customer payments." />
              <Step n={2} title="Preview Website" text="Inspect your private draft across mobile, tablet, and desktop widths before customers ever see it." />
              <Step n={3} title="View Live Website" text="Publish when ready. Only published versions appear at /b/<slug>, with immutable version rollback." />
            </ol>
          </WorkspacePanel>
        </>
      )}
    </div>
  );
}

function Step({ n, title, text }: { n: number; title: string; text: string }) {
  return (
    <li className="rounded-xl border border-[color:var(--ws-line)] bg-[color:var(--ws-paper)] px-3 py-2.5">
      <p className="flex items-center gap-2 text-[0.82rem] font-bold">
        <span className="grid h-6 w-6 place-items-center rounded-full bg-[color:var(--ws-ink)] text-[0.7rem] text-[color:var(--ws-on-ink)]">{n}</span>
        {title}
      </p>
      <p className="ws-muted ws-tiny mt-1">{text}</p>
    </li>
  );
}

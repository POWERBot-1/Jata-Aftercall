import Link from "next/link";
import { UsersRound } from "lucide-react";
import { Navbar } from "@/components/Navbar";
import { Hero } from "@/components/landing/Hero";
import { BenefitsSection, StorySection } from "@/components/landing/Sections";
import { DemoShowcase } from "@/components/landing/DemoShowcase";
import { FaqSection, LandingFooter } from "@/components/landing/FaqAndFooter";
import { getSession } from "@/lib/auth";
import prisma from "@/lib/db";
import { formatNumber } from "@/lib/format";
import { FALLBACK_PLANS, HOMEPAGE_AUTOPILOT_PLAN_KEY, HOMEPAGE_ERP_PRO_PLAN_KEY, homepagePlanCards, planDisplayName, type HomepagePlanCard } from "@/lib/pricing";
import { AI_FRONT_DESK_VOICE_KEY, FRONT_DESK_TIER_KEYS } from "@/lib/frontDeskTiers";
import { getVoiceReadiness } from "@/lib/telnyx/voice-readiness";
import { displayTierPricing, frontDeskFamilyCard } from "@/lib/productCatalogue";
import { POS_PLAN_KEY } from "@/lib/pos/entitlement";
import { MJENGO_PLAN_PRICE_KES, MJENGO_PLAN_DURATION_DAYS } from "@/lib/mjengo/entitlement";
import { LandingIcon } from "@/components/landing/Icons";
import { LANDING_STEPS, LANDING_DEMO_SLUGS, PLAN_BADGES, PLAN_ICONS, PLAN_INCLUDES, AUTOPILOT_PLAN_CARD, ERP_PRO_PLAN_CARD, POS_PLAN_CARD, buildLandingDemoCards, type LandingDemoRow } from "@/lib/landing";
import { isVerifiedDemoRecord } from "@/lib/demoContent";
import { isPublicDemoRow } from "@/lib/demoContact";
import { DEMO_PAYMENT_PREFIX } from "@/lib/demoData";

export const dynamic = "force-dynamic";

/**
 * Public sales landing page.
 *
 * Layout is a stack of full-bleed sections (hero → story → benefits → demo showcase → pricing →
 * how it works → FAQ → footer), each server-rendered. The only client component on the page is the
 * demo tab switcher; everything else — including the phone, marquee and reveal motion — is CSS.
 *
 * Data rules that predate this redesign and still hold:
 *   • Plans are read from the database; the private Business POS, JATA BOS PRO (ERP_PRO) and
 *     JATA Autopilot plans never become payable choices. Marketing order comes from
 *     `homepagePlanCards()`.
 *   • A database failure falls back to every advertised plan, not just the original two.
 *   • The homepage product grid preserves the seven established cards in their existing order,
 *     followed by MJENGO OS as card eight. The grid is a single column on phones. The three owner-only products
 *     keep their own CTAs: Business POS links to the authenticated `/dashboard/pos` flow, JATA
 *     BOS PRO to its public detail page `/products/erp-pro`, and the standard JATA Autopilot
 *     package to `/dashboard/autopilot` — never to `/register` or the business-page checkout —
 *     and their prices are the stored plan prices, so showing the cards grants nothing.
 *   • The four fictional demo cards show active services only; fallback content is labelled
 *     synthetic. Links require the dedicated demo owner, no non-demo payment rows, and a published
 *     ACTIVE business with active services — not a matching slug alone.
 */
export default async function HomePage() {
  const session = await getSession();
  let storedPlans: HomepagePlanCard[] = [];
  try {
    storedPlans = await prisma.planConfig.findMany({ where: { isActive: true }, orderBy: { priceKES: "asc" } });
  } catch {
    storedPlans = [];
  }
  // An unreadable or empty plan table falls back to every advertised plan, POS included.
  // Voice reception is still pending implementation and owner readiness approval; it never
  // becomes a payable card in this grid — but the informational family block below always
  // shows the tier, gated, so the complete approved package family is discoverable here
  // without visiting /products first (customer-interface completion directive).
  const plans = homepagePlanCards(storedPlans.length > 0 ? storedPlans : FALLBACK_PLANS)
    .filter((plan) => plan.key !== "AI_FRONT_DESK_VOICE");
  const mjengoPlan = storedPlans.find((plan) => plan.key === "MJENGO_OS") ?? null;
  const mjengoPlanValid = Boolean(mjengoPlan && mjengoPlan.priceKES === MJENGO_PLAN_PRICE_KES && mjengoPlan.durationDays === MJENGO_PLAN_DURATION_DAYS);

  // The four AI Front Desk 2.0 tiers, at the approved tier prices, with availability from
  // the same price-matched catalogue row and Voice provider gate /products uses. The grid
  // above keeps the owner-mandated seven cards; this family block is presentation only —
  // it never starts checkout and never grants an entitlement.
  const voiceReadiness = getVoiceReadiness();
  const frontDeskFamily = FRONT_DESK_TIER_KEYS.map((key) =>
    frontDeskFamilyCard(key, storedPlans, voiceReadiness.canSell),
  );

  let demoRows: LandingDemoRow[] = [];
  try {
    const rows = await prisma.business.findMany({
      where: { slug: { in: [...LANDING_DEMO_SLUGS] }, isPublished: true, status: "ACTIVE" },
      select: {
        slug: true,
        name: true,
        category: true,
        location: true,
        isPublished: true,
        status: true,
        owner: { select: { email: true } },
        payments: {
          where: { NOT: { reference: { startsWith: DEMO_PAYMENT_PREFIX } } },
          select: { reference: true },
          take: 1,
        },
        services: { where: { isActive: true }, orderBy: { sortOrder: "asc" }, select: { title: true, priceLabel: true, priceFrom: true, isActive: true } },
        offer: { select: { title: true, subtitle: true, isActive: true, validUntil: true } },
      },
    });
    demoRows = rows.map(({ owner, payments, ...row }) => {
      const identity = {
        slug: row.slug,
        name: row.name,
        ownerEmail: owner.email,
        paymentReferences: payments.map((payment) => payment.reference),
      };
      return {
        ...row,
        // Owner-identity bound OR the narrow public-presentation identity: fixed slug + exact
        // fictional name + no real payments. Either one makes the existing demo link visible.
        isVerifiedDemo: isVerifiedDemoRecord(identity) || isPublicDemoRow(identity),
      };
    });
  } catch {
    demoRows = [];
  }
  const demoCards = buildLandingDemoCards(demoRows);
  const availableDemoSlugs = demoCards.filter((card) => card.routeAvailable).map((card) => card.slug);

  return (
    <div className="jata-landing lp-page">
      <a href="#main" className="jata-skip-link">Skip to content</a>
      <Navbar session={session} />

      <main id="main">
        <Hero />
        <StorySection />
        <BenefitsSection />
        <DemoShowcase cards={demoCards} />

        {/* Pricing */}
        <section className="lp-section lp-section--ink lp-pricing" id="pricing" aria-labelledby="pricing-title">
          <div className="lp-wrap">
            <div className="lp-section__head">
              <div>
                <p className="lp-kicker lp-kicker--light">Pricing</p>
                <h2 id="pricing-title" className="lp-h2 lp-h2--light">Simple pricing</h2>
                <p className="lp-lede lp-lede--light">
                  Pay securely with Paystack (M-Pesa or card). We never store your card details. Every plan starts on
                  the same page — you choose how much of the product you need.
                </p>
              </div>
            </div>

            <div className="lp-plans" data-plan-count={plans.length + 1}>
              {/* Tier cards display the approved tier price (displayTierPricing) so this grid
                  and the family block below can never disagree; all other cards keep the
                  stored-price-wins rule. */}
              {plans.map((raw) => {
                const p = displayTierPricing(raw);
                // The POS, JATA BOS PRO and JATA Autopilot are cards in this grid but never
                // page-plan purchases: each keeps its own copy and CTA, and the four page-plan
                // maps in lib/landing.ts never mention them.
                const isPos = p.key === POS_PLAN_KEY;
                const isErpPro = p.key === HOMEPAGE_ERP_PRO_PLAN_KEY;
                const isAutopilot = p.key === HOMEPAGE_AUTOPILOT_PLAN_KEY;
                const ownerCard = isPos ? POS_PLAN_CARD : isErpPro ? ERP_PRO_PLAN_CARD : isAutopilot ? AUTOPILOT_PLAN_CARD : null;
                const includes = ownerCard ? ownerCard.includes : PLAN_INCLUDES[p.key] ?? [];
                const badge = ownerCard ? ownerCard.badge : PLAN_BADGES[p.key];
                const blurb = ownerCard
                  ? ownerCard.blurb
                  : p.key === "INTERACTIVE_BUSINESS"
                    ? "Build, edit and preview your full business website."
                    : null;
                // Every card renders its product icon (decorative; the plan name is the label),
                // so the shared card rows stay aligned and each product is recognisable at a glance.
                const icon = ownerCard ? ownerCard.icon : PLAN_ICONS[p.key] ?? "tag";
                const featured = p.key === "ANNUAL";
                return (
                  <article
                    key={p.key}
                    className="lp-plan"
                    data-featured={featured}
                    data-plan={p.key}
                    aria-label={isErpPro ? `${ERP_PRO_PLAN_CARD.name} — ${ERP_PRO_PLAN_CARD.subtitle}` : planDisplayName(p)}
                  >
                    {/* One direct child per card row, so the cards can share those rows (see `.lp-plan` in globals.css). */}
                    <span className="lp-plan__icon" aria-hidden="true">
                      <LandingIcon name={icon} />
                    </span>
                    <p className="lp-plan__name">
                      {isErpPro ? (
                        <>
                          {planDisplayName(p)}
                          <span className="lp-plan__subtitle">{ERP_PRO_PLAN_CARD.subtitle}</span>
                        </>
                      ) : (
                        planDisplayName(p)
                      )}
                    </p>
                    {badge ? <span className="lp-plan__badge">{badge}</span> : null}
                    <p className="lp-plan__price">KES {formatNumber(p.priceKES)}</p>
                    <p className="lp-plan__period">{p.durationDays === 365 ? "per year" : `per ${p.durationDays} days`} • {p.durationDays} days access</p>
                    {blurb ? <p className="lp-plan__blurb">{blurb}</p> : null}
                    {includes.length > 0 ? (
                      <ul className="lp-plan__includes">
                        {includes.map((item) => (
                          <li key={item}>
                            <span className="lp-plan__tick" aria-hidden="true">✓</span>
                            {item}
                          </li>
                        ))}
                      </ul>
                    ) : null}
                    {/* Separate products open their own verified routes; nothing here sells or activates them. */}
                    <Link
                      href={isPos ? "/dashboard/pos" : isErpPro ? "/products/erp-pro" : isAutopilot ? "/dashboard/autopilot" : "/register"}
                      className="lp-plan__cta"
                    >
                      {ownerCard ? ownerCard.cta : "Get my business page"}
                    </Link>
                    <p className="lp-plan__fine">
                      {ownerCard ? ownerCard.fine : "Secure Paystack checkout. Your plan starts once payment is confirmed."}
                    </p>
                  </article>
                );
              })}
              <article id="mjengo-os" className="lp-plan" data-product="MJENGO_OS" aria-label="MJENGO OS">
                <span className="lp-plan__icon" aria-hidden="true">
                  <LandingIcon name="construction" />
                </span>
                <p className="lp-plan__name">MJENGO OS</p>
                <span className="lp-plan__badge">Construction &amp; operations</span>
                <p className="lp-plan__price">
                  {mjengoPlanValid && mjengoPlan
                    ? `KES ${formatNumber(mjengoPlan.priceKES)}`
                    : "Pricing currently unavailable"}
                </p>
                <p className="lp-plan__period">
                  {mjengoPlanValid && mjengoPlan ? `per ${mjengoPlan.durationDays} days` : "Plan availability"}
                </p>
                <p className="lp-plan__blurb">
                  Projects and jobs, materials, procurement, sales, customers, workforce, accounting and reports.
                </p>
                <Link href="/products/mjengo-os" className="lp-plan__cta">View MJENGO OS</Link>
                <p className="lp-plan__fine"><Link href="/pricing#mjengo-plan">View plans</Link></p>
              </article>
            </div>

            {/* Dedicated Website Studio product card: exposes both the authenticated workspace
                entry (/dashboard/studio) and the public live showcase (/products/website-studio/showcase)
                directly in the homepage catalogue without changing the eight-card pricing grid or
                weakening session/entitlement boundaries. */}
            <div className="lp-front-desk lp-website-studio" id="website-studio">
              <p className="lp-kicker lp-kicker--light">Website Studio</p>
              <article className="lp-studio-card" data-product="WEBSITE_STUDIO" aria-labelledby="website-studio-title">
                <div className="lp-studio-card__body">
                  <div className="lp-studio-card__head">
                    <span className="lp-studio-card__icon" aria-hidden="true">
                      <LandingIcon name="wand" />
                    </span>
                    <div>
                      <p className="lp-studio-card__eyebrow">Multi-page visual website builder</p>
                      <h3 id="website-studio-title">Website Studio</h3>
                    </div>
                  </div>
                  <p className="lp-studio-card__desc">
                    Design and publish a multi-page business website with responsive visual blocks, curated themes,
                    private draft previews, and versioned publishing to <code className="lp-code">/b/your-business</code>.
                  </p>
                </div>
                <div className="lp-studio-card__actions">
                  <Link href="/dashboard/studio" className="lp-studio-card__cta lp-studio-card__cta--primary">
                    Open Website Studio
                  </Link>
                  <Link href="/products/website-studio/showcase" className="lp-studio-card__cta lp-studio-card__cta--secondary">
                    Explore Showcase
                  </Link>
                </div>
              </article>
            </div>

            {/* The complete AI Front Desk 2.0 family lives inside the pricing experience so
                the four approved tiers are discoverable on the homepage itself. Light cards
                on the ink section; availability and prices come from the shared helper. */}
            <div className="lp-front-desk" id="ai-front-desk-tiers">
              <p className="lp-kicker lp-kicker--light">AI Front Desk 2.0</p>
              <h3 className="lp-h2 lp-h2--light">All four front desk packages</h3>
              <p className="lp-lede lp-lede--light">
                One AI front desk, four package levels, at the approved package prices. Each card
                states plainly whether its catalogue and provider gates are satisfied — a card here
                never starts checkout, and Voice stays pending until provider verification is
                complete.
              </p>
              <div className="mk-grid">
                {frontDeskFamily.map((tier) => (
                  <article key={tier.key} className="mk-card" data-tier={tier.key}>
                    <h3>{tier.name}</h3>
                    <p className="mk-card__price">KES {formatNumber(tier.priceKES)} / 30 days</p>
                    <p><strong>{tier.status}</strong></p>
                    <p>
                      {tier.available
                        ? "Catalogue and required readiness checks are satisfied. Access still requires a verified business entitlement."
                        : "Listed at the approved price for transparency — activation is fail-closed until its catalogue record and readiness gates are satisfied, so checkout refuses this tier until then."}
                    </p>
                    <Link
                      href={tier.key === AI_FRONT_DESK_VOICE_KEY ? "/products/ai-front-desk#voice" : "/products/ai-front-desk"}
                    >
                      {tier.key === AI_FRONT_DESK_VOICE_KEY ? "View Voice readiness →" : "View AI Front Desk details →"}
                    </Link>
                  </article>
                ))}
              </div>
              <p className="lp-front-desk__all">
                <Link href="/products" className="lp-btn lp-btn--outline">
                  See the complete product catalogue <span aria-hidden="true">→</span>
                </Link>
              </p>
            </div>

            <p className="lp-pricing__note">
              Prices are shown in Kenyan shillings. Plans renew for the period you choose and can be changed from your
              dashboard. The separate owner products — Business POS, JATA BOS PRO and JATA Autopilot — are sold per
              business: they are not part of your page plan, each is paid for in its own workspace, and each switches on
              only once the payment is confirmed.
            </p>
          </div>
        </section>

        {/* How it works */}
        <section className="lp-section lp-section--cream" id="how" aria-labelledby="how-title">
          <div className="lp-wrap">
            <p className="lp-kicker">How it works</p>
            <h2 id="how-title" className="lp-h2">Create your page</h2>
            <ol className="lp-steps">
              {LANDING_STEPS.map((step, index) => (
                <li key={step} className="lp-step">
                  <span className="lp-step__num" aria-hidden="true">{index + 1}</span>
                  <span className="lp-step__label">{step}</span>
                </li>
              ))}
            </ol>
            <p className="lp-lede lp-lede--tight">
              Then put <code className="lp-code">/b/your-business</code> on WhatsApp, Facebook, Instagram, TikTok, Google
              Business, posters and receipts — anywhere customers find you.
            </p>
          </div>
        </section>

        <section className="lp-section lp-section--cream" aria-labelledby="agents-title">
          <div className="lp-wrap">
            <p className="lp-kicker"><UsersRound aria-hidden="true" size={20} /> Agent network</p>
            <h2 id="agents-title" className="lp-h2">Become a JATA AFTERCALL Agent</h2>
            <p className="lp-lede">Help businesses discover JATA AFTERCALL. Applications are open to existing account holders; activation and reward terms are not yet available.</p>
            <Link href="/agents" className="lp-btn lp-btn--amber">Learn about the agent programme <span aria-hidden="true">→</span></Link>
          </div>
        </section>

        <FaqSection />

        {/* Final call to action */}
        <section className="lp-final" aria-labelledby="final-title">
          <div className="lp-wrap lp-final__inner">
            <div>
              <h2 id="final-title" className="lp-h2 lp-h2--light">Your business page, ready to share.</h2>
              <p className="lp-lede lp-lede--light">
                Build the page, preview it on your own phone, and publish it once your payment is confirmed.
              </p>
            </div>
            <div className="lp-final__actions">
              <Link href="/register" className="lp-btn lp-btn--amber">Get my business page <span aria-hidden="true">→</span></Link>
              <a href="#demo" className="lp-btn lp-btn--outline">Explore demos</a>
            </div>
          </div>
        </section>

      </main>

      <LandingFooter availableDemoSlugs={availableDemoSlugs} />
    </div>
  );
}

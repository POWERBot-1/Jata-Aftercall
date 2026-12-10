import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { getSession } from "@/lib/auth";
import prisma from "@/lib/db";
import { MarketingLayout, MarketingSection } from "@/components/marketing/MarketingShell";
import MerchantReferralAttributionForm from "@/components/agents/MerchantReferralAttributionForm";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Business referral attribution — JATA AFTERCALL", referrer: "no-referrer" };

export default async function MerchantReferralPage({ searchParams }: { searchParams: Promise<{ ref?: string | string[] }> }) {
  const params = await searchParams;
  const referralCode = typeof params.ref === "string" && /^[A-Za-z0-9_-]{43}$/.test(params.ref) ? params.ref : "";
  if (!referralCode) return <MarketingLayout eyebrow="Business referral" title="Referral unavailable" intro="This referral link is missing or invalid.">
    <MarketingSection title="Unavailable" id="unavailable"><p>Ask the referring agent for a current link.</p></MarketingSection>
  </MarketingLayout>;

  const session = await getSession();
  if (!session) redirect(`/login?next=${encodeURIComponent(`/agents/merchant?ref=${referralCode}`)}`);
  if (process.env.AGENT_MERCHANT_ATTRIBUTION_ENABLED !== "true") {
    return <MarketingLayout signedIn eyebrow="Business referral" title="Referral attribution unavailable" intro="Merchant attribution has not been enabled for this deployment.">
      <MarketingSection title="Not available" id="disabled"><p>No referral or commission has been recorded.</p><Link href="/dashboard">Go to dashboard</Link></MarketingSection>
    </MarketingLayout>;
  }

  const businesses = await prisma.business.findMany({
    where: { ownerId: session.userId },
    select: { id: true, name: true },
    orderBy: { createdAt: "asc" },
  });
  return <MarketingLayout signedIn eyebrow="Business referral" title="Confirm your business referral" intro="Choose the business introduced by the agent and explicitly consent to recording this attribution. This does not create a commission or change your account.">
    <MarketingSection title="Your business" id="merchant-attribution">
      {businesses.length ? <MerchantReferralAttributionForm referralCode={referralCode} businesses={businesses} /> :
        <div className="mk-prose"><p>No business page is associated with this account yet. Create your business page, then reopen this referral link to record attribution.</p><Link href="/onboarding" className="mk-btn">Create a business page</Link></div>}
    </MarketingSection>
  </MarketingLayout>;
}

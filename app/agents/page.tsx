import type { Metadata } from "next";
import Link from "next/link";
import { MarketingLayout, MarketingSection } from "@/components/marketing/MarketingShell";

export const metadata: Metadata = { title: "Agent programme — JATA AFTERCALL" };

export default function AgentsPage() {
  return (
    <MarketingLayout
      eyebrow="Agent programme"
      title="Become a JATA AFTERCALL Agent"
      intro="Connect businesses with JATA AFTERCALL and help them discover tools for reaching customers."
    >
      <MarketingSection title="Programme availability" id="availability">
        <div className="mk-prose">
          <p>Existing-account applications are available. Phone ownership verification and administrator activation controls have been implemented, but remain disabled until an approved live verification channel and programme eligibility rules are in place.</p>
          <p>Consent-based referral links and application attribution are also implemented behind disabled controls. They currently record agent registration or application evidence only — not referred business sales, verified payments or commission eligibility. A full sales and earnings dashboard, verified commission accrual and payouts are not available.</p>
          <p>Submitting an application does not activate you as an agent. Programme terms, eligibility review and approved verification must be in place before activation.</p>
        </div>
        <div className="mk-btn-row"><Link href="/agents/apply" className="mk-btn">Apply using an existing account</Link><Link href="/agents/dashboard" className="mk-btn mk-btn--ghost">View application status</Link></div>
      </MarketingSection>
      <MarketingSection title="How the programme is intended to work" id="how-it-works" tone="cream">
        <div className="mk-prose">
          <p>The current referral capability is limited to consented agent registration and application evidence. It does not yet attribute a merchant&apos;s business signup or subscription sale. Recruiting another agent is separate from referring a business and does not automatically earn a reward.</p>
          <p>Registration alone does not guarantee activation or a commission. Any future earning must depend on verified transactions and an approved, versioned programme policy. Commission rates, payment schedules and payout arrangements have not been activated.</p>
          <p>Agents will be expected to respect privacy, obtain appropriate consent and give businesses accurate information. Eligibility and the agent agreement will be provided before any agent is activated.</p>
        </div>
        <div className="mk-btn-row">
          <Link href="/privacy" className="mk-btn mk-btn--ghost">Privacy policy</Link>
          <Link href="/terms" className="mk-btn mk-btn--ghost">Terms of service</Link>
          <Link href="/contact" className="mk-btn mk-btn--ghost">Support options</Link>
        </div>
      </MarketingSection>
    </MarketingLayout>
  );
}

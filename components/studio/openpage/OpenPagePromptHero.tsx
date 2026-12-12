"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { ArrowRight, CreditCard, Image as ImageIcon, Sparkles, Upload } from "lucide-react";

export const WEBSITE_STUDIO_HERO_HEADLINE = "DESCRIBE YOUR IDEAL WEBSITE. LET JATA BUILD IT.";

export const RESTAURANT_BRIEF_EXAMPLE =
  "A modern Kenyan restaurant in Nairobi serving Nyama Choma, coastal dishes, and fresh juices, with online table reservations, menu showcase, food photography, customer reviews, WhatsApp contact, and M-Pesa / card payment support";

export const BRIEF_EXAMPLES = [
  {
    label: "Kenyan Restaurant (Nairobi)",
    prompt: RESTAURANT_BRIEF_EXAMPLE,
  },
  {
    label: "Bridal & Hair Salon",
    prompt:
      "A calm editorial bridal hair and beauty salon in Kilimani, Nairobi with service packages, gallery showcase, appointment booking, WhatsApp contact, and M-Pesa Till payments",
  },
  {
    label: "Furniture & Homeware Shop",
    prompt:
      "A family furniture and homeware store in Nairobi showcasing locally crafted collections, custom order enquiries, delivery areas, and M-Pesa Paybill & Bank transfer options",
  },
  {
    label: "Professional Consultancy",
    prompt:
      "A modern Kenyan business and tax consultancy with clear service tiers, FAQ section, client enquiry form, and direct WhatsApp & phone contact",
  },
] as const;

type BusinessOption = {
  id: string;
  name: string;
  slug: string;
  entitled: boolean;
};

type Props = {
  mode: "hub" | "inline";
  businesses?: BusinessOption[];
  defaultBusinessId?: string;
  onGenerate?: (prompt: string) => void;
  busy?: boolean;
  compact?: boolean;
};

export function OpenPagePromptHero({
  mode,
  businesses = [],
  defaultBusinessId,
  onGenerate,
  busy = false,
  compact = false,
}: Props) {
  const router = useRouter();
  const [prompt, setPrompt] = useState("");
  const [selectedBusinessId, setSelectedBusinessId] = useState(
    defaultBusinessId || businesses[0]?.id || "",
  );
  const [validationError, setValidationError] = useState<string | null>(null);

  const selectedBusiness = businesses.find((b) => b.id === selectedBusinessId) ?? businesses[0] ?? null;

  function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    const cleaned = prompt.trim();
    if (cleaned.length < 8) {
      setValidationError("Describe your business, sections, and style in at least a short sentence.");
      return;
    }
    setValidationError(null);

    if (mode === "inline" && onGenerate) {
      onGenerate(cleaned);
      return;
    }

    if (!selectedBusiness) {
      router.push("/onboarding");
      return;
    }
    const encoded = encodeURIComponent(cleaned);
    router.push(`/dashboard/businesses/${selectedBusiness.id}/studio?prompt=${encoded}`);
  }

  return (
    <section
      aria-label="Website Studio AI Brief Builder"
      data-openpage-prompt-hero="true"
      className={`overflow-x-hidden rounded-2xl border border-[#2a2a2f] bg-[#0f0f12] text-[#fafafa] shadow-lg ${
        compact ? "p-4 sm:p-5" : "p-4 sm:p-7"
      }`}
    >
      <div className="mx-auto max-w-3xl min-w-0 space-y-4">
        <div className="space-y-2 text-center">
          <div className="inline-flex max-w-full flex-wrap items-center justify-center gap-1.5 rounded-full border border-[#22c55e]/35 bg-[#22c55e]/10 px-3 py-1 text-[11px] font-semibold uppercase tracking-wider text-[#22c55e]">
            <Sparkles size={12} aria-hidden="true" /> Website Studio · Powered by OpenPage
          </div>
          <h2
            className={`font-bold tracking-tight text-[#fafafa] ${
              compact ? "text-lg sm:text-xl" : "text-2xl sm:text-3xl"
            }`}
          >
            {WEBSITE_STUDIO_HERO_HEADLINE}
          </h2>
          <p className="mx-auto max-w-2xl text-xs sm:text-sm text-[#a1a1aa] leading-relaxed">
            Describe your business, pages, visual mood, photos, and customer payment options in plain language. JATA builds a real multi-page OpenPage draft grounded in your business record — ready for visual editing, private preview, and publishing.
          </p>
        </div>

        <form onSubmit={handleSubmit} className="min-w-0 space-y-3">
          {mode === "hub" && businesses.length > 1 ? (
            <div className="flex min-w-0 flex-wrap items-center justify-between gap-2 text-xs">
              <label htmlFor="studio-hub-business-select" className="font-medium text-[#a1a1aa]">
                Build website for:
              </label>
              <select
                id="studio-hub-business-select"
                value={selectedBusinessId}
                onChange={(e) => setSelectedBusinessId(e.target.value)}
                className="w-full max-w-full min-w-0 sm:w-auto sm:max-w-[320px] rounded-lg border border-[#2a2a2f] bg-[#18181b] px-3 py-1.5 text-xs text-[#fafafa] outline-hidden focus:border-[#22c55e]"
              >
                {businesses.map((biz) => (
                  <option key={biz.id} value={biz.id}>
                    {biz.name} {biz.entitled ? "(Website Studio Active)" : "(Upgrade Required)"}
                  </option>
                ))}
              </select>
            </div>
          ) : null}

          <div className="rounded-xl border border-[#2a2a2f] bg-[#18181b] p-3 focus-within:border-[#22c55e] transition-colors">
            <label htmlFor={`studio-brief-input-${mode}`} className="sr-only">
              Describe your ideal website
            </label>
            <textarea
              id={`studio-brief-input-${mode}`}
              rows={compact ? 3 : 4}
              value={prompt}
              onChange={(e) => {
                setPrompt(e.target.value);
                if (validationError) setValidationError(null);
              }}
              placeholder={RESTAURANT_BRIEF_EXAMPLE}
              disabled={busy}
              className="w-full resize-y bg-transparent text-sm text-[#fafafa] placeholder:text-[#71717a] outline-hidden leading-relaxed"
            />
            <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 border-t border-[#27272a] pt-2.5">
              <div className="flex flex-wrap items-center gap-3 text-[11px] text-[#a1a1aa]">
                <span className="inline-flex items-center gap-1">
                  <ImageIcon size={12} className="text-[#22c55e]" /> Generate images for me
                </span>
                <span className="inline-flex items-center gap-1">
                  <Upload size={12} className="text-[#22c55e]" /> Upload my own pictures
                </span>
                <span className="inline-flex items-center gap-1">
                  <CreditCard size={12} className="text-[#22c55e]" /> M-Pesa &amp; card payments
                </span>
              </div>
              <button
                type="submit"
                disabled={busy}
                className="inline-flex items-center gap-1.5 rounded-lg bg-[#22c55e] px-4 py-2 text-xs font-semibold text-[#09090b] hover:bg-[#16a34a] disabled:opacity-50 transition-colors cursor-pointer"
              >
                <Sparkles size={13} aria-hidden="true" />
                {busy
                  ? "Building your website…"
                  : mode === "hub" && selectedBusiness && !selectedBusiness.entitled
                    ? "Continue to Website Studio"
                    : "Build My Website"}
                <ArrowRight size={13} aria-hidden="true" />
              </button>
            </div>
          </div>

          {validationError ? (
            <p role="alert" className="text-xs text-red-400">
              {validationError}
            </p>
          ) : null}
        </form>

        <div className="space-y-1.5">
          <p className="text-[11px] font-medium text-[#71717a]">Try an example brief:</p>
          <div className="flex flex-wrap gap-1.5">
            {BRIEF_EXAMPLES.map((example) => (
              <button
                key={example.label}
                type="button"
                onClick={() => {
                  setPrompt(example.prompt);
                  setValidationError(null);
                }}
                className="rounded-full border border-[#2a2a2f] bg-[#18181b] px-3 py-1 text-[11px] text-[#a1a1aa] hover:border-[#22c55e]/60 hover:text-[#fafafa] transition-colors cursor-pointer"
              >
                {example.label}
              </button>
            ))}
          </div>
        </div>
      </div>
    </section>
  );
}

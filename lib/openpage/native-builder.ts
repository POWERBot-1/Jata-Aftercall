import type { BlockConfig, PageConfig, SiteConfig, ThemeConfig } from "@/vendor/openpage/src/blocks/types";
import { themePresets } from "./themePresets";
import type { StudioRequirements } from "./requirements";
import { isInlineImageDataUrl } from "@/lib/media/persistence-policy";
import { formatNumber } from "@/lib/format";

export type GroundedProduct = {
  id: string;
  name: string;
  description: string | null;
  category: string | null;
  basePriceKES: number | null;
  imageUrl: string | null;
};

export type GroundedService = {
  id: string;
  title: string;
  description: string | null;
  category: string | null;
  priceLabel: string | null;
  priceFrom: number | null;
  depositKES: number | null;
  pricingType: string;
};

export type GroundedMedia = {
  id: string;
  url: string;
  kind: string;
  alt: string | null;
};

export type GroundedPaymentInfo = {
  mpesaPaybill: string | null;
  mpesaAccount: string | null;
  mpesaTill: string | null;
  mpesaPochi: string | null;
  bankName: string | null;
  bankAccount: string | null;
  bankAccountName: string | null;
  paymentLink: string | null;
  cashOnDelivery: boolean;
  instructions: string | null;
};

export type GroundedBusinessRecord = {
  id: string;
  name: string;
  slug: string;
  categoryKey: string;
  description: string | null;
  location: string | null;
  phone: string | null;
  whatsapp: string | null;
  logoUrl: string | null;
  coverUrl: string | null;
  openingHours: Record<string, string> | null;
};

export type NativeBuildSummary = {
  interpretedGoal: string;
  interpretedStyle: string;
  pagesCreated: string[];
  usedUploadedPhotosCount: number;
  usedCatalogueItemsCount: number;
  paymentMethodsIncluded: string[];
  missingFacts: string[];
  guardrails: string[];
  directionNote: string | null;
  providerLabel: string;
};

function safePublicMediaUrl(url: string | null | undefined): string {
  if (typeof url !== "string") return "";
  const trimmed = url.trim();
  if (!trimmed || isInlineImageDataUrl(trimmed as unknown)) return "";
  if (/^https?:\/\//i.test(trimmed) || (trimmed.startsWith("/") && !trimmed.startsWith("//"))) {
    return trimmed;
  }
  return "";
}

function presetById(id: string): ThemeConfig {
  return (themePresets.find((entry) => entry.id === id) ?? themePresets[0]).theme;
}

function chooseThemePreset(prompt: string, requirements: StudioRequirements): { id: string; name: string; theme: ThemeConfig } {
  const lower = prompt.toLowerCase();
  if (/(coastal|ocean|beach|sea|marine|blue)/.test(lower)) {
    const found = themePresets.find((p) => p.id === "ocean")!;
    return { id: found.id, name: found.name, theme: found.theme };
  }
  if (/(salon|bridal|beauty|spa|floral|rose|fashion|boutique)/.test(lower)) {
    const found = themePresets.find((p) => p.id === "rose")!;
    return { id: found.id, name: found.name, theme: found.theme };
  }
  if (/(organic|fresh|farm|eco|green|garden|juice|wellness)/.test(lower) && !/(nyama|grill|steak|dark|luxury)/.test(lower)) {
    const found = themePresets.find((p) => p.id === "forest")!;
    return { id: found.id, name: found.name, theme: found.theme };
  }
  if (/(dark|night|obsidian|luxury|high-end)/.test(lower)) {
    const found = themePresets.find((p) => p.id === "amber")!;
    return { id: found.id, name: found.name, theme: found.theme };
  }
  if (/(light|bright|white|clean|minimal|calm)/.test(lower)) {
    const found = themePresets.find((p) => p.id === "ivory")!;
    return { id: found.id, name: found.name, theme: found.theme };
  }
  if (/(restaurant|nyama|kitchen|cafe|coffee|bakery|food|hotel|hospitality|bar|grill)/.test(lower) || requirements.businessType.categoryKey === "food") {
    const found = themePresets.find((p) => p.id === "amber")!;
    return { id: found.id, name: found.name, theme: found.theme };
  }
  if (requirements.personality === "minimal") {
    const found = themePresets.find((p) => p.id === "clean")!;
    return { id: found.id, name: found.name, theme: found.theme };
  }
  if (requirements.personality === "premium") {
    const found = themePresets.find((p) => p.id === "amber")!;
    return { id: found.id, name: found.name, theme: found.theme };
  }
  if (requirements.personality === "bold") {
    const found = themePresets.find((p) => p.id === "purple-haze")!;
    return { id: found.id, name: found.name, theme: found.theme };
  }
  if (requirements.personality === "editorial") {
    const found = themePresets.find((p) => p.id === "ivory")!;
    return { id: found.id, name: found.name, theme: found.theme };
  }
  if (requirements.audience === "professional") {
    const found = themePresets.find((p) => p.id === "slate")!;
    return { id: found.id, name: found.name, theme: found.theme };
  }
  const fallback = themePresets.find((p) => p.id === "sand") ?? themePresets[0];
  return { id: fallback.id, name: fallback.name, theme: fallback.theme };
}

function extractBriefTopics(prompt: string): string[] {
  const lower = prompt.toLowerCase();
  const candidates: Array<{ pattern: RegExp; label: string; detail: string; icon: string }> = [
    { pattern: /nyama\s*choma|grill|bbq|barbecue/, label: "Nyama Choma & Grill", detail: "Signature charcoal-grilled cuts — add your exact dishes and KES prices in Products & Services.", icon: "Star" },
    { pattern: /coastal|swahili|biryani|pilau|seafood/, label: "Coastal Dishes", detail: "Coastal Kenyan favourites — customise dish descriptions and pricing anytime.", icon: "Globe" },
    { pattern: /juice|smoothie|drink|cocktail|coffee|tea/, label: "Fresh Juices & Drinks", detail: "Freshly blended juices and beverages — update your drink list in the editor.", icon: "Zap" },
    { pattern: /reserv|table|book|appointment|session/, label: "Online Reservations & Bookings", detail: "Visitors can request a table or appointment directly from your website.", icon: "Layers" },
    { pattern: /menu|dish|food|kitchen|catering/, label: "Menu Showcase", detail: "Highlight your dishes, categories, and specials clearly for mobile and desktop guests.", icon: "Blocks" },
    { pattern: /delivery|takeaway|order|shop|store|product|collection/, label: "Products & Ordering", detail: "Showcase what you sell with clear KES pricing and direct ordering.", icon: "Rocket" },
    { pattern: /whatsapp/, label: "Direct WhatsApp Contact", detail: "Make it one tap for customers to reach your team on WhatsApp.", icon: "Bot" },
    { pattern: /m-?pesa|card|paystack|payment|till|paybill/, label: "M-Pesa & Card Payment Support", detail: "Configure your verified M-Pesa Till, Paybill, Bank, or Paystack options in Website Studio Payments.", icon: "Shield" },
    { pattern: /consult|advisory|service|repair|install|maintenance/, label: "Professional Services", detail: "Present your services clearly and let clients request a quote.", icon: "Settings" },
  ];
  return candidates.filter((entry) => entry.pattern.test(lower)).map((entry) => `${entry.label}|||${entry.detail}|||${entry.icon}`);
}

function buildPaymentItems(payment: GroundedPaymentInfo | null): Array<{ icon: string; title: string; description: string }> {
  if (!payment) return [];
  const items: Array<{ icon: string; title: string; description: string }> = [];
  if (payment.mpesaPaybill) {
    items.push({
      icon: "Shield",
      title: "M-Pesa Paybill",
      description: `Business No: ${payment.mpesaPaybill}${payment.mpesaAccount ? ` · Account: ${payment.mpesaAccount}` : ""}`,
    });
  }
  if (payment.mpesaTill) {
    items.push({ icon: "Shield", title: "M-Pesa Buy Goods Till", description: `Till Number: ${payment.mpesaTill}` });
  }
  if (payment.mpesaPochi) {
    items.push({ icon: "Shield", title: "M-Pesa Pochi la Biashara", description: `Phone: ${payment.mpesaPochi}` });
  }
  if (payment.bankName && payment.bankAccount) {
    items.push({
      icon: "Lock",
      title: `Bank Transfer (${payment.bankName})`,
      description: `Account: ${payment.bankAccount}${payment.bankAccountName ? ` · Name: ${payment.bankAccountName}` : ""}`,
    });
  }
  if (payment.paymentLink) {
    items.push({ icon: "Globe", title: "Online Payment Link", description: payment.paymentLink });
  }
  if (payment.cashOnDelivery) {
    items.push({ icon: "Star", title: "Cash on Delivery / Pay on Arrival", description: "Available for eligible local orders and visits." });
  }
  return items;
}

function formatOpeningHoursSummary(hours: Record<string, string> | null): string {
  if (!hours) return "";
  const entries = Object.entries(hours).filter(([, value]) => typeof value === "string" && value.trim().length > 0);
  if (entries.length === 0) return "";
  return entries.slice(0, 4).map(([day, val]) => `${day}: ${val}`).join(" · ");
}

function whatsappHref(phone: string | null | undefined): string {
  const digits = String(phone || "").replace(/\D/g, "");
  if (!digits) return "";
  const normalized = digits.startsWith("0") ? `254${digits.slice(1)}` : digits;
  return `https://wa.me/${normalized}`;
}

function primaryHeadline(business: GroundedBusinessRecord, prompt: string, requirements: StudioRequirements): string {
  const lower = prompt.toLowerCase();
  const locationPart = business.location ? ` in ${business.location}` : "";
  if (/(restaurant|nyama\s*choma|coastal|kitchen|cafe|bakery|food)/.test(lower) || requirements.businessType.categoryKey === "food") {
    return `${business.name}${locationPart}`.slice(0, 88);
  }
  if (business.description && business.description.trim().length >= 12 && business.description.trim().length <= 80) {
    return business.description.trim();
  }
  return `${business.name}${locationPart}`.slice(0, 88);
}

function primarySubheadline(business: GroundedBusinessRecord, prompt: string, directionNote: string | null): string {
  if (business.description && business.description.trim().length >= 12) {
    return business.description.trim().slice(0, 155);
  }
  const cleanPrompt = prompt.replace(/\s+/g, " ").trim();
  if (cleanPrompt.length >= 16) {
    return cleanPrompt.slice(0, 155);
  }
  if (directionNote) return directionNote.slice(0, 155);
  return `Welcome to ${business.name}. Explore our offerings and get in touch directly.`;
}

export function buildNativeOpenPageSite(params: {
  prompt: string;
  requirements: StudioRequirements;
  business: GroundedBusinessRecord;
  products: GroundedProduct[];
  services: GroundedService[];
  media: GroundedMedia[];
  payment: GroundedPaymentInfo | null;
  directionNote: string | null;
  providerLabel: string;
}): { config: SiteConfig; buildSummary: NativeBuildSummary } {
  const { prompt, requirements, business, products, services, media, payment, directionNote, providerLabel } = params;
  const lower = prompt.toLowerCase();
  const chosenTheme = chooseThemePreset(prompt, requirements);

  // Collect real, tenant-owned, non-inline media only.
  const validMedia = media
    .map((item) => ({ ...item, url: safePublicMediaUrl(item.url) }))
    .filter((item) => item.url.length > 0);
  const logoImage =
    validMedia.find((item) => item.kind === "LOGO")?.url ||
    safePublicMediaUrl(business.logoUrl);
  const heroImage =
    validMedia.find((item) => item.kind === "HERO")?.url ||
    safePublicMediaUrl(business.coverUrl) ||
    validMedia.find((item) => item.kind !== "LOGO")?.url ||
    "";
  const galleryPhotos = validMedia
    .filter((item) => item.kind !== "LOGO")
    .slice(0, 6)
    .map((item) => ({
      src: item.url,
      alt: item.alt || `${business.name} photo`,
      caption: item.alt || business.name,
    }));

  const isRestaurant =
    /(restaurant|nyama\s*choma|coastal|menu|dish|kitchen|cafe|food|juice|dine|dining|table\s+reserv)/.test(lower) ||
    requirements.businessType.categoryKey === "food";
  const wantsReservations = /(reserv|table|book|appointment|schedule|session)/.test(lower) || requirements.goal === "book";
  const wantsMenuOrCatalogue = isRestaurant || /(menu|catalogue|catalog|product|shop|store|service|package|pricing|price)/.test(lower) || products.length > 0 || services.length > 0;
  const wantsGallery = /(photo|gallery|photography|portfolio|image|picture|food photo)/.test(lower) || galleryPhotos.length > 0;
  const wantsReviews = /(review|testimonial|feedback|customers say)/.test(lower);
  const wantsPayments = /(m-?pesa|card|paystack|payment|paybill|till|pochi|bank|checkout)/.test(lower) || buildPaymentItems(payment).length > 0;

  const secondaryLabel = isRestaurant ? "Menu" : services.length > 0 && products.length === 0 ? "Services" : "Catalogue";
  const secondaryPath = isRestaurant ? "/menu" : services.length > 0 && products.length === 0 ? "/services" : "/catalogue";
  const contactPageLabel = wantsReservations ? "Reservations" : "Contact";
  const contactPagePath = "/contact";

  const navLinks = wantsMenuOrCatalogue
    ? ["Home", secondaryLabel, ...(wantsGallery ? ["Gallery"] : []), contactPageLabel]
    : ["Home", ...(wantsGallery ? ["Gallery"] : []), contactPageLabel];
  const primaryCtaLabel = wantsReservations
    ? (isRestaurant ? "Reserve a Table" : "Book Now")
    : isRestaurant
      ? "Explore Menu"
      : requirements.goal === "sell"
        ? "Explore Catalogue"
        : "Get in Touch";
  const waUrl = whatsappHref(business.whatsapp || business.phone);

  const makeNavbar = (suffix: string): BlockConfig => ({
    id: `op-navbar-${suffix}`,
    type: "navbar",
    variant: "default",
    props: {
      logo: business.name,
      ...(logoImage ? { logoImage } : {}),
      links: navLinks,
      ctaText: wantsReservations ? (isRestaurant ? "Reserve a Table" : "Book Now") : "Contact Us",
      ctaUrl: contactPagePath,
    },
  });

  const makeFooter = (suffix: string): BlockConfig => ({
    id: `op-footer-${suffix}`,
    type: "footer",
    variant: "simple",
    props: {
      logo: business.name,
      copyright: `${new Date().getFullYear()} ${business.name}${business.location ? ` · ${business.location}` : ""}. Built with JATA Website Studio.`,
      links: navLinks,
    },
  });

  // Grounded catalogue feature items (real products/services first; never invent KES prices).
  const groundedCatalogueItems: Array<{ icon: string; title: string; description: string }> = [
    ...products.slice(0, 6).map((product) => ({
      icon: "Star",
      title: product.basePriceKES !== null ? `${product.name} — KES ${formatNumber(product.basePriceKES)}` : product.name,
      description: product.description || (product.category ? `${product.category} from ${business.name}.` : `Available at ${business.name}.`),
    })),
    ...services.slice(0, 6).map((service) => {
      const priceText = service.priceLabel
        || (service.priceFrom !== null ? `KES ${formatNumber(service.priceFrom)}` : service.pricingType === "QUOTE" ? "Quote on request" : "");
      return {
        icon: "Layers",
        title: priceText ? `${service.title} — ${priceText}` : service.title,
        description: service.description || (service.depositKES ? `Deposit: KES ${formatNumber(service.depositKES)}` : `Service offered by ${business.name}.`),
      };
    }),
  ].slice(0, 6);

  const extractedTopics = extractBriefTopics(prompt).map((encoded) => {
    const [title, description, icon] = encoded.split("|||");
    return { icon: icon || "Star", title, description };
  });

  const highlightItems =
    groundedCatalogueItems.length > 0
      ? groundedCatalogueItems
      : extractedTopics.length > 0
        ? extractedTopics.slice(0, 6)
        : [
            { icon: "Star", title: `Welcome to ${business.name}`, description: business.description || "Edit this highlight in the Properties panel to describe your key offering." },
            { icon: "Layers", title: "Products & Services", description: "Add real items and KES prices in the Products & Services tab to showcase them here." },
            { icon: "Shield", title: "Direct Customer Contact", description: business.location ? `Located at ${business.location}.` : "Add your location, phone, and WhatsApp details in your business settings." },
          ];

  const paymentItems = buildPaymentItems(payment);

  // Build Home page blocks
  const homeBlocks: BlockConfig[] = [
    makeNavbar("home"),
    {
      id: "op-hero-home",
      type: "hero",
      variant: heroImage ? "split" : "centered",
      props: {
        badge: business.location || requirements.businessType.label,
        headline: primaryHeadline(business, prompt, requirements),
        subheadline: primarySubheadline(business, prompt, directionNote),
        primaryCta: primaryCtaLabel,
        primaryCtaUrl: wantsReservations ? contactPagePath : (wantsMenuOrCatalogue ? secondaryPath : contactPagePath),
        secondaryCta: waUrl ? "WhatsApp Us" : (wantsMenuOrCatalogue ? `View ${secondaryLabel}` : "Contact Us"),
        secondaryCtaUrl: waUrl || (wantsMenuOrCatalogue ? secondaryPath : contactPagePath),
        ...(heroImage ? { heroImage } : {}),
      },
    },
    {
      id: "op-features-home",
      type: "features",
      variant: "grid",
      props: {
        label: isRestaurant ? "Highlights & Menu" : "What We Offer",
        title: groundedCatalogueItems.length > 0
          ? (isRestaurant ? "From Our Kitchen" : `Featured at ${business.name}`)
          : (isRestaurant ? "Signature Offerings" : `Built Around ${business.name}`),
        subtitle: groundedCatalogueItems.length > 0
          ? "Live items and pricing from your JATA catalogue."
          : "Structured from your brief — customise every heading, description, or add real KES prices in Products & Services.",
        items: highlightItems,
      },
    },
  ];

  if (wantsGallery) {
    homeBlocks.push({
      id: "op-gallery-home",
      type: "gallery",
      variant: "grid",
      props: {
        title: isRestaurant ? "Food & Atmosphere Gallery" : `${business.name} Gallery`,
        images: galleryPhotos,
      },
    });
  }

  if (wantsPayments) {
    homeBlocks.push({
      id: "op-payments-home",
      type: "features",
      variant: "cards",
      props: {
        label: "Customer Payments",
        title: "Flexible Ways to Pay",
        subtitle: paymentItems.length > 0
          ? `Accepted customer payment options configured by ${business.name}.`
          : "Configure your business's M-Pesa Till, Paybill, Bank, or Paystack checkout details in the Payments tab of Website Studio.",
        items: paymentItems.length > 0
          ? paymentItems
          : [
              { icon: "Shield", title: "M-Pesa Paybill / Till / Pochi", description: "Add your business Paybill, Buy Goods Till, or Pochi number in the Payments tab so customers pay you directly." },
              { icon: "Lock", title: "Card & Mobile Money Checkout (KES)", description: "Supported via JATA storefront Paystack checkout once merchant payment settings are active." },
            ],
      },
    });
  }

  if (wantsReviews) {
    homeBlocks.push({
      id: "op-testimonials-home",
      type: "testimonials",
      variant: "cards",
      props: {
        title: "Customer Reviews",
        subtitle: "Replace these placeholder slots with verified reviews from your real customers before publishing.",
        items: [
          {
            name: "Customer Name (Edit before publishing)",
            role: "Verified guest",
            quote: `Add a real customer review about ${business.name} here. JATA never invents customer testimonials.`,
          },
        ],
      },
    });
  }

  const hoursSummary = formatOpeningHoursSummary(business.openingHours);
  const contactSubtitleParts = [
    business.location ? `Location: ${business.location}` : "",
    business.phone ? `Phone: ${business.phone}` : "",
    hoursSummary ? `Hours: ${hoursSummary}` : "",
  ].filter(Boolean);

  homeBlocks.push({
    id: "op-cta-home",
    type: "cta",
    variant: "banner",
    props: {
      headline: wantsReservations
        ? (isRestaurant ? `Book Your Table at ${business.name}` : `Book Your Visit with ${business.name}`)
        : `Ready to Connect with ${business.name}?`,
      subheadline: contactSubtitleParts.join(" · ") || "Send a message or enquiry directly from this website.",
      buttonText: waUrl ? "Message on WhatsApp" : primaryCtaLabel,
      buttonUrl: waUrl || contactPagePath,
    },
  });

  homeBlocks.push(makeFooter("home"));

  const pages: PageConfig[] = [
    {
      id: "page-home",
      name: "Home",
      path: "/",
      blocks: homeBlocks,
      seo: {
        title: `${business.name}${business.location ? ` · ${business.location}` : ""}`.slice(0, 120),
        description: primarySubheadline(business, prompt, directionNote).slice(0, 160),
        ...(heroImage ? { ogImage: heroImage } : {}),
      },
    },
  ];

  // Secondary Menu / Services / Catalogue page
  if (wantsMenuOrCatalogue) {
    const pricedTiers = [
      ...products.filter((p) => p.basePriceKES !== null).slice(0, 3).map((p, idx) => ({
        name: p.name,
        price: `KES ${formatNumber(p.basePriceKES!)}`,
        period: "",
        description: p.category || "From our catalogue",
        features: [p.description || `Available from ${business.name}`, "Order or enquire online"],
        cta: wantsReservations ? "Reserve / Order" : "Order / Enquire",
        ctaUrl: contactPagePath,
        featured: idx === 1,
      })),
      ...services.filter((s) => s.priceFrom !== null || s.priceLabel).slice(0, 3).map((s, idx) => ({
        name: s.title,
        price: s.priceLabel || `KES ${formatNumber(s.priceFrom!)}`,
        period: "",
        description: s.category || "Service package",
        features: [
          s.description || `Provided by ${business.name}`,
          ...(s.depositKES ? [`Booking deposit: KES ${formatNumber(s.depositKES)}`] : []),
        ],
        cta: "Book / Enquire",
        ctaUrl: contactPagePath,
        featured: idx === 1,
      })),
    ].slice(0, 3);

    const catalogueBlocks: BlockConfig[] = [
      makeNavbar("catalogue"),
      {
        id: "op-hero-catalogue",
        type: "hero",
        variant: "minimal",
        props: {
          badge: business.name,
          headline: isRestaurant ? "Menu & Specialties" : `${secondaryLabel} at ${business.name}`,
          subheadline: groundedCatalogueItems.length > 0
            ? "Browse our current offerings and pricing."
            : "Add your dishes, products, or packages in Products & Services or customise this page visually.",
          primaryCta: wantsReservations ? (isRestaurant ? "Reserve a Table" : "Book Now") : "Request a Quote",
          primaryCtaUrl: contactPagePath,
        },
      },
      {
        id: "op-features-catalogue",
        type: "features",
        variant: "list",
        props: {
          label: secondaryLabel,
          title: isRestaurant ? "Featured Dishes & Drinks" : `All ${secondaryLabel}`,
          subtitle: groundedCatalogueItems.length > 0
            ? "Grounded directly in your business catalogue."
            : "Update each item in the Properties panel or add items in Products & Services.",
          items: highlightItems,
        },
      },
    ];

    if (pricedTiers.length > 0) {
      catalogueBlocks.push({
        id: "op-pricing-catalogue",
        type: "pricing",
        variant: "simple",
        props: {
          title: isRestaurant ? "Popular Picks & Pricing" : "Packages & Pricing",
          subtitle: "Current KES pricing from your JATA catalogue.",
          tiers: pricedTiers,
        },
      });
    }

    catalogueBlocks.push(makeFooter("catalogue"));

    pages.push({
      id: "page-catalogue",
      name: secondaryLabel,
      path: secondaryPath,
      blocks: catalogueBlocks,
      seo: {
        title: `${secondaryLabel} · ${business.name}`.slice(0, 120),
        description: `Explore ${secondaryLabel.toLowerCase()} from ${business.name}${business.location ? ` in ${business.location}` : ""}.`.slice(0, 160),
        ...(heroImage ? { ogImage: heroImage } : {}),
      },
    });
  }

  // Contact / Reservations page
  const contactBlocks: BlockConfig[] = [
    makeNavbar("contact"),
    {
      id: "op-hero-contact",
      type: "hero",
      variant: "minimal",
      props: {
        badge: contactPageLabel,
        headline: wantsReservations
          ? (isRestaurant ? "Reserve a Table" : "Book an Appointment")
          : `Contact ${business.name}`,
        subheadline: contactSubtitleParts.join(" · ") || "Send us a message and our team will get back to you.",
        primaryCta: waUrl ? "Chat on WhatsApp" : "Send Enquiry Below",
        primaryCtaUrl: waUrl || "#op-contact-form",
      },
    },
    {
      id: "op-contact-form",
      type: "contact",
      variant: "form",
      props: {
        title: wantsReservations
          ? (isRestaurant ? "Table Reservation & Enquiry" : "Booking Request")
          : "Send Us a Message",
        subtitle: contactSubtitleParts.join(" · ") || `Reach ${business.name} directly. Published enquiries arrive in your Business Hub.`,
      },
    },
  ];

  if (paymentItems.length > 0) {
    contactBlocks.push({
      id: "op-payments-contact",
      type: "features",
      variant: "list",
      props: {
        label: "Payment Details",
        title: `How to Pay ${business.name}`,
        subtitle: payment?.instructions || "Use the verified business payment details below.",
        items: paymentItems,
      },
    });
  }

  contactBlocks.push(makeFooter("contact"));

  pages.push({
    id: "page-contact",
    name: contactPageLabel,
    path: contactPagePath,
    blocks: contactBlocks,
    seo: {
      title: `${contactPageLabel} · ${business.name}`.slice(0, 120),
      description: `Reach ${business.name}${business.location ? ` in ${business.location}` : ""} for ${wantsReservations ? "reservations and bookings" : "enquiries and orders"}.`.slice(0, 160),
      ...(heroImage ? { ogImage: heroImage } : {}),
    },
  });

  const config: SiteConfig = {
    name: business.name,
    theme: chosenTheme.theme,
    pages,
    blocks: pages[0].blocks,
    seo: {
      title: `${business.name}${business.location ? ` · ${business.location}` : ""}`.slice(0, 120),
      description: primarySubheadline(business, prompt, directionNote).slice(0, 160),
      ...(heroImage ? { ogImage: heroImage } : {}),
    },
  };

  return {
    config,
    buildSummary: {
      interpretedGoal: requirements.goal,
      interpretedStyle: `${requirements.personality} · ${chosenTheme.name} theme`,
      pagesCreated: pages.map((page) => `${page.name} (${page.path})`),
      usedUploadedPhotosCount: (heroImage ? 1 : 0) + (logoImage ? 1 : 0) + galleryPhotos.length,
      usedCatalogueItemsCount: groundedCatalogueItems.length,
      paymentMethodsIncluded: paymentItems.map((item) => item.title),
      missingFacts: requirements.missingInfo,
      guardrails: requirements.guardrails,
      directionNote,
      providerLabel,
    },
  };
}

/**
 * Real server-side conversational refinement over an active OpenPage SiteConfig.
 * Never invents prices, contact details, or verified customer facts.
 */
export function refineNativeOpenPageSite(params: {
  instruction: string;
  currentConfig: SiteConfig;
  business: GroundedBusinessRecord;
  media: GroundedMedia[];
  payment: GroundedPaymentInfo | null;
}): { config: SiteConfig; reply: string; changes: string[]; suggestions: string[] } {
  const { instruction, currentConfig, business, media, payment } = params;
  const lower = instruction.toLowerCase();
  const next: SiteConfig = JSON.parse(JSON.stringify(currentConfig));
  const pages: PageConfig[] = next.pages && next.pages.length > 0
    ? next.pages
    : [{ id: "page-home", name: "Home", path: "/", blocks: next.blocks || [] }];
  next.pages = pages;

  const home = pages[0];
  const changes: string[] = [];

  // 1. Theme / tone adjustments
  if (/(dark|night|moody|obsidian)/.test(lower)) {
    next.theme = { ...presetById("amber") };
    changes.push("Applied dark warm Amber theme");
  } else if (/(light|bright|white|ivory|clean|minimal|calm)/.test(lower)) {
    next.theme = { ...presetById("ivory") };
    changes.push("Applied light Ivory minimal theme");
  } else if (/(warm|sand|earthy|cozy|cosy|hospitality)/.test(lower)) {
    next.theme = { ...presetById("sand") };
    changes.push("Applied warm Sand palette");
  } else if (/(blue|ocean|coastal)/.test(lower)) {
    next.theme = { ...presetById("ocean") };
    changes.push("Applied coastal Ocean palette");
  } else if (/(green|forest|fresh|organic)/.test(lower)) {
    next.theme = { ...presetById("forest") };
    changes.push("Applied Forest green palette");
  } else if (/(rose|pink|salon|beauty|bridal)/.test(lower)) {
    next.theme = { ...presetById("rose") };
    changes.push("Applied Rosé palette");
  } else if (/(slate|corporate|professional|modern)/.test(lower) && /(theme|color|colour|look|feel|style)/.test(lower)) {
    next.theme = { ...presetById("slate") };
    changes.push("Applied professional Slate palette");
  }

  const insertBeforeFooter = (page: PageConfig, block: BlockConfig) => {
    const footerIndex = page.blocks.findIndex((b) => b.type === "footer");
    if (footerIndex >= 0) page.blocks.splice(footerIndex, 0, block);
    else page.blocks.push(block);
  };

  // 2. Add sections requested
  if (/(add|show|include).{0,25}(gallery|photo|picture|image)/.test(lower)) {
    const galleryImages = media
      .map((item) => ({ src: safePublicMediaUrl(item.url), alt: item.alt || `${business.name} photo` }))
      .filter((item) => item.src.length > 0)
      .slice(0, 6);
    insertBeforeFooter(home, {
      id: `op-gallery-${Date.now()}`,
      type: "gallery",
      variant: "grid",
      props: { title: `${business.name} Gallery`, images: galleryImages },
    });
    changes.push(
      galleryImages.length > 0
        ? `Added Gallery block with ${galleryImages.length} uploaded business photo${galleryImages.length === 1 ? "" : "s"}`
        : "Added Gallery block (upload or generate photos in the Images tab to populate it)",
    );
  }

  if (/(add|show|include).{0,25}(pricing|price|package|tier|plan)/.test(lower)) {
    insertBeforeFooter(home, {
      id: `op-pricing-${Date.now()}`,
      type: "pricing",
      variant: "simple",
      props: {
        title: "Packages & Pricing",
        subtitle: "Enter your verified KES prices in the Properties panel or Products & Services.",
        tiers: [
          { name: "Standard Package", price: "KES —", description: "Edit price and inclusions", features: ["Edit feature 1", "Edit feature 2"], cta: "Enquire Now" },
          { name: "Featured Package", price: "KES —", description: "Edit price and inclusions", features: ["Edit feature 1", "Edit feature 2", "Edit feature 3"], cta: "Book / Order", featured: true },
        ],
      },
    });
    changes.push("Added Pricing & Packages block (fill in your exact KES prices)");
  }

  if (/(add|show|include).{0,25}(faq|question)/.test(lower)) {
    insertBeforeFooter(home, {
      id: `op-faq-${Date.now()}`,
      type: "faq",
      variant: "accordion",
      props: {
        title: "Frequently Asked Questions",
        items: [
          { question: `Where is ${business.name} located?`, answer: business.location || "Add your exact location in business settings or edit this answer." },
          { question: "How can I place an order or booking?", answer: "Use the contact form or WhatsApp button on this page to reach our team directly." },
        ],
      },
    });
    changes.push("Added FAQ accordion section");
  }

  if (/(add|show|include).{0,25}(testimonial|review)/.test(lower)) {
    insertBeforeFooter(home, {
      id: `op-testimonials-${Date.now()}`,
      type: "testimonials",
      variant: "cards",
      props: {
        title: "Customer Reviews",
        subtitle: "Replace with verified customer feedback before publishing.",
        items: [{ name: "Customer Name", role: "Verified client", quote: `Add a real customer review for ${business.name}.` }],
      },
    });
    changes.push("Added Customer Reviews section (replace placeholder with real customer feedback)");
  }

  if (/(add|show|include).{0,25}(contact|reserv|book|enquiry|form)/.test(lower)) {
    insertBeforeFooter(home, {
      id: `op-contact-${Date.now()}`,
      type: "contact",
      variant: "form",
      props: {
        title: /reserv|table|book/.test(lower) ? "Reservations & Bookings" : "Get in Touch",
        subtitle: business.location ? `Visit us at ${business.location} or send a message below.` : "Send a message directly to our team.",
      },
    });
    changes.push("Added Contact / Reservation form section");
  }

  if (/(add|show|include).{0,25}(payment|m-?pesa|paybill|till|bank|checkout|card)/.test(lower)) {
    const items = buildPaymentItems(payment);
    insertBeforeFooter(home, {
      id: `op-payments-${Date.now()}`,
      type: "features",
      variant: "cards",
      props: {
        label: "Customer Payments",
        title: `How to Pay ${business.name}`,
        subtitle: payment?.instructions || (items.length > 0 ? "Verified payment options configured in Website Studio." : "Configure your M-Pesa / Bank / Paystack options in the Payments tab."),
        items: items.length > 0
          ? items
          : [{ icon: "Shield", title: "Configure Customer Payments", description: "Open the Payments tab in Website Studio to save your M-Pesa Till, Paybill, Pochi, or Bank details." }],
      },
    });
    changes.push(items.length > 0 ? `Added Customer Payments section (${items.length} saved method${items.length === 1 ? "" : "s"})` : "Added Customer Payments section placeholder");
  }

  // 3. Add a new page if asked
  const pageMatch = instruction.match(/add\s+(?:a\s+|an\s+)?([a-z0-9 &/-]{2,28})\s+page/i);
  if (pageMatch) {
    const rawName = pageMatch[1].trim();
    const title = rawName.replace(/\b\w/g, (c) => c.toUpperCase());
    const slug = `/${rawName.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "page"}`;
    if (!pages.some((p) => p.path === slug)) {
      const existingNav = home.blocks.find((b) => b.type === "navbar");
      const existingFooter = home.blocks.find((b) => b.type === "footer");
      const pageBlocks: BlockConfig[] = [
        ...(existingNav ? [{ ...JSON.parse(JSON.stringify(existingNav)), id: `op-nav-${Date.now()}` }] : []),
        {
          id: `op-hero-${Date.now()}`,
          type: "hero",
          variant: "minimal",
          props: {
            badge: business.name,
            headline: title,
            subheadline: `Edit this ${title.toLowerCase()} page for ${business.name}.`,
            primaryCta: "Contact Us",
            primaryCtaUrl: "/contact",
          },
        },
        ...(existingFooter ? [{ ...JSON.parse(JSON.stringify(existingFooter)), id: `op-footer-${Date.now()}` }] : []),
      ];
      pages.push({
        id: `page-${Date.now()}`,
        name: title,
        path: slug,
        blocks: pageBlocks,
        seo: { title: `${title} · ${business.name}`, description: `${title} at ${business.name}.` },
      });
      // Append link to navbar blocks across pages
      for (const p of pages) {
        for (const b of p.blocks) {
          if (b.type === "navbar" && Array.isArray(b.props.links) && !b.props.links.includes(title)) {
            b.props.links = [...(b.props.links as string[]), title].slice(0, 8);
          }
        }
      }
      changes.push(`Created new "${title}" page (${slug}) and linked it in navigation`);
    }
  }

  // 4. Reorder menu/features higher if requested
  if (/(put|move).{0,25}(menu|features|catalogue|services).{0,20}(first|top|higher)/.test(lower)) {
    const featIdx = home.blocks.findIndex((b) => b.type === "features" || b.type === "pricing");
    const heroIdx = home.blocks.findIndex((b) => b.type === "hero");
    if (featIdx > heroIdx + 1) {
      const [moved] = home.blocks.splice(featIdx, 1);
      home.blocks.splice(heroIdx >= 0 ? heroIdx + 1 : 0, 0, moved);
      changes.push("Moved menu / offerings right below the hero");
    }
  }

  next.blocks = home.blocks;

  const reply = changes.length > 0
    ? `Updated your Website Studio draft: ${changes.join("; ")}. Changes auto-save to your draft and never go live until you click Publish.`
    : "I did not detect a specific section, page, or theme edit in that message. Try asking to add a gallery, pricing, FAQ, payment section, a new page (e.g. 'Add an About page'), change the theme ('Make it lighter/warmer/darker'), or use 'Build full website from brief' to generate a fresh multi-page layout.";

  return {
    config: next,
    reply,
    changes,
    suggestions: [
      "Add a photo gallery",
      "Add customer payment details",
      "Add an About page",
      "Make it feel warmer",
      "Add an FAQ section",
    ],
  };
}

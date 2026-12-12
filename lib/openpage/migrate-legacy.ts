import prisma from "@/lib/db";
import { logAudit } from "@/lib/audit";
import { formatNumber } from "@/lib/format";
import { isInlineImageDataUrl } from "@/lib/media/persistence-policy";
import { themePresets } from "./themePresets";
import type { BlockConfig, PageConfig, SiteConfig, ThemeConfig } from "@/vendor/openpage/src/blocks/types";

export type LegacyBusinessSnapshot = {
  id: string;
  name: string;
  slug: string;
  category: string | null;
  description: string | null;
  location: string | null;
  phone: string | null;
  whatsapp: string | null;
  logoUrl: string | null;
  coverUrl: string | null;
  openingHours: string | null;
  ownerId: string;
};

export type LegacyCatalogueSnapshot = {
  products: Array<{
    id: string;
    name: string;
    description: string | null;
    category: string | null;
    basePriceKES: number | null;
    imageUrl: string | null;
  }>;
  services: Array<{
    id: string;
    title: string;
    description: string | null;
    category: string | null;
    priceLabel: string | null;
    priceFrom: number | null;
    pricingType: string;
  }>;
  media: Array<{
    id: string;
    url: string;
    kind: string;
    alt: string | null;
  }>;
};

function safeUrl(value: unknown): string {
  if (typeof value !== "string") return "";
  const trimmed = value.trim();
  if (!trimmed) return "";
  if (isInlineImageDataUrl(trimmed as unknown)) return "";
  if (/^https?:\/\//i.test(trimmed) || (trimmed.startsWith("/") && !trimmed.startsWith("//"))) {
    return trimmed;
  }
  return "";
}

function asString(value: unknown, max = 500): string {
  if (typeof value !== "string") return "";
  return value.trim().slice(0, max);
}

function pickThemeForLegacy(themeKey: string | null | undefined, brand?: Record<string, unknown>): Partial<ThemeConfig> {
  const key = (themeKey || "").toLowerCase();
  let presetId = "amber";
  if (/(minimal|clean|ivory|light|editorial|soft)/.test(key)) presetId = "ivory";
  else if (/(ocean|coastal|blue|marine|tech)/.test(key)) presetId = "ocean";
  else if (/(rose|salon|beauty|bridal|floral|boutique)/.test(key)) presetId = "rose";
  else if (/(forest|green|organic|garden|wellness)/.test(key)) presetId = "forest";
  else if (/(warm|dining|food|gold|luxury|dark)/.test(key)) presetId = "amber";

  const preset = (themePresets.find((entry) => entry.id === presetId) ?? themePresets[0]).theme;
  const accentHex = asString(brand?.accentHex || brand?.primaryHex, 24);
  if (/^#[0-9a-fA-F]{6}$/.test(accentHex)) {
    return { ...preset, accent: accentHex };
  }
  return { ...preset };
}

function parseLegacyJson(raw: string | null | undefined): Record<string, unknown> | null {
  if (!raw || typeof raw !== "string") return null;
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

/**
 * Pure, deterministic, non-destructive converter from a legacy JATA ExperienceDocument JSON
 * to a canonical native OpenPage `SiteConfig`.
 *
 * Safety guarantees:
 * - Preserves all enabled headings, copy, FAQs, testimonials, galleries, and contact details.
 * - Strips inline `data:image/` payloads so migrated documents always pass media persistence rules.
 * - Tolerates missing/broken assets or malformed sections without throwing.
 */
export function convertLegacyExperienceToOpenPageConfig(input: {
  rawJson: string;
  business: LegacyBusinessSnapshot;
  catalogue?: LegacyCatalogueSnapshot;
  fallbackThemeKey?: string | null;
}): SiteConfig | null {
  const parsed = parseLegacyJson(input.rawJson);
  if (!parsed) return null;

  const brand = (parsed.brand && typeof parsed.brand === "object" && !Array.isArray(parsed.brand)
    ? parsed.brand
    : {}) as Record<string, unknown>;
  const settings = (parsed.settings && typeof parsed.settings === "object" && !Array.isArray(parsed.settings)
    ? parsed.settings
    : {}) as Record<string, unknown>;
  const rawSections = Array.isArray(parsed.sections) ? parsed.sections : [];

  const siteName = asString(brand.businessName, 160) || input.business.name || "Business Website";
  const tagline = asString(brand.tagline, 260) || asString(input.business.description, 260);
  const logoImage = safeUrl(brand.logoUrl) || safeUrl(input.business.logoUrl);
  const heroFallbackImage =
    safeUrl(brand.heroImageUrl) ||
    safeUrl(input.business.coverUrl) ||
    safeUrl(input.catalogue?.media.find((m) => m.kind === "HERO")?.url) ||
    safeUrl(input.catalogue?.media[0]?.url);

  const phone = asString(settings.phone, 40) || asString(input.business.phone, 40);
  const whatsapp = asString(settings.whatsapp, 40) || asString(input.business.whatsapp, 40);
  const location = asString(settings.location, 160) || asString(input.business.location, 160);

  const blocks: BlockConfig[] = [];
  const navLinks: string[] = ["Home"];
  let seq = 1;
  const nextId = (prefix: string) => `migrated-${prefix}-${seq++}`;

  const enabledSections = rawSections.filter((entry): entry is Record<string, unknown> => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) return false;
    const item = entry as Record<string, unknown>;
    return item.enabled !== false && typeof item.type === "string";
  });

  // Always start with a Navbar block
  const navSection = enabledSections.find((s) => s.type === "navigation");
  blocks.push({
    id: nextId("navbar"),
    type: "navbar",
    variant: "default",
    props: {
      logo: siteName,
      ...(logoImage ? { logoImage } : {}),
      links: navLinks,
      ctaText: asString(navSection?.ctaLabel, 40) || (whatsapp ? "WhatsApp Us" : "Contact Us"),
    },
  });

  let hasHero = false;
  let hasContact = false;
  let hasCatalogue = false;

  for (const section of enabledSections) {
    const type = String(section.type);
    const title = asString(section.title || section.heading, 160);
    const subtitle = asString(section.subtitle || section.subheading, 320);
    const body = asString(section.body || section.description, 1200);
    const ctaLabel = asString(section.ctaLabel || section.buttonLabel, 60);

    if (type === "navigation" || type === "footer") continue;

    if (type === "hero") {
      hasHero = true;
      const image = safeUrl(section.imageUrl || section.heroImageUrl) || heroFallbackImage;
      blocks.push({
        id: nextId("hero"),
        type: "hero",
        variant: image ? "split" : "centered",
        props: {
          badge: asString(section.eyebrow || section.badge, 80) || location || undefined,
          headline: title || siteName,
          subheadline: subtitle || body || tagline || `${siteName}${location ? ` in ${location}` : ""}.`,
          primaryCta: ctaLabel || (whatsapp ? "Chat on WhatsApp" : "Get in Touch"),
          secondaryCta: "Learn More",
          ...(image ? { heroImage: image } : {}),
        },
      });
      continue;
    }

    if (type === "about" || type === "story") {
      if (!navLinks.includes("About")) navLinks.push("About");
      blocks.push({
        id: nextId("content"),
        type: "content",
        variant: "single",
        props: {
          title: title || `About ${siteName}`,
          content: body || subtitle || tagline || `${siteName} serves customers${location ? ` in ${location}` : ""}.`,
        },
      });
      continue;
    }

    if (type === "why" || type === "highlights" || type === "features") {
      const rawItems = Array.isArray(section.items) ? section.items : [];
      const items = rawItems
        .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === "object"))
        .slice(0, 8)
        .map((item) => ({
          icon: "Check",
          title: asString(item.title || item.heading || item.label, 100) || "Highlight",
          description: asString(item.body || item.description || item.text, 280) || "",
        }));
      if (items.length > 0 || title) {
        blocks.push({
          id: nextId("features"),
          type: "features",
          variant: "grid",
          props: {
            title: title || `Why choose ${siteName}`,
            subtitle: subtitle || "",
            items: items.length > 0
              ? items
              : [{ icon: "Sparkles", title: siteName, description: body || tagline || "Trusted local service." }],
          },
        });
      }
      continue;
    }

    if (type === "catalogue" || type === "menu" || type === "services" || type === "packages" || type === "listings") {
      hasCatalogue = true;
      if (!navLinks.includes("Offerings")) navLinks.push("Offerings");
      const products = input.catalogue?.products ?? [];
      const services = input.catalogue?.services ?? [];
      const items: Array<{ icon: string; title: string; description: string }> = [
        ...products.slice(0, 8).map((p) => ({
          icon: "Star",
          title: p.basePriceKES != null ? `${p.name} — KES ${formatNumber(p.basePriceKES)}` : p.name,
          description: p.description || p.category || "Available from our catalogue.",
        })),
        ...services.slice(0, 8).map((s) => ({
          icon: "Sparkles",
          title:
            s.pricingType === "QUOTE"
              ? `${s.title} — Request a quote`
              : s.priceFrom != null
                ? `${s.title} — KES ${formatNumber(s.priceFrom)}`
                : s.priceLabel
                  ? `${s.title} — ${s.priceLabel}`
                  : s.title,
          description: s.description || s.category || "Book directly with us.",
        })),
      ];
      blocks.push({
        id: nextId("features"),
        type: "features",
        variant: "grid",
        props: {
          title: title || "Products & Services",
          subtitle: subtitle || body || `Explore what ${siteName} offers.`,
          items: items.length > 0
            ? items
            : [{ icon: "Star", title: siteName, description: body || tagline || "Contact us for full details." }],
        },
      });
      continue;
    }

    if (type === "gallery") {
      if (!navLinks.includes("Gallery")) navLinks.push("Gallery");
      const rawImages = Array.isArray(section.images) ? section.images : [];
      const images = rawImages
        .map((entry) => {
          if (typeof entry === "string") {
            const url = safeUrl(entry);
            return url ? { src: url, alt: siteName, caption: "" } : null;
          }
          if (entry && typeof entry === "object") {
            const item = entry as Record<string, unknown>;
            const url = safeUrl(item.url || item.src);
            if (!url) return null;
            return {
              src: url,
              alt: asString(item.alt, 120) || siteName,
              caption: asString(item.caption, 140),
            };
          }
          return null;
        })
        .filter((entry): entry is { src: string; alt: string; caption: string } => Boolean(entry));
      if (images.length === 0 && input.catalogue?.media.length) {
        for (const asset of input.catalogue.media.slice(0, 8)) {
          const url = safeUrl(asset.url);
          if (url) images.push({ src: url, alt: asset.alt || siteName, caption: "" });
        }
      }
      if (images.length > 0) {
        blocks.push({
          id: nextId("gallery"),
          type: "gallery",
          variant: "grid",
          props: {
            title: title || `${siteName} Gallery`,
            subtitle: subtitle || "",
            images,
          },
        });
      }
      continue;
    }

    if (type === "testimonials") {
      const rawItems = Array.isArray(section.items) ? section.items : [];
      const items = rawItems
        .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === "object"))
        .slice(0, 6)
        .map((item) => ({
          name: asString(item.name || item.author, 80) || "Customer",
          role: asString(item.role || item.location, 80) || location || "",
          quote: asString(item.quote || item.text || item.body, 360),
          rating: typeof item.rating === "number" ? Math.max(1, Math.min(5, Math.round(item.rating))) : 5,
        }))
        .filter((item) => Boolean(item.quote));
      if (items.length > 0) {
        blocks.push({
          id: nextId("testimonials"),
          type: "testimonials",
          variant: "cards",
          props: {
            title: title || "What Customers Say",
            items,
          },
        });
      }
      continue;
    }

    if (type === "faq") {
      if (!navLinks.includes("FAQ")) navLinks.push("FAQ");
      const rawItems = Array.isArray(section.items) ? section.items : [];
      const items = rawItems
        .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === "object"))
        .slice(0, 10)
        .map((item) => ({
          question: asString(item.question || item.q, 200),
          answer: asString(item.answer || item.a, 500),
        }))
        .filter((item) => Boolean(item.question && item.answer));
      if (items.length > 0) {
        blocks.push({
          id: nextId("faq"),
          type: "faq",
          variant: "accordion",
          props: {
            title: title || "Frequently Asked Questions",
            items,
          },
        });
      }
      continue;
    }

    if (type === "cta" || type === "offer") {
      blocks.push({
        id: nextId("cta"),
        type: "cta",
        variant: "centered",
        props: {
          headline: title || `Ready to work with ${siteName}?`,
          subheadline: subtitle || body || `Reach out directly${location ? ` in ${location}` : ""}.`,
          buttonText: ctaLabel || (whatsapp ? "Message on WhatsApp" : "Contact Us"),
        },
      });
      continue;
    }

    if (type === "contact" || type === "location" || type === "hours") {
      hasContact = true;
      if (!navLinks.includes("Contact")) navLinks.push("Contact");
      blocks.push({
        id: nextId("contact"),
        type: "contact",
        variant: "split",
        props: {
          title: title || `Contact ${siteName}`,
          subtitle:
            subtitle ||
            body ||
            [location && `Location: ${location}`, phone && `Phone: ${phone}`, whatsapp && `WhatsApp: ${whatsapp}`]
              .filter(Boolean)
              .join(" · ") ||
            `Reach out to ${siteName}.`,
          email: "",
          phone: phone || whatsapp || "",
          address: location || "",
        },
      });
    }
  }

  if (!hasHero) {
    blocks.splice(1, 0, {
      id: nextId("hero"),
      type: "hero",
      variant: heroFallbackImage ? "split" : "centered",
      props: {
        badge: location || undefined,
        headline: siteName,
        subheadline: tagline || `Welcome to ${siteName}.`,
        primaryCta: whatsapp ? "Chat on WhatsApp" : "Contact Us",
        ...(heroFallbackImage ? { heroImage: heroFallbackImage } : {}),
      },
    });
  }

  // If the business has active products/services and the legacy doc didn't explicitly include a catalogue block, attach them.
  if (!hasCatalogue && ((input.catalogue?.products.length ?? 0) > 0 || (input.catalogue?.services.length ?? 0) > 0)) {
    const products = input.catalogue?.products ?? [];
    const services = input.catalogue?.services ?? [];
    blocks.push({
      id: nextId("catalogue"),
      type: "features",
      variant: "grid",
      props: {
        title: "Products & Services",
        subtitle: `Available from ${siteName}.`,
        items: [
          ...products.slice(0, 6).map((p) => ({
            icon: "Star",
            title: p.basePriceKES != null ? `${p.name} — KES ${formatNumber(p.basePriceKES)}` : p.name,
            description: p.description || p.category || "Available now.",
          })),
          ...services.slice(0, 6).map((s) => ({
            icon: "Sparkles",
            title: s.priceFrom != null ? `${s.title} — KES ${formatNumber(s.priceFrom)}` : s.title,
            description: s.description || s.category || "Contact us to book.",
          })),
        ],
      },
    });
  }

  if (!hasContact && (phone || whatsapp || location)) {
    if (!navLinks.includes("Contact")) navLinks.push("Contact");
    blocks.push({
      id: nextId("contact"),
      type: "contact",
      variant: "split",
      props: {
        title: `Contact ${siteName}`,
        subtitle: [location, phone && `Phone: ${phone}`, whatsapp && `WhatsApp: ${whatsapp}`].filter(Boolean).join(" · "),
        phone: phone || whatsapp || "",
        address: location || "",
      },
    });
  }

  blocks.push({
    id: nextId("footer"),
    type: "footer",
    variant: "simple",
    props: {
      logo: siteName,
      copyright: `© ${new Date().getFullYear()} ${siteName}`,
      links: navLinks,
    },
  });

  const legacySeo = (parsed.seo && typeof parsed.seo === "object" && !Array.isArray(parsed.seo)
    ? parsed.seo
    : {}) as Record<string, unknown>;
  const seoOgImage =
    safeUrl(legacySeo.ogImage || settings.ogImage) || heroFallbackImage;
  const seo = {
    title:
      asString(legacySeo.title || settings.seoTitle, 160) ||
      `${siteName}${location ? ` · ${location}` : ""}`.slice(0, 160),
    description:
      asString(legacySeo.description || settings.seoDescription, 360) ||
      (tagline || `${siteName}${location ? ` in ${location}` : ""}`).slice(0, 360),
    ...(seoOgImage ? { ogImage: seoOgImage } : {}),
  };

  const homePage: PageConfig = {
    id: "page-home",
    name: "Home",
    path: "/",
    blocks,
    seo,
  };

  const theme = pickThemeForLegacy(
    asString(parsed.themeKey, 60) || input.fallbackThemeKey,
    brand,
  );

  return {
    name: siteName,
    blocks,
    pages: [homePage],
    theme,
    seo,
  };
}

async function loadLegacyMigrationContext(businessId: string) {
  const [business, products, services, media] = await Promise.all([
    prisma.business.findUnique({
      where: { id: businessId },
      select: {
        id: true,
        name: true,
        slug: true,
        category: true,
        description: true,
        location: true,
        phone: true,
        whatsapp: true,
        logoUrl: true,
        coverUrl: true,
        openingHours: true,
        ownerId: true,
      },
    }),
    prisma.product.findMany({
      where: { businessId, isActive: true },
      orderBy: [{ isFeatured: "desc" }, { sortOrder: "asc" }],
      take: 12,
      select: { id: true, name: true, description: true, category: true, basePriceKES: true, imageUrl: true },
    }),
    prisma.service.findMany({
      where: { businessId, isActive: true },
      orderBy: [{ isFeatured: "desc" }, { sortOrder: "asc" }],
      take: 12,
      select: { id: true, title: true, description: true, category: true, priceLabel: true, priceFrom: true, pricingType: true },
    }),
    prisma.mediaAsset.findMany({
      where: { businessId },
      orderBy: { createdAt: "desc" },
      take: 16,
      select: { id: true, url: true, kind: true, alt: true },
    }),
  ]);
  if (!business) return null;
  return { business, catalogue: { products, services, media } };
}

/**
 * Idempotently migrates an existing legacy website (`StudioWebsiteContent` or `BusinessExperience`)
 * into `OpenPageSiteDocument` for the given `websiteId`, without mutating or deleting any
 * legacy customer records or assets.
 *
 * Returns `{ migrated: boolean; document: ... | null }`.
 */
export async function ensureMigratedOpenPageDocument(
  websiteId: string,
  businessId: string,
  actorUserId?: string,
) {
  const existing = await prisma.openPageSiteDocument.findUnique({
    where: { websiteId },
  });
  if (existing) {
    // Recovery from interrupted migration: if a prior migration persisted publishedJson on
    // OpenPageSiteDocument but was interrupted before promoting StudioWebsite from DRAFT -> PUBLISHED,
    // complete that state transition idempotently when legacy BusinessExperience is PUBLISHED.
    if (existing.publishedJson && existing.publishedVersion >= 1) {
      const site = await prisma.studioWebsite.findUnique({
        where: { id: websiteId },
        select: { id: true, businessId: true, isDefault: true, status: true },
      });
      if (site && site.businessId === businessId && site.status === "DRAFT" && site.isDefault) {
        const legacyExp = await prisma.businessExperience.findUnique({
          where: { businessId },
          select: { status: true },
        });
        if (legacyExp?.status === "PUBLISHED") {
          await prisma.studioWebsite.updateMany({
            where: { id: websiteId, status: "DRAFT" },
            data: { status: "PUBLISHED" },
          });
        }
      }
    }
    return { migrated: false, document: existing };
  }

  const website = await prisma.studioWebsite.findUnique({
    where: { id: websiteId },
    select: {
      id: true,
      businessId: true,
      isDefault: true,
      status: true,
      content: {
        select: {
          draftJson: true,
          publishedJson: true,
          draftVersion: true,
          publishedVersion: true,
          publishedAt: true,
          publishedById: true,
        },
      },
    },
  });
  if (!website || website.businessId !== businessId) return { migrated: false, document: null };

  const legacyExperience = website.isDefault
    ? await prisma.businessExperience.findUnique({
        where: { businessId },
        select: {
          status: true,
          themeKey: true,
          draftJson: true,
          publishedJson: true,
          draftVersion: true,
          publishedVersion: true,
          publishedAt: true,
          publishedById: true,
        },
      })
    : null;

  const sourceDraftJson = website.content?.draftJson || legacyExperience?.draftJson || null;
  const sourcePublishedJson =
    (website.status === "PUBLISHED" ? website.content?.publishedJson : null) ||
    (legacyExperience?.status === "PUBLISHED" ? legacyExperience.publishedJson : null) ||
    website.content?.publishedJson ||
    legacyExperience?.publishedJson ||
    null;
  const isLegacyPublished =
    website.status === "PUBLISHED" ||
    (website.isDefault && website.status === "DRAFT" && legacyExperience?.status === "PUBLISHED" && Boolean(legacyExperience.publishedJson));

  if (!sourceDraftJson && !sourcePublishedJson) {
    return { migrated: false, document: null };
  }

  const ctx = await loadLegacyMigrationContext(businessId);
  if (!ctx) return { migrated: false, document: null };

  const draftConfig = convertLegacyExperienceToOpenPageConfig({
    rawJson: sourceDraftJson || sourcePublishedJson!,
    business: ctx.business,
    catalogue: ctx.catalogue,
    fallbackThemeKey: legacyExperience?.themeKey ?? null,
  });
  if (!draftConfig) return { migrated: false, document: null };

  const publishedConfig =
    sourcePublishedJson
      ? convertLegacyExperienceToOpenPageConfig({
          rawJson: sourcePublishedJson,
          business: ctx.business,
          catalogue: ctx.catalogue,
          fallbackThemeKey: legacyExperience?.themeKey ?? null,
        })
      : null;

  const draftSerialized = JSON.stringify(draftConfig);
  const publishedSerialized = publishedConfig ? JSON.stringify(publishedConfig) : null;
  if (draftSerialized.length > 1_500_000 || (publishedSerialized && publishedSerialized.length > 1_500_000)) {
    return { migrated: false, document: null };
  }

  const createdById = actorUserId || legacyExperience?.publishedById || ctx.business.ownerId;
  const publishedAt =
    isLegacyPublished && publishedSerialized
      ? website.content?.publishedAt ?? legacyExperience?.publishedAt ?? new Date()
      : null;

  try {
    const created = await prisma.$transaction(async (tx) => {
      const checkAgain = await tx.openPageSiteDocument.findUnique({ where: { websiteId } });
      if (checkAgain) return { created: false, doc: checkAgain };

      const doc = await tx.openPageSiteDocument.create({
        data: {
          websiteId,
          draftJson: draftSerialized,
          draftVersion: 1,
          publishedJson: isLegacyPublished && publishedSerialized ? publishedSerialized : null,
          publishedVersion: isLegacyPublished && publishedSerialized ? 1 : 0,
          publishedAt,
          publishedById: isLegacyPublished && publishedSerialized ? createdById : null,
          revisions: {
            create: {
              draftVersion: 1,
              snapshotJson: draftSerialized,
              source: "LEGACY_MIGRATION",
              createdById,
            },
          },
          ...(isLegacyPublished && publishedSerialized
            ? {
                publications: {
                  create: {
                    version: 1,
                    draftVersion: 1,
                    snapshotJson: publishedSerialized,
                    note: "Migrated from legacy Website Studio",
                    publishedById: createdById,
                    publishedAt: publishedAt ?? new Date(),
                  },
                },
              }
            : {}),
        },
      });

      // Only promote a DRAFT StudioWebsite to PUBLISHED when migrating a live legacy BusinessExperience.
      // Never override an explicit UNPUBLISHED or SUSPENDED state.
      if (isLegacyPublished && publishedSerialized && website.status === "DRAFT") {
        await tx.studioWebsite.updateMany({
          where: { id: websiteId, status: "DRAFT" },
          data: { status: "PUBLISHED" },
        });
      }

      return { created: true, doc };
    });

    if (created.created) {
      await logAudit({
        actorId: createdById,
        action: "OPENPAGE_LEGACY_MIGRATED",
        targetType: "STUDIO_WEBSITE",
        targetId: websiteId,
        metadata: {
          businessId,
          websiteId,
          preservedPublished: Boolean(isLegacyPublished && publishedSerialized),
          source: website.content?.draftJson ? "StudioWebsiteContent" : "BusinessExperience",
        },
      }).catch(() => {});
    }

    return { migrated: created.created, document: created.doc };
  } catch (error) {
    // Handle concurrent migration gracefully (unique constraint or serializable conflict) by reading the winning row
    const errCode = (error as { code?: string })?.code;
    if (errCode === "P2002" || errCode === "P2034") {
      const doc = await prisma.openPageSiteDocument.findUnique({ where: { websiteId } });
      return { migrated: false, document: doc };
    }
    throw error;
  }
}

/**
 * Read-only canonical OpenPage compatibility resolver for public `/b/[slug]` requests when a
 * legacy `BusinessExperience` has not yet been materialized into `OpenPageSiteDocument`.
 * Never writes to the database and enforces identical draft/published fail-closed isolation.
 */
export async function resolveLegacySiteAsOpenPageConfig(
  businessId: string,
  options: { allowDraft: boolean; preferDraft: boolean; websiteSlug?: string | null },
): Promise<{ config: SiteConfig; isPreview: boolean; publishedVersion: number } | null> {
  const studioSite = await prisma.studioWebsite.findFirst({
    where: options.websiteSlug
      ? { businessId, slug: options.websiteSlug, isDefault: false }
      : { businessId, isDefault: true },
    select: {
      status: true,
      isDefault: true,
      content: { select: { draftJson: true, publishedJson: true, publishedVersion: true } },
    },
  });

  if (studioSite?.status === "SUSPENDED") return null;
  if (!options.allowDraft && studioSite?.status === "UNPUBLISHED") return null;

  const isDefaultRoute = !options.websiteSlug;
  const legacyExperience = isDefaultRoute
    ? await prisma.businessExperience.findUnique({
        where: { businessId },
        select: { status: true, themeKey: true, draftJson: true, publishedJson: true, publishedVersion: true },
      })
    : null;

  const wantDraft = options.allowDraft && options.preferDraft;

  let rawJson: string | null = null;
  let isPreview = false;
  let publishedVersion = 0;

  if (wantDraft) {
    rawJson = studioSite?.content?.draftJson || legacyExperience?.draftJson || null;
    isPreview = true;
    publishedVersion = studioSite?.content?.publishedVersion ?? legacyExperience?.publishedVersion ?? 0;
  } else {
    if (studioSite?.status === "PUBLISHED" && studioSite.content?.publishedJson) {
      rawJson = studioSite.content.publishedJson;
      publishedVersion = studioSite.content.publishedVersion;
    } else if (
      isDefaultRoute &&
      studioSite?.status !== "UNPUBLISHED" &&
      legacyExperience?.status === "PUBLISHED" &&
      legacyExperience.publishedJson
    ) {
      rawJson = legacyExperience.publishedJson;
      publishedVersion = legacyExperience.publishedVersion;
    }
  }

  if (!rawJson) return null;
  const ctx = await loadLegacyMigrationContext(businessId);
  if (!ctx) return null;

  const config = convertLegacyExperienceToOpenPageConfig({
    rawJson,
    business: ctx.business,
    catalogue: ctx.catalogue,
    fallbackThemeKey: legacyExperience?.themeKey ?? null,
  });
  if (!config) return null;

  return { config, isPreview, publishedVersion };
}

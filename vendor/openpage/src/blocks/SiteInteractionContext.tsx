"use client";

import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useState,
  type MouseEvent,
  type ReactNode,
} from "react";
import type { BlockConfig, BlockType, PageConfig, SiteConfig } from "./types";

export type SiteInteractionMode = "editor" | "preview" | "public";
export type SiteSurfaceMode = "showcase" | "business" | "editor";

export interface ResolvedSiteTarget {
  href: string;
  external: boolean;
  isCurrentPage: boolean;
  anchorId?: string;
  pageId?: string;
}

export interface SiteInteractionContextValue {
  mode: SiteInteractionMode;
  siteMode: SiteSurfaceMode;
  interactive: boolean;
  preview: boolean;
  businessSlug?: string;
  pages: PageConfig[];
  currentPagePath: string;
  blocks: BlockConfig[];
  selectedInquiryTopic: string;
  setSelectedInquiryTopic: (topic: string) => void;
  resolveHomeHref: () => string;
  resolveLinkTarget: (label: string, explicitUrl?: string) => ResolvedSiteTarget;
  resolveActionTarget: (
    label: string,
    kind?: "primary" | "secondary" | "cta" | "pricing",
    explicitUrl?: string,
  ) => ResolvedSiteTarget;
  handleTargetClick: (
    event: MouseEvent<HTMLElement>,
    target: ResolvedSiteTarget,
    options?: { topic?: string; focusForm?: boolean },
  ) => void;
}

export function normalizeSitePath(path: string): string {
  const trimmed = path.trim();
  if (!trimmed || trimmed === "/") return "/";
  return `/${trimmed.split("/").filter(Boolean).join("/")}`;
}

export function safeHref(value: unknown): string {
  if (typeof value !== "string") return "";
  const trimmed = value.trim().slice(0, 2048);
  if (!trimmed || trimmed.includes("\\") || trimmed.startsWith("//")) return "";
  if (trimmed.startsWith("#")) {
    const cleanHash = trimmed.slice(1).replace(/[^a-zA-Z0-9_-]/g, "");
    return cleanHash ? `#${cleanHash}` : "";
  }
  if (trimmed.startsWith("/")) return trimmed;
  if (/^https?:\/\//i.test(trimmed)) {
    try {
      const parsed = new URL(trimmed);
      return parsed.username || parsed.password ? "" : trimmed;
    } catch {
      return "";
    }
  }
  if (/^(mailto|tel):/i.test(trimmed)) {
    return /^[\w.+-]+:[^\s<>"]+$/i.test(trimmed) ? trimmed : "";
  }
  return "";
}

export function blockAnchorId(block: BlockConfig, index: number): string {
  const raw = typeof block.id === "string" ? block.id.trim() : "";
  const cleaned = raw.replace(/[^a-zA-Z0-9_-]/g, "-").replace(/^-+|-+$/g, "");
  if (cleaned && /^[a-zA-Z]/.test(cleaned)) return cleaned;
  if (cleaned) return `section-${cleaned}`;
  return `section-${block.type}-${index}`;
}

function normalizeLabel(value: string): string {
  return value
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function tokenize(value: string): string[] {
  return normalizeLabel(value)
    .split(" ")
    .filter((token) => token.length > 1 && !["and", "the", "our", "your", "with", "for"].includes(token));
}

const BLOCK_SYNONYMS: Partial<Record<BlockType, string[]>> = {
  hero: ["home", "top", "hero", "overview", "welcome"],
  features: [
    "features",
    "feature",
    "services",
    "service",
    "menu",
    "catalogue",
    "catalog",
    "products",
    "product",
    "what we do",
    "why",
    "why us",
    "coverage",
    "hours",
    "steps",
    "solutions",
    "offerings",
  ],
  pricing: ["pricing", "price", "prices", "plans", "plan", "packages", "package", "tiers", "rates", "menu"],
  content: ["about", "about us", "story", "info", "articles", "topics", "insights", "blog", "details"],
  testimonials: ["testimonials", "testimonial", "reviews", "review", "feedback", "clients", "stories"],
  faq: ["faq", "faqs", "questions", "question", "help", "support"],
  contact: [
    "contact",
    "contact us",
    "get in touch",
    "quote",
    "request quote",
    "request a quote",
    "get a quote",
    "enquiry",
    "enquire",
    "inquiry",
    "book",
    "book now",
    "book a table",
    "book a visit",
    "reservations",
    "reservation",
    "location",
    "find us",
    "visit",
    "hire me",
    "talk to us",
    "message",
    "order",
  ],
  gallery: ["gallery", "work", "our work", "portfolio", "projects", "photos", "kitchen"],
  team: ["team", "people", "staff"],
  stats: ["stats", "numbers", "impact", "results"],
  newsletter: ["newsletter", "subscribe", "updates"],
  cta: ["get started", "start", "start building", "start free", "start free trial", "try"],
};

function blockTextFields(block: BlockConfig): string[] {
  const props = block.props ?? {};
  const candidates = [props.title, props.label, props.headline, props.subtitle];
  return candidates.filter((v): v is string => typeof v === "string" && v.trim().length > 0);
}

function scoreBlockMatch(label: string, block: BlockConfig): number {
  if (block.type === "navbar" || block.type === "footer" || block.type === "divider") return 0;
  const norm = normalizeLabel(label);
  if (!norm) return 0;
  const tokens = tokenize(label);

  // Hero blocks contain the business name (e.g. "Biz Technical Services"), which must not hijack
  // section links like "Services" or "Contact". Only match hero on explicit top/home/hero labels.
  if (block.type === "hero") {
    const heroSynonyms = BLOCK_SYNONYMS.hero ?? [];
    if (heroSynonyms.includes(norm)) return 90;
    return 0;
  }

  let score = 0;

  for (const field of blockTextFields(block)) {
    const fieldNorm = normalizeLabel(field);
    if (!fieldNorm) continue;
    if (fieldNorm === norm) score = Math.max(score, 100);
    else if (fieldNorm.includes(norm) || norm.includes(fieldNorm)) score = Math.max(score, 85);
    else {
      const fieldTokens = tokenize(field);
      const overlap = tokens.filter((t) => fieldTokens.includes(t)).length;
      if (overlap > 0) score = Math.max(score, 45 + overlap * 15);
    }
  }

  // Distinguish multiple contact blocks (e.g., "Find us" vs "Get in touch")
  if (block.type === "contact") {
    const titleNorm = normalizeLabel(String(block.props?.title || ""));
    if ((norm.includes("location") || norm.includes("find us") || norm.includes("visit")) && /find|location|visit|address/.test(titleNorm)) {
      score = Math.max(score, 95);
    }
    if ((norm.includes("contact") || norm.includes("quote") || norm.includes("enquir") || norm.includes("book")) && /touch|contact|enquir|quote|message/.test(titleNorm)) {
      score = Math.max(score, 92);
    }
  }

  const synonyms = BLOCK_SYNONYMS[block.type] ?? [];
  for (const syn of synonyms) {
    if (norm === syn) score = Math.max(score, 75);
    else if (norm.includes(syn) || syn.includes(norm)) score = Math.max(score, 55);
    else {
      const synTokens = tokenize(syn);
      const overlap = tokens.filter((t) => synTokens.includes(t)).length;
      if (overlap > 0) score = Math.max(score, 35 + overlap * 12);
    }
  }

  return score;
}

function findBestBlock(label: string, blocks: BlockConfig[]): { block: BlockConfig; anchorId: string; score: number } | null {
  let best: { block: BlockConfig; anchorId: string; score: number } | null = null;
  for (let i = 0; i < blocks.length; i += 1) {
    const block = blocks[i];
    const score = scoreBlockMatch(label, block);
    if (score > (best?.score ?? 0)) {
      best = { block, anchorId: blockAnchorId(block, i), score };
    }
  }
  return best && best.score >= 35 ? best : null;
}

function findBestPage(label: string, pages: PageConfig[]): { page: PageConfig; score: number } | null {
  const norm = normalizeLabel(label);
  if (!norm || pages.length === 0) return null;
  const tokens = tokenize(label);
  let best: { page: PageConfig; score: number } | null = null;

  for (const page of pages) {
    const nameNorm = normalizeLabel(page.name);
    const pathSlug = normalizeLabel(page.path.replace(/^\/+/, ""));
    let score = 0;

    if (norm === nameNorm || (pathSlug && norm === pathSlug) || (page.path === "/" && (norm === "home" || norm === "overview"))) {
      score = 100;
    } else if (nameNorm && (nameNorm.includes(norm) || norm.includes(nameNorm))) {
      score = 80;
    } else if (pathSlug && (norm.includes(pathSlug) || pathSlug.includes(norm))) {
      score = 72;
    } else {
      const pageTokens = [...tokenize(page.name), ...tokenize(pathSlug)];
      const overlap = tokens.filter((t) => pageTokens.includes(t)).length;
      if (overlap > 0) score = 45 + overlap * 15;
    }

    if (score > (best?.score ?? 0)) {
      best = { page, score };
    }
  }

  return best && best.score >= 45 ? best : null;
}

function findFallbackBlockByTypes(
  blocks: BlockConfig[],
  types: BlockType[],
): { block: BlockConfig; anchorId: string } | null {
  for (const type of types) {
    // For contact blocks, prefer the last one if an earlier one is "Find us" / location
    const matches = blocks
      .map((block, index) => ({ block, index }))
      .filter((entry) => entry.block.type === type);
    if (matches.length > 0) {
      const chosen = type === "contact" ? matches[matches.length - 1] : matches[0];
      return { block: chosen.block, anchorId: blockAnchorId(chosen.block, chosen.index) };
    }
  }
  return null;
}

function buildPublicPageHref(basePath: string, targetPath: string, preview: boolean, hash?: string): string {
  const clean = normalizeSitePath(targetPath);
  const trimmedBase = basePath.replace(/\/+$/, "");
  const joined = clean === "/" ? (trimmedBase || "/") : `${trimmedBase}${clean}`;
  const query = preview ? "?preview=draft" : "";
  const fragment = hash ? `#${hash.replace(/^#/, "")}` : "";
  return `${joined}${query}${fragment}`;
}

function scrollToAnchor(anchorId: string, focusForm = false) {
  if (typeof document === "undefined") return;
  const el = document.getElementById(anchorId);
  if (el) {
    el.scrollIntoView({ behavior: "smooth", block: "start" });
    if (typeof window !== "undefined" && window.history?.replaceState) {
      try {
        window.history.replaceState(null, "", `#${anchorId}`);
      } catch {
        // Ignore restricted history API contexts
      }
    }
    if (focusForm) {
      const field = el.querySelector<HTMLElement>("input, textarea, select");
      if (field) {
        try {
          field.focus({ preventScroll: true });
        } catch {
          field.focus();
        }
      }
    }
  } else if (typeof window !== "undefined") {
    window.scrollTo({ top: 0, behavior: "smooth" });
  }
}

const DEFAULT_CONTEXT: SiteInteractionContextValue = {
  mode: "editor",
  siteMode: "editor",
  interactive: false,
  preview: false,
  pages: [],
  currentPagePath: "/",
  blocks: [],
  selectedInquiryTopic: "",
  setSelectedInquiryTopic: () => {},
  resolveHomeHref: () => "#",
  resolveLinkTarget: () => ({ href: "#", external: false, isCurrentPage: false }),
  resolveActionTarget: () => ({ href: "#", external: false, isCurrentPage: false }),
  handleTargetClick: (event) => {
    event.preventDefault();
  },
};

const SiteInteractionContext = createContext<SiteInteractionContextValue>(DEFAULT_CONTEXT);

export function SiteInteractionProvider({
  mode = "public",
  siteMode = "business",
  config,
  pagePath = "/",
  basePath = "",
  preview = false,
  businessSlug,
  onSelectPage,
  children,
}: {
  mode?: SiteInteractionMode;
  siteMode?: SiteSurfaceMode;
  config: SiteConfig;
  pagePath?: string;
  basePath?: string;
  preview?: boolean;
  businessSlug?: string;
  onSelectPage?: (pageId: string) => void;
  children: ReactNode;
}) {
  const [selectedInquiryTopic, setSelectedInquiryTopic] = useState("");
  const interactive = mode !== "editor";
  const pages = useMemo(() => config.pages ?? [], [config.pages]);
  const normalizedCurrent = normalizeSitePath(pagePath);
  const currentPage = useMemo(
    () => pages.find((item) => normalizeSitePath(item.path) === normalizedCurrent),
    [pages, normalizedCurrent],
  );
  const blocks = useMemo(
    () => currentPage?.blocks ?? (pages.length === 0 && normalizedCurrent === "/" ? config.blocks : []),
    [currentPage, pages.length, normalizedCurrent, config.blocks],
  );
  const trimmedBase = basePath.replace(/\/+$/, "");

  const resolveHomeHref = useCallback(() => {
    if (mode === "editor") return "#";
    if (mode === "preview") return "#top";
    return buildPublicPageHref(trimmedBase, "/", preview);
  }, [mode, trimmedBase, preview]);

  const resolveExplicitTarget = useCallback(
    (explicitUrl: string): ResolvedSiteTarget | null => {
      const safe = safeHref(explicitUrl);
      if (!safe) return null;
      if (safe.startsWith("#")) {
        return { href: safe, external: false, isCurrentPage: false, anchorId: safe.slice(1) };
      }
      if (/^https?:\/\//i.test(safe)) {
        return { href: safe, external: true, isCurrentPage: false };
      }
      if (/^(mailto|tel):/i.test(safe)) {
        return { href: safe, external: false, isCurrentPage: false };
      }
      if (safe.startsWith("/")) {
        const [rawPath, rawHash] = safe.split("#");
        const cleanPath = normalizeSitePath(rawPath);
        const matchingPage = pages.find((p) => normalizeSitePath(p.path) === cleanPath);
        if (matchingPage) {
          const isCurrent = cleanPath === normalizedCurrent && !rawHash;
          if (mode === "preview") {
            return {
              href: rawHash ? `#${rawHash}` : `#page-${matchingPage.id}`,
              external: false,
              isCurrentPage: isCurrent,
              pageId: matchingPage.id,
              anchorId: rawHash || undefined,
            };
          }
          return {
            href: buildPublicPageHref(trimmedBase, matchingPage.path, preview, rawHash),
            external: false,
            isCurrentPage: isCurrent,
            pageId: matchingPage.id,
            anchorId: cleanPath === normalizedCurrent ? rawHash || undefined : undefined,
          };
        }
        return { href: safe, external: false, isCurrentPage: false };
      }
      return null;
    },
    [mode, normalizedCurrent, pages, preview, trimmedBase],
  );

  const resolveLinkTarget = useCallback(
    (label: string, explicitUrl?: string): ResolvedSiteTarget => {
      if (explicitUrl) {
        const resolved = resolveExplicitTarget(explicitUrl);
        if (resolved) return resolved;
      }

      // 1. Check multi-page matches first
      const matchedPage = findBestPage(label, pages);
      if (matchedPage) {
        const pageNormPath = normalizeSitePath(matchedPage.page.path);
        const isSamePage = pageNormPath === normalizedCurrent;
        if (!isSamePage) {
          return {
            href: mode === "preview"
              ? `#page-${matchedPage.page.id}`
              : buildPublicPageHref(trimmedBase, matchedPage.page.path, preview),
            external: false,
            isCurrentPage: false,
            pageId: matchedPage.page.id,
          };
        }
        // Same page matched (e.g. "Home" on "/") — if a specific non-hero section also strongly matches, scroll to it
        const normLabel = normalizeLabel(label);
        if (normLabel !== "home" && normLabel !== normalizeLabel(matchedPage.page.name)) {
          const sectionMatch = findBestBlock(label, blocks);
          if (sectionMatch) {
            return {
              href: `#${sectionMatch.anchorId}`,
              external: false,
              isCurrentPage: false,
              anchorId: sectionMatch.anchorId,
            };
          }
        }
        return {
          href: mode === "preview" ? "#top" : buildPublicPageHref(trimmedBase, matchedPage.page.path, preview),
          external: false,
          isCurrentPage: true,
          pageId: matchedPage.page.id,
        };
      }

      // 2. Match a section on the current page
      const currentBlockMatch = findBestBlock(label, blocks);
      if (currentBlockMatch) {
        return {
          href: `#${currentBlockMatch.anchorId}`,
          external: false,
          isCurrentPage: false,
          anchorId: currentBlockMatch.anchorId,
        };
      }

      // 3. Match a section on another page in multi-page sites
      for (const otherPage of pages) {
        const otherNorm = normalizeSitePath(otherPage.path);
        if (otherNorm === normalizedCurrent) continue;
        const otherMatch = findBestBlock(label, otherPage.blocks);
        if (otherMatch) {
          return {
            href: mode === "preview"
              ? `#page-${otherPage.id}`
              : buildPublicPageHref(trimmedBase, otherPage.path, preview, otherMatch.anchorId),
            external: false,
            isCurrentPage: false,
            pageId: otherPage.id,
            anchorId: otherMatch.anchorId,
          };
        }
      }

      // 4. Safe fallback to first content block or home
      const fallbackBlock = findFallbackBlockByTypes(blocks, ["contact", "features", "pricing", "content", "hero"]);
      if (fallbackBlock) {
        return {
          href: `#${fallbackBlock.anchorId}`,
          external: false,
          isCurrentPage: false,
          anchorId: fallbackBlock.anchorId,
        };
      }
      return {
        href: resolveHomeHref(),
        external: false,
        isCurrentPage: normalizedCurrent === "/",
      };
    },
    [blocks, mode, normalizedCurrent, pages, preview, resolveExplicitTarget, resolveHomeHref, trimmedBase],
  );

  const resolveActionTarget = useCallback(
    (
      label: string,
      kind: "primary" | "secondary" | "cta" | "pricing" = "cta",
      explicitUrl?: string,
    ): ResolvedSiteTarget => {
      if (explicitUrl) {
        const resolved = resolveExplicitTarget(explicitUrl);
        if (resolved) return resolved;
      }

      // Pricing tier CTA: always prefer a Contact/Newsletter form (same page first, then other pages) before falling back to a CTA banner
      if (kind === "pricing") {
        const samePageContact = findFallbackBlockByTypes(blocks, ["contact", "newsletter"]);
        if (samePageContact) {
          return {
            href: `#${samePageContact.anchorId}`,
            external: false,
            isCurrentPage: false,
            anchorId: samePageContact.anchorId,
          };
        }
        for (const otherPage of pages) {
          if (normalizeSitePath(otherPage.path) === normalizedCurrent) continue;
          const contactOnOther = findFallbackBlockByTypes(otherPage.blocks, ["contact", "newsletter"]);
          if (contactOnOther) {
            return {
              href: mode === "preview"
                ? `#page-${otherPage.id}`
                : buildPublicPageHref(trimmedBase, otherPage.path, preview, contactOnOther.anchorId),
              external: false,
              isCurrentPage: false,
              pageId: otherPage.id,
              anchorId: contactOnOther.anchorId,
            };
          }
        }
        const samePageCta = findFallbackBlockByTypes(blocks, ["cta"]);
        if (samePageCta) {
          return {
            href: `#${samePageCta.anchorId}`,
            external: false,
            isCurrentPage: false,
            anchorId: samePageCta.anchorId,
          };
        }
      }

      // Match explicit page or section keywords in the CTA label (e.g. "Explore Menu & Pricing", "Visit & FAQ", "Request a quote")
      const matchedPage = findBestPage(label, pages);
      if (matchedPage && normalizeSitePath(matchedPage.page.path) !== normalizedCurrent) {
        return {
          href: mode === "preview"
            ? `#page-${matchedPage.page.id}`
            : buildPublicPageHref(trimmedBase, matchedPage.page.path, preview),
          external: false,
          isCurrentPage: false,
          pageId: matchedPage.page.id,
        };
      }

      const matchedBlock = findBestBlock(label, blocks);
      if (matchedBlock && matchedBlock.block.type !== "hero") {
        return {
          href: `#${matchedBlock.anchorId}`,
          external: false,
          isCurrentPage: false,
          anchorId: matchedBlock.anchorId,
        };
      }

      // Check other pages for a matching section
      for (const otherPage of pages) {
        if (normalizeSitePath(otherPage.path) === normalizedCurrent) continue;
        const otherMatch = findBestBlock(label, otherPage.blocks);
        if (otherMatch && otherMatch.block.type !== "hero") {
          return {
            href: mode === "preview"
              ? `#page-${otherPage.id}`
              : buildPublicPageHref(trimmedBase, otherPage.path, preview, otherMatch.anchorId),
            external: false,
            isCurrentPage: false,
            pageId: otherPage.id,
            anchorId: otherMatch.anchorId,
          };
        }
      }

      // Priority fallback by action role
      const fallbackOrder: BlockType[] =
        kind === "secondary"
          ? ["features", "pricing", "faq", "content", "gallery", "contact"]
          : ["contact", "pricing", "newsletter", "features", "cta", "faq"];

      const currentFallback = findFallbackBlockByTypes(blocks, fallbackOrder);
      if (currentFallback) {
        return {
          href: `#${currentFallback.anchorId}`,
          external: false,
          isCurrentPage: false,
          anchorId: currentFallback.anchorId,
        };
      }

      for (const otherPage of pages) {
        if (normalizeSitePath(otherPage.path) === normalizedCurrent) continue;
        const otherFallback = findFallbackBlockByTypes(otherPage.blocks, fallbackOrder);
        if (otherFallback) {
          return {
            href: mode === "preview"
              ? `#page-${otherPage.id}`
              : buildPublicPageHref(trimmedBase, otherPage.path, preview, otherFallback.anchorId),
            external: false,
            isCurrentPage: false,
            pageId: otherPage.id,
            anchorId: otherFallback.anchorId,
          };
        }
      }

      return {
        href: resolveHomeHref(),
        external: false,
        isCurrentPage: normalizedCurrent === "/",
      };
    },
    [blocks, mode, normalizedCurrent, pages, preview, resolveExplicitTarget, resolveHomeHref, trimmedBase],
  );

  const handleTargetClick = useCallback(
    (
      event: MouseEvent<HTMLElement>,
      target: ResolvedSiteTarget,
      options?: { topic?: string; focusForm?: boolean },
    ) => {
      if (!interactive) {
        // Editor edit mode: do not navigate; let click bubble to BlockWrapper so the block is selected.
        event.preventDefault();
        return;
      }

      if (options?.topic) {
        setSelectedInquiryTopic(options.topic);
      }

      if (mode === "preview") {
        event.preventDefault();
        if (target.pageId && onSelectPage) {
          onSelectPage(target.pageId);
          if (target.anchorId) {
            setTimeout(() => scrollToAnchor(target.anchorId!, options?.focusForm), 60);
          }
          return;
        }
        if (target.anchorId) {
          scrollToAnchor(target.anchorId, options?.focusForm);
          return;
        }
        if (target.href === "#top" && typeof window !== "undefined") {
          window.scrollTo({ top: 0, behavior: "smooth" });
        }
        return;
      }

      // Public / Draft preview route: smooth-scroll same-page hash anchors cleanly
      if (target.anchorId && target.href.startsWith("#")) {
        event.preventDefault();
        scrollToAnchor(target.anchorId, options?.focusForm);
        return;
      }

      // Clicking the active page's own link (e.g., Home while already on Home) scrolls smoothly to top
      if (target.isCurrentPage && !target.anchorId) {
        event.preventDefault();
        if (typeof window !== "undefined") {
          window.scrollTo({ top: 0, behavior: "smooth" });
        }
      }
    },
    [interactive, mode, onSelectPage],
  );

  const value = useMemo<SiteInteractionContextValue>(
    () => ({
      mode,
      siteMode,
      interactive,
      preview,
      businessSlug,
      pages,
      currentPagePath: normalizedCurrent,
      blocks,
      selectedInquiryTopic,
      setSelectedInquiryTopic,
      resolveHomeHref,
      resolveLinkTarget,
      resolveActionTarget,
      handleTargetClick,
    }),
    [
      mode,
      siteMode,
      interactive,
      preview,
      businessSlug,
      pages,
      normalizedCurrent,
      blocks,
      selectedInquiryTopic,
      resolveHomeHref,
      resolveLinkTarget,
      resolveActionTarget,
      handleTargetClick,
    ],
  );

  return <SiteInteractionContext.Provider value={value}>{children}</SiteInteractionContext.Provider>;
}

export function useSiteInteraction(): SiteInteractionContextValue {
  return useContext(SiteInteractionContext);
}

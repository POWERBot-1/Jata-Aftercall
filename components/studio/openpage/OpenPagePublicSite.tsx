"use client";

import Link from "next/link";
import { MessageSquare } from "lucide-react";
import { Toaster as SonnerToaster } from "sonner";
import { RenderBlock } from "@/vendor/openpage/src/blocks/registry";
import {
  SiteInteractionProvider,
  blockAnchorId,
  normalizeSitePath,
} from "@/vendor/openpage/src/blocks/SiteInteractionContext";
import { resolveTheme, themeToCSS } from "@/vendor/openpage/src/lib/theme-presets";
import type { SiteConfig } from "@/vendor/openpage/src/blocks/types";
import { useGoogleFonts } from "@/vendor/openpage/src/lib/useGoogleFonts";
import { RenderModeProbe } from "@/components/storefront/RenderModeProbe";
import type { RenderPreference } from "@/lib/experience/renderMode";

function extractBusinessSlug(basePath: string | undefined): string | undefined {
  if (!basePath) return undefined;
  const match = /^\/b\/([^/?#]+)/.exec(basePath.trim());
  return match?.[1];
}

export function OpenPagePublicSite({
  config,
  pagePath = "/",
  basePath,
  preview = false,
  showcaseNotice = null,
  businessSlug,
  aiFrontDeskLive = false,
}: {
  config: SiteConfig;
  pagePath?: string;
  basePath?: string;
  preview?: boolean;
  showcaseNotice?: string | null;
  businessSlug?: string;
  aiFrontDeskLive?: boolean;
}) {
  const pages = config.pages ?? [];
  const normalizedCurrent = normalizeSitePath(pagePath);
  const page = pages.find((item) => normalizeSitePath(item.path) === normalizedCurrent);
  const blocks = page?.blocks ?? (pages.length === 0 && normalizedCurrent === "/" ? config.blocks : []);
  const theme = resolveTheme(config.theme);
  useGoogleFonts([theme.fontSans, theme.fontDisplay, theme.fontMono]);
  const style = {
    ...themeToCSS(theme),
    backgroundColor: theme.bg0,
    color: theme.text0,
    fontFamily: `"${theme.fontSans}", system-ui, sans-serif`,
    minHeight: "100vh",
  } as React.CSSProperties;

  const trimmedBase = basePath ? basePath.replace(/\/+$/, "") : "";
  const resolvedBusinessSlug = businessSlug ?? extractBusinessSlug(trimmedBase);
  const pageHref = (targetPath: string) => {
    const clean = normalizeSitePath(targetPath);
    const joined = clean === "/" ? (trimmedBase || "/") : `${trimmedBase}${clean}`;
    return preview ? `${joined}?preview=draft` : joined;
  };

  const motionPreference: RenderPreference =
    config.motionPreference === "lite" || config.motionPreference === "motion"
      ? config.motionPreference
      : "auto";
  const templateFamily =
    typeof config.templateFamily === "string" && /^[a-z0-9-]{1,40}$/i.test(config.templateFamily)
      ? config.templateFamily
      : undefined;

  return (
    <SiteInteractionProvider
      mode="public"
      siteMode={showcaseNotice ? "showcase" : "business"}
      config={config}
      pagePath={normalizedCurrent}
      basePath={trimmedBase}
      preview={preview}
      businessSlug={resolvedBusinessSlug}
    >
      <main
        id="top"
        className="openpage-public-root @container min-h-screen w-full"
        style={style}
        data-openpage-public="true"
        data-template-family={templateFamily}
      >
        <RenderModeProbe preference={motionPreference} />
        {preview ? (
          <div role="note" className="sticky top-0 z-50 bg-amber-300 px-4 py-2 text-center text-xs font-semibold text-amber-950">
            Draft preview — only authorized business members can see this page.
          </div>
        ) : null}
        {showcaseNotice ? (
          <div
            role="note"
            data-openpage-showcase-banner="true"
            className="relative z-20 flex flex-wrap items-center justify-center gap-3 border-b px-4 py-2 text-center text-xs font-medium"
            style={{
              backgroundColor: theme.bg2,
              borderColor: theme.borderDefault,
              color: theme.text1,
            }}
          >
            <span>{showcaseNotice}</span>
            <Link
              href="/products/website-studio"
              className="rounded-md px-2.5 py-1 font-semibold underline-offset-2 hover:underline"
              style={{ backgroundColor: theme.accent, color: "#09090b" }}
            >
              Back to Website Studio
            </Link>
            <Link
              href="/register"
              className="rounded-md border px-2.5 py-1 font-semibold"
              style={{ borderColor: theme.borderHover, color: theme.text0 }}
            >
              Build yours
            </Link>
          </div>
        ) : null}
        {trimmedBase && pages.length > 1 ? (
          <nav
            aria-label={`${config.name || "Site"} pages`}
            data-openpage-page-nav="true"
            className="border-b px-6 py-2.5"
            style={{ backgroundColor: theme.bg1, borderColor: theme.borderSubtle }}
          >
            <div className="mx-auto flex max-w-6xl flex-wrap items-center gap-2 text-xs">
              <span className="mr-2 font-semibold" style={{ color: theme.text2 }}>
                Pages:
              </span>
              {pages.map((item) => {
                const active = normalizeSitePath(item.path) === normalizedCurrent;
                return (
                  <Link
                    key={item.id}
                    href={pageHref(item.path)}
                    aria-current={active ? "page" : undefined}
                    className="rounded-md px-2.5 py-1 font-medium transition-colors"
                    style={{
                      backgroundColor: active ? theme.accent : theme.bg2,
                      color: active ? "#09090b" : theme.text1,
                    }}
                  >
                    {item.name}
                  </Link>
                );
              })}
            </div>
          </nav>
        ) : null}
        {blocks.map((block, index) => (
          <div
            key={block.id}
            id={blockAnchorId(block, index)}
            data-openpage-block={block.type}
            data-motion-recipe={
              block.type === "navbar" || block.type === "hero" || block.type === "footer"
                ? undefined
                : block.type === "gallery" || block.type === "image"
                  ? "scale"
                  : block.type === "contact" || block.type === "cta"
                    ? "fade"
                    : "slide"
            }
            className="scroll-mt-12"
          >
            <RenderBlock block={block} />
          </div>
        ))}
        {aiFrontDeskLive && !preview && resolvedBusinessSlug && !showcaseNotice ? (
          <Link
            href={`/b/${resolvedBusinessSlug}/ai`}
            data-openpage-frontdesk-launcher="true"
            className="fixed bottom-5 right-5 z-40 inline-flex items-center gap-2 rounded-full px-4 py-2.5 text-xs font-semibold shadow-lg transition-transform hover:scale-[1.02]"
            style={{
              backgroundColor: theme.accent,
              color: "#09090b",
            }}
          >
            <MessageSquare className="h-4 w-4" aria-hidden="true" />
            <span>Ask AI Front Desk</span>
          </Link>
        ) : null}
        <SonnerToaster
          position="bottom-right"
          closeButton
          toastOptions={{
            style: {
              background: theme.bg2,
              color: theme.text0,
              border: `1px solid ${theme.borderDefault}`,
            },
          }}
        />
      </main>
    </SiteInteractionProvider>
  );
}

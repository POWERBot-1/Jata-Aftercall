"use client";

import Link from "next/link";
import { RenderBlock } from "@/vendor/openpage/src/blocks/registry";
import { resolveTheme, themeToCSS } from "@/vendor/openpage/src/lib/theme-presets";
import type { SiteConfig } from "@/vendor/openpage/src/blocks/types";
import { useGoogleFonts } from "@/vendor/openpage/src/lib/useGoogleFonts";

export function OpenPagePublicSite({
  config,
  pagePath = "/",
  basePath,
  preview = false,
  showcaseNotice = null,
}: {
  config: SiteConfig;
  pagePath?: string;
  basePath?: string;
  preview?: boolean;
  showcaseNotice?: string | null;
}) {
  const pages = config.pages ?? [];
  const normalizedCurrent = normalizePath(pagePath);
  const page = pages.find((item) => normalizePath(item.path) === normalizedCurrent);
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
  const pageHref = (targetPath: string) => {
    const clean = normalizePath(targetPath);
    const joined = clean === "/" ? (trimmedBase || "/") : `${trimmedBase}${clean}`;
    return preview ? `${joined}?preview=draft` : joined;
  };

  return (
    <main className="openpage-public-root @container min-h-screen w-full" style={style} data-openpage-public="true">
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
              const active = normalizePath(item.path) === normalizedCurrent;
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
      {blocks.map((block) => (
        <RenderBlock key={block.id} block={block} />
      ))}
    </main>
  );
}

function normalizePath(path: string) {
  const trimmed = path.trim();
  if (!trimmed || trimmed === "/") return "/";
  return `/${trimmed.split("/").filter(Boolean).join("/")}`;
}

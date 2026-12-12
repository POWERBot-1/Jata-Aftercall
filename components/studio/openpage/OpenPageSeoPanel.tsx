"use client";

import { useMemo } from "react";
import { Globe, Search } from "lucide-react";
import { useConfigStore } from "@/vendor/openpage/src/store/configStore";
import { useOpenPagePersistence } from "./OpenPagePersistenceContext";
import { OpenPageMediaField } from "./OpenPageMediaField";

export function OpenPageSeoPanel() {
  const config = useConfigStore((s) => s.config);
  const activePageId = useConfigStore((s) => s.activePageId);
  const updateSiteName = useConfigStore((s) => s.updateSiteName);
  const updatePageSeo = useConfigStore((s) => s.updatePageSeo);
  const updateSiteSeo = useConfigStore((s) => s.updateSiteSeo);
  const { publicUrl } = useOpenPagePersistence();

  const pages = config.pages && config.pages.length > 0
    ? config.pages
    : [{ id: "page-home", name: "Home", path: "/", blocks: config.blocks, seo: config.seo }];
  const activePage = useMemo(
    () => pages.find((p) => p.id === activePageId) ?? pages[0],
    [pages, activePageId],
  );

  const pageSeo = activePage.seo ?? {};
  const previewTitle = pageSeo.title?.trim() || config.seo?.title?.trim() || `${activePage.name} · ${config.name}`;
  const previewDesc =
    pageSeo.description?.trim() ||
    config.seo?.description?.trim() ||
    `Explore ${config.name} online.`;
  const previewPath = activePage.path === "/" ? publicUrl : `${publicUrl}${activePage.path}`;

  return (
    <div className="p-3.5 space-y-4 text-text-0">
      <div>
        <h3 className="text-[11px] font-semibold uppercase tracking-wider text-text-2">Site &amp; Page SEO</h3>
        <p className="mt-1 text-[11px] text-text-2 leading-relaxed">
          Changes save automatically to your Website Studio draft and populate the page title, meta description, and OpenGraph social tags when published.
        </p>
      </div>

      {/* Site-wide name */}
      <div className="space-y-2 border-b border-border-subtle pb-3.5">
        <label className="block text-[11px] font-medium text-text-2">Website Name</label>
        <input
          type="text"
          value={config.name || ""}
          maxLength={120}
          onChange={(e) => updateSiteName(e.target.value)}
          className="w-full rounded-sm border border-border-default bg-bg-2 px-2.5 py-1.5 text-xs text-text-0 outline-hidden focus:border-green"
        />
      </div>

      {/* Active page SEO */}
      <div className="space-y-2.5">
        <div className="flex items-center justify-between">
          <span className="text-[10px] font-semibold uppercase tracking-wider text-green">
            Active Page: {activePage.name} ({activePage.path})
          </span>
        </div>

        <div>
          <label className="mb-1 block text-[11px] font-medium text-text-2">SEO Page Title</label>
          <input
            type="text"
            value={pageSeo.title || ""}
            maxLength={120}
            placeholder={`${activePage.name} · ${config.name}`}
            onChange={(e) => {
              const title = e.target.value;
              updatePageSeo(activePage.id, { title });
              if (activePage.path === "/") updateSiteSeo({ title });
            }}
            className="w-full rounded-sm border border-border-default bg-bg-2 px-2.5 py-1.5 text-xs text-text-0 outline-hidden focus:border-green"
          />
          <p className="mt-0.5 text-[10px] text-text-3">{(pageSeo.title || "").length}/120 characters</p>
        </div>

        <div>
          <label className="mb-1 block text-[11px] font-medium text-text-2">Meta Description</label>
          <textarea
            rows={3}
            value={pageSeo.description || ""}
            maxLength={320}
            placeholder="Describe this page clearly for Google and WhatsApp/social link previews."
            onChange={(e) => {
              const description = e.target.value;
              updatePageSeo(activePage.id, { description });
              if (activePage.path === "/") updateSiteSeo({ description });
            }}
            className="w-full rounded-sm border border-border-default bg-bg-2 px-2.5 py-1.5 text-xs text-text-0 outline-hidden focus:border-green resize-y"
          />
          <p className="mt-0.5 text-[10px] text-text-3">{(pageSeo.description || "").length}/320 characters</p>
        </div>

        <OpenPageMediaField
          label="Social Share Image (og:image)"
          value={pageSeo.ogImage || config.seo?.ogImage || ""}
          kind="HERO"
          onChange={(url) => {
            updatePageSeo(activePage.id, { ogImage: url });
            if (activePage.path === "/") updateSiteSeo({ ogImage: url });
          }}
        />
      </div>

      {/* Live Google Search Preview */}
      <div className="rounded-lg border border-border-default bg-bg-2 p-3">
        <div className="mb-2 flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wider text-text-3">
          <Search size={11} /> Search &amp; Link Preview
        </div>
        <div className="flex items-center gap-1 text-[10.5px] text-text-2">
          <Globe size={11} />
          <span className="truncate">{previewPath}</span>
        </div>
        <p className="mt-1 text-[13px] font-medium text-[#8ab4f8] leading-snug">{previewTitle}</p>
        <p className="mt-1 text-[11px] text-text-2 leading-relaxed">{previewDesc}</p>
      </div>
    </div>
  );
}

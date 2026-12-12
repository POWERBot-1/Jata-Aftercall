"use client";

/**
 * Canonical Website Studio opening-image & starter gallery panel on Photos/Gallery.
 *
 * Renders the category starter imagery, phone/desktop preview, and direct photo upload
 * (`POST /api/media` via CategoryImagePicker). Selecting or updating an opening image
 * persists strictly to the canonical Website Studio draft (`PUT /api/studio/openpage/document`)
 * with optimistic concurrency (`expectedDraftVersion`). Never calls retired legacy APIs.
 */

import { useState } from "react";
import { useRouter } from "next/navigation";
import { CategoryImagePicker, type PickedImage } from "@/components/media/CategoryImagePicker";
import { galleryForExperienceCategory } from "@/lib/categoryImagery";
import { applyHeroImageToSiteConfig } from "@/lib/openpage/hero-image";
import type { SiteConfig } from "@/vendor/openpage/src/blocks/types";

type Props = {
  businessId: string;
  businessName: string;
  websiteId: string | null;
  categoryKey: string;
  heroImageUrl: string | null;
  draftVersion: number | null;
};

export function StudioHeroImagePanel({
  businessId,
  businessName,
  websiteId,
  categoryKey,
  heroImageUrl,
  draftVersion,
}: Props) {
  const router = useRouter();
  const [value, setValue] = useState<string | null>(heroImageUrl);
  const [version, setVersion] = useState<number>(draftVersion ?? 0);
  const [conflict, setConflict] = useState<string | null>(null);

  const gallery = galleryForExperienceCategory(categoryKey);

  async function saveHeroImage(nextUrl: string, nextAlt: string) {
    setConflict(null);
    if (!websiteId) {
      setConflict("Open Website Studio once to initialize your draft before saving an opening image.");
      throw new Error("website_not_initialized");
    }

    const currentRes = await fetch(`/api/studio/openpage/document?websiteId=${encodeURIComponent(websiteId)}`, {
      cache: "no-store",
    });
    const currentData = await currentRes.json().catch(() => ({}));
    if (!currentRes.ok) {
      throw new Error(currentData.error || "load_failed");
    }

    const latestVersion = typeof currentData.document?.draftVersion === "number" ? currentData.document.draftVersion : version;
    const currentConfig = (currentData.document?.config ?? null) as SiteConfig | null;
    const nextConfig = applyHeroImageToSiteConfig(currentConfig, businessName, nextUrl, nextAlt);

    const saveRes = await fetch("/api/studio/openpage/document", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        websiteId,
        expectedDraftVersion: latestVersion,
        config: nextConfig,
        source: "gallery_hero_update",
      }),
    });
    const saveData = await saveRes.json().catch(() => ({}));
    if (saveRes.status === 409 || saveRes.status === 428) {
      setConflict("Your website changed in another window, so this was not saved. Reloading to the latest draft — nothing was overwritten.");
      router.refresh();
      throw new Error("draft_conflict");
    }
    if (!saveRes.ok) {
      throw new Error(saveData.error || "save_failed");
    }

    setValue(nextUrl || null);
    if (typeof saveData.draftVersion === "number") {
      setVersion(saveData.draftVersion);
    }
    router.refresh();
  }

  return (
    <div className="space-y-2">
      {conflict ? (
        <p className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900" role="alert">
          {conflict}
        </p>
      ) : null}
      <CategoryImagePicker
        gallery={gallery}
        value={value}
        businessId={businessId}
        createHref={`/dashboard/businesses/${businessId}/studio`}
        title="Your website opening image"
        description="The big picture at the top of your website. Pick a ready one for your kind of business, generate one in Website Studio, or upload your own photo. Saved to your draft — customers see it when you publish."
        onUse={async (image: PickedImage) => {
          await saveHeroImage(image.src, image.alt);
        }}
        onRestore={async () => {
          const suggested = gallery.images[0];
          await saveHeroImage(suggested.src, suggested.alt);
        }}
        onRemove={async () => {
          await saveHeroImage("", "");
        }}
      />
    </div>
  );
}

export default StudioHeroImagePanel;

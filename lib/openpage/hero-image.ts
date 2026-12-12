import type { BlockConfig, SiteConfig } from "@/vendor/openpage/src/blocks/types";

function updateHeroBlocks(blocks: BlockConfig[], nextUrl: string, nextAlt: string): BlockConfig[] {
  let updated = false;
  return blocks.map((block) => {
    if (!updated && block.type === "hero") {
      updated = true;
      const nextProps: Record<string, unknown> = { ...block.props };
      if (nextUrl) {
        nextProps.imageUrl = nextUrl;
        if ("image" in nextProps) nextProps.image = nextUrl;
        if (nextAlt) nextProps.imageAlt = nextAlt;
      } else {
        delete nextProps.imageUrl;
        if ("image" in nextProps) delete nextProps.image;
      }
      return { ...block, props: nextProps };
    }
    return block;
  });
}

export function applyHeroImageToSiteConfig(
  current: SiteConfig | null,
  businessName: string,
  nextUrl: string,
  nextAlt: string,
): SiteConfig {
  const base: SiteConfig =
    current && Array.isArray(current.blocks) && current.blocks.length > 0
      ? current
      : {
          name: businessName || "My Website",
          blocks: [
            {
              id: "hero-opening",
              type: "hero",
              variant: "centered",
              props: {
                headline: businessName || "Welcome",
                subheadline: "Edit this page any time in Website Studio.",
                ctaText: "Contact us",
              },
            },
          ],
        };

  const nextBlocks = updateHeroBlocks(base.blocks, nextUrl, nextAlt);
  const nextPages = Array.isArray(base.pages)
    ? base.pages.map((page, index) =>
        index === 0 ? { ...page, blocks: updateHeroBlocks(page.blocks, nextUrl, nextAlt) } : page,
      )
    : undefined;

  const nextSeo = { ...(base.seo ?? {}) };
  if (nextUrl) nextSeo.ogImage = nextUrl;
  else delete nextSeo.ogImage;

  return {
    ...base,
    blocks: nextBlocks,
    ...(nextPages ? { pages: nextPages } : {}),
    seo: nextSeo,
  };
}

export function extractHeroImageFromSiteConfig(rawJson: string | null | undefined): string | null {
  if (!rawJson) return null;
  try {
    const parsed = JSON.parse(rawJson) as SiteConfig;
    const blocks = parsed.pages?.[0]?.blocks ?? parsed.blocks ?? [];
    const hero = Array.isArray(blocks) ? blocks.find((b) => b?.type === "hero") : null;
    const heroUrl =
      (typeof hero?.props?.imageUrl === "string" && hero.props.imageUrl.trim()) ||
      (typeof hero?.props?.image === "string" && hero.props.image.trim()) ||
      (typeof parsed.seo?.ogImage === "string" && parsed.seo.ogImage.trim()) ||
      "";
    return heroUrl || null;
  } catch {
    return null;
  }
}

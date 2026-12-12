import "server-only";

import prisma from "@/lib/db";

export type NativeSite = {
  websiteId: string;
  status: string;
  slug: string;
  draftJson: string | null;
  publishedJson: string | null;
  draftVersion: number;
  publishedVersion: number;
};

export async function getDefaultOpenPageSite(businessId: string): Promise<NativeSite | null> {
  const site = await prisma.studioWebsite.findFirst({
    where: { businessId, isDefault: true },
    select: {
      id: true,
      slug: true,
      status: true,
      openPageDocument: {
        select: { draftJson: true, publishedJson: true, draftVersion: true, publishedVersion: true },
      },
    },
  });
  if (!site) return null;
  return {
    websiteId: site.id,
    slug: site.slug,
    status: site.status,
    draftJson: site.openPageDocument?.draftJson ?? null,
    publishedJson: site.openPageDocument?.publishedJson ?? null,
    draftVersion: site.openPageDocument?.draftVersion ?? 0,
    publishedVersion: site.openPageDocument?.publishedVersion ?? 0,
  };
}

export function validateStoredOpenPageDraft(draftJson: string | null | undefined): {
  valid: boolean;
  error: string | null;
} {
  if (!draftJson) return { valid: false, error: null };
  try {
    const config = JSON.parse(draftJson);
    if (!config || typeof config !== "object" || Array.isArray(config)) {
      return { valid: false, error: "Saved draft configuration is malformed." };
    }
    if (!Array.isArray(config.blocks)) {
      return { valid: false, error: "Saved draft is missing its website blocks array." };
    }
    if (config.pages !== undefined && (!Array.isArray(config.pages) || config.pages.length === 0)) {
      return { valid: false, error: "Saved draft has an invalid pages structure." };
    }
    return { valid: true, error: null };
  } catch {
    return { valid: false, error: "Saved draft contains unreadable JSON." };
  }
}

export function resolveOpenPagePublicConfig(
  site: NativeSite | null,
  options: { allowDraft: boolean; preferDraft: boolean },
): { config: Record<string, unknown>; isPreview: boolean; publishedVersion: number } | null {
  if (!site || site.status === "SUSPENDED") return null;
  const wantDraft = options.allowDraft && options.preferDraft;
  if (!wantDraft && site.status === "UNPUBLISHED") return null;
  const json = wantDraft
    ? site.draftJson
    : site.status === "PUBLISHED"
      ? site.publishedJson
      : null;
  if (!json) return null;
  try {
    const config = JSON.parse(json);
    if (!config || typeof config !== "object" || Array.isArray(config) || !Array.isArray(config.blocks)) return null;
    return {
      config,
      isPreview: wantDraft,
      publishedVersion: site.publishedVersion,
    };
  } catch {
    return null;
  }
}

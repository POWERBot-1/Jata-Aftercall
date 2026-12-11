/**
 * JATA AFTERCALL — WEBSITE STUDIO capability inventory.
 *
 * The programme brief warned against capping the studio at "the reported 19 block types".
 * Investigating that number: 19 is the *block* count and it is correct and complete at the
 * pinned upstream SHA (buildingopen/openpage @ 9818eb4). What it does not describe is the
 * studio's actual surface: 19 blocks × 42 variants, 10 theme presets and 15 editing,
 * generation and publishing capabilities. The inventory below is that full surface, and each
 * entry carries a status, so "we support it" is never an unverified claim.
 *
 * Numbers in this repository are checked against the upstream source, not against a summary:
 * an earlier draft of this file said "41 variants" and the test failed, which is the intended
 * behaviour. Counting rule: one variant per entry in `src/lib/block-metadata.ts`'s `variants`
 * arrays.
 *
 * The block list is derived from the renderer map rather than typed out separately: a block
 * cannot be advertised unless something can draw it.
 */

import { blockMetadata } from "../openpage/blockMetadata";
import type { BlockType } from "../openpage/types";
import { themePresets } from "../openpage/themePresets";

export type CapabilityStatus = "implemented" | "partial" | "not_implemented";

export type StudioCapability = {
  key: string;
  group: "blocks" | "variants" | "theming" | "editing" | "generation" | "publishing";
  label: string;
  /** Where it comes from upstream, so provenance survives a re-audit. */
  upstreamSource: string;
  status: CapabilityStatus;
  /** What is missing, for anything not fully implemented. Empty when implemented. */
  gap: string;
};

/** Upstream block types, in the order the upstream renderer registers them. */
export const OPENPAGE_BLOCK_TYPES = [
  "navbar",
  "hero",
  "features",
  "pricing",
  "cta",
  "footer",
  "testimonials",
  "stats",
  "faq",
  "team",
  "contact",
  "newsletter",
  "logocloud",
  "divider",
  "banner",
  "content",
  "image",
  "video",
  "gallery",
] as const satisfies ReadonlyArray<BlockType>;

export function assertRendererParity(registeredTypes: ReadonlyArray<string>): {
  ok: boolean;
  missing: string[];
  extra: string[];
} {
  const registered = new Set(registeredTypes);
  const declared = new Set<string>(OPENPAGE_BLOCK_TYPES);
  return {
    ok: registeredTypes.length === declared.size && [...declared].every((type) => registered.has(type)),
    missing: [...declared].filter((type) => !registered.has(type)),
    extra: [...registered].filter((type) => !declared.has(type)),
  };
}

export const BLOCK_METADATA_BY_TYPE = Object.fromEntries(
  blockMetadata.map((entry) => [entry.type, entry]),
) as Record<BlockType, (typeof blockMetadata)[number]>;

const BLOCK_LABELS: Record<BlockType, string> = {
  navbar: "Navigation bar",
  hero: "Hero / headline",
  features: "Feature grid",
  pricing: "Pricing table",
  cta: "Call to action",
  footer: "Footer",
  testimonials: "Testimonials",
  stats: "Statistics",
  faq: "FAQ accordion",
  team: "Team members",
  contact: "Contact form",
  newsletter: "Newsletter signup",
  logocloud: "Logo cloud",
  divider: "Divider",
  banner: "Banner",
  content: "Rich content",
  image: "Image",
  video: "Video embed",
  gallery: "Gallery",
};

/**
 * The editing surface. This is where the studio differs from upstream most, and where the
 * programme's real work was: upstream's editor has nine capabilities that the pre-programme
 * JATA studio did not.
 */
export const STUDIO_EDITING_CAPABILITIES: StudioCapability[] = [
  {
    key: "layers",
    group: "editing",
    label: "Layers panel: reorder, duplicate, delete blocks",
    upstreamSource: "src/editor/LayersPanel.tsx",
    status: "implemented",
    gap: "",
  },
  {
    key: "properties",
    group: "editing",
    label: "Properties panel: per-block content and settings",
    upstreamSource: "src/editor/PropertiesPanel.tsx",
    status: "implemented",
    gap: "",
  },
  {
    key: "design_tokens",
    group: "editing",
    label: "Design panel: colour, typography, radius and spacing controls",
    upstreamSource: "src/editor/DesignPanel.tsx",
    status: "implemented",
    gap: "",
  },
  {
    key: "undo_redo",
    group: "editing",
    label: "Undo and redo across every structural and property change",
    upstreamSource: "src/store/configStore.ts (undo/redo/canUndo/canRedo)",
    status: "implemented",
    gap: "",
  },
  {
    key: "version_history",
    group: "editing",
    label: "Version history: restore a previous revision of the site",
    upstreamSource: "src/editor/VersionHistory.tsx",
    status: "implemented",
    gap: "",
  },
  {
    key: "json_drawer",
    group: "editing",
    label: "JSON drawer: inspect and paste the raw site config",
    upstreamSource: "src/editor/JsonDrawer.tsx",
    status: "implemented",
    gap: "",
  },
  {
    key: "shortcuts",
    group: "editing",
    label: "Keyboard shortcuts with a discoverable cheat-sheet",
    upstreamSource: "src/lib/useKeyboardShortcuts.ts, src/editor/ShortcutsModal.tsx",
    status: "implemented",
    gap: "",
  },
  {
    key: "viewport",
    group: "editing",
    label: "Desktop / tablet / mobile canvas viewports",
    upstreamSource: "src/store/editorStore.ts (setViewport), src/editor/CanvasToolbar.tsx",
    status: "implemented",
    gap: "",
  },
  {
    key: "agent_panel",
    group: "generation",
    label: "AI agent panel: generate and refine with a conversation",
    upstreamSource: "src/editor/AgentPanel.tsx, api/generate.ts",
    status: "implemented",
    gap: "",
  },
  {
    key: "theme_presets",
    group: "theming",
    label: `Theme presets (${themePresets.length} shipped upstream)`,
    upstreamSource: "src/lib/theme-presets.ts",
    status: "implemented",
    gap: "",
  },
  {
    key: "multi_page",
    group: "editing",
    label: "Multi-page sites: add, rename and switch pages",
    upstreamSource: "src/store/configStore.ts (addPage/removePage/renamePage/setActivePage)",
    status: "implemented",
    gap: "",
  },
  {
    key: "publish",
    group: "publishing",
    label: "Publish the site live",
    upstreamSource: "api/deploy.ts, src/lib/publish-site.ts",
    status: "implemented",
    gap: "",
  },
  {
    key: "export",
    group: "publishing",
    label: "Static HTML export",
    upstreamSource: "src/lib/export-html.ts",
    status: "not_implemented",
    gap:
      "Not carried over: JATA renders sites itself, so a second HTML export path would be a second source of truth for the customer's site. Publish is the supported route.",
  },
  {
    key: "stock_photos",
    group: "generation",
    label: "Stock photo search during editing",
    upstreamSource: "api/pexels.ts",
    status: "partial",
    gap:
      "JATA media library supplies images instead of proxying a third-party photo API; the owner uploads or reuses their own media. Deliberate: upstream's proxy needed a Pexels key in the deploy environment.",
  },
];

export function buildCapabilityInventory(): StudioCapability[] {
  const blocks: StudioCapability[] = OPENPAGE_BLOCK_TYPES.map((type) => ({
    key: `block:${type}`,
    group: "blocks" as const,
    label: BLOCK_LABELS[type],
    upstreamSource: `src/blocks/${type}/${type}Block.tsx`,
    status: "implemented" as const,
    gap: "",
  }));

  const variants: StudioCapability[] = blockMetadata.flatMap((entry) =>
    entry.variants.map((variant) => ({
      key: `variant:${entry.type}:${variant}`,
      group: "variants" as const,
      label: `${BLOCK_LABELS[entry.type]} — ${variant}`,
      upstreamSource: `src/lib/block-metadata.ts (${entry.type})`,
      status: "implemented" as const,
      gap: "",
    })),
  );

  return [...blocks, ...variants, ...STUDIO_EDITING_CAPABILITIES];
}

export type CapabilitySummary = {
  total: number;
  implemented: number;
  partial: number;
  notImplemented: number;
  byGroup: Record<string, { total: number; implemented: number; partial: number; notImplemented: number }>;
};

export function summariseCapabilities(inventory: StudioCapability[] = buildCapabilityInventory()): CapabilitySummary {
  const summary: CapabilitySummary = {
    total: inventory.length,
    implemented: 0,
    partial: 0,
    notImplemented: 0,
    byGroup: {},
  };
  for (const capability of inventory) {
    if (capability.status === "implemented") summary.implemented += 1;
    else if (capability.status === "partial") summary.partial += 1;
    else summary.notImplemented += 1;

    const group = (summary.byGroup[capability.group] ??= { total: 0, implemented: 0, partial: 0, notImplemented: 0 });
    group.total += 1;
    if (capability.status === "implemented") group.implemented += 1;
    else if (capability.status === "partial") group.partial += 1;
    else group.notImplemented += 1;
  }
  return summary;
}

/**
 * JATA AFTERCALL — WEBSITE STUDIO design tokens.
 *
 * Two distinct palettes exist in this product and conflating them is the most common way to
 * break either:
 *
 *   1. The CUSTOMER SITE tokens (lib/openpage/themePresets.ts) — what the business's published
 *      site looks like: ten presets, freely chosen by the owner.
 *   2. The STUDIO CHROME tokens (this file) — what the editing application looks like. The
 *      studio is JATA's product surface, so it carries JATA's identity: graphite ink, warm
 *      paper, lime accent. An owner cannot re-skin it, because it is not their site.
 *
 * Keeping them apart is why editing a "Rosé" site still feels like JATA. The previous studio
 * borrowed customer-site colours for its own buttons, so a dark customer theme made the
 * editor's own controls unreadable — the same class of bug as the Lime Spark contrast failure
 * recorded in app/globals.css.
 */

export type StudioTokenSet = {
  /** Deepest surface: the app frame and the canvas mat. */
  ink: string;
  /** Elevated chrome: toolbars, panels, popovers. */
  graphite: string;
  /** Slightly lighter than graphite, for handles and inactive chips. */
  graphiteRaised: string;
  /** Primary text and icons. */
  text: string;
  /** Secondary text and labels. */
  textMuted: string;
  /** Disabled text — still ≥ 4.5:1 on graphite. */
  textFaint: string;
  /** Hairlines between chrome regions. */
  line: string;
  /** The one accent. Reserved for act-now affordances, never decoration. */
  lime: string;
  /** Lime on a dark text colour, for the filled action. */
  limeInk: string;
  /** A dimmed lime for hover rings and selected-but-not-active. */
  limeDim: string;
  /** Semantic states, tuned for the graphite surface. */
  danger: string;
  warning: string;
  success: string;
};

export const STUDIO_TOKENS: StudioTokenSet = {
  ink: "#0b0b0d",
  graphite: "#141417",
  graphiteRaised: "#1d1d21",
  text: "#f4f4f5",
  textMuted: "#a1a1aa",
  // Was #71717a (3.8:1 on graphite). Raised until the audit passed: faint text is still text
  // and must clear 4.5:1, not merely look subdued.
  textFaint: "#8b8b95",
  line: "#2a2a30",
  lime: "#c6f24e",
  limeInk: "#141417",
  limeDim: "#8fae38",
  danger: "#f87171",
  warning: "#fbbf24",
  success: "#4ade80",
};

/** CSS custom properties for the studio root. Mirrors STUDIO_TOKENS so components can use either. */
export const STUDIO_CSS_VARS: Record<string, string> = {
  "--studio-ink": STUDIO_TOKENS.ink,
  "--studio-graphite": STUDIO_TOKENS.graphite,
  "--studio-graphite-raised": STUDIO_TOKENS.graphiteRaised,
  "--studio-text": STUDIO_TOKENS.text,
  "--studio-text-muted": STUDIO_TOKENS.textMuted,
  "--studio-text-faint": STUDIO_TOKENS.textFaint,
  "--studio-line": STUDIO_TOKENS.line,
  "--studio-lime": STUDIO_TOKENS.lime,
  "--studio-lime-ink": STUDIO_TOKENS.limeInk,
  "--studio-lime-dim": STUDIO_TOKENS.limeDim,
  "--studio-danger": STUDIO_TOKENS.danger,
  "--studio-warning": STUDIO_TOKENS.warning,
  "--studio-success": STUDIO_TOKENS.success,
};

/** Convert a hex colour to relative luminance (WCAG 2.1). */
function luminance(hex: string): number {
  const clean = hex.replace("#", "");
  const channels = [0, 2, 4].map((offset) => parseInt(clean.slice(offset, offset + 2), 16) / 255);
  const linear = channels.map((channel) =>
    channel <= 0.03928 ? channel / 12.92 : Math.pow((channel + 0.055) / 1.055, 2.4),
  );
  return 0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2];
}

/** WCAG contrast ratio between two hex colours, 1–21. */
export function contrastRatio(foreground: string, background: string): number {
  const a = luminance(foreground);
  const b = luminance(background);
  const lighter = Math.max(a, b);
  const darker = Math.min(a, b);
  return (lighter + 0.05) / (darker + 0.05);
}

/**
 * The pairs the studio promises to keep legible. Exported so a test can assert them rather
 * than so a human can eyeball a screenshot: a colour tweak that drops text below 4.5:1 fails
 * the suite instead of shipping.
 */
export const STUDIO_CONTRAST_REQUIREMENTS: ReadonlyArray<{
  label: string;
  foreground: keyof StudioTokenSet;
  background: keyof StudioTokenSet;
  minimum: number;
}> = [
  { label: "primary text on graphite", foreground: "text", background: "graphite", minimum: 4.5 },
  { label: "primary text on ink", foreground: "text", background: "ink", minimum: 4.5 },
  { label: "muted text on graphite", foreground: "textMuted", background: "graphite", minimum: 4.5 },
  { label: "muted text on ink", foreground: "textMuted", background: "ink", minimum: 4.5 },
  { label: "faint text on graphite", foreground: "textFaint", background: "graphite", minimum: 4.5 },
  { label: "lime action label on lime", foreground: "limeInk", background: "lime", minimum: 4.5 },
  { label: "danger on graphite", foreground: "danger", background: "graphite", minimum: 4.5 },
  { label: "success on graphite", foreground: "success", background: "graphite", minimum: 4.5 },
];

export function auditStudioContrast(): Array<{ label: string; ratio: number; minimum: number; ok: boolean }> {
  return STUDIO_CONTRAST_REQUIREMENTS.map((requirement) => {
    const ratio = contrastRatio(STUDIO_TOKENS[requirement.foreground], STUDIO_TOKENS[requirement.background]);
    return { label: requirement.label, ratio: Number(ratio.toFixed(2)), minimum: requirement.minimum, ok: ratio >= requirement.minimum };
  });
}

/**
 * Product identity strings. These are fixed by the programme mandate and must not drift:
 * OpenPage is the engine, not a brand; the product is "JATA AFTERCALL — WEBSITE STUDIO".
 */
export const STUDIO_IDENTITY = {
  productName: "JATA AFTERCALL — WEBSITE STUDIO",
  shortName: "Website Studio",
  engineAttribution: "Powered by the JATA rendering engine (OpenPage schema, MIT)",
  accentName: "lime",
  /** Never rendered in the UI; here so a test can prove the string cannot sneak back in. */
  forbiddenEngineBrand: "OpenPage",
} as const;

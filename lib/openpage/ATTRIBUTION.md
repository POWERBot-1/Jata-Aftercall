# OpenPage attribution

The schema layer in this directory is adapted from **OpenPage**, an MIT-licensed
open-source website builder:

- Upstream repository: <https://github.com/buildingopen/openpage>
- Upstream commit inspected: `9818eb4` ("Improve UX intuitiveness for first-time users")
- Upstream license: MIT (see `LICENSE` in this directory)
- Copyright: the OpenPage contributors

## What was imported

Only the runtime-independent, JSON-first parts of OpenPage were imported. They were
adapted for Next.js 16 / React 18 and for JATA's server/client boundaries:

| Upstream file | JATA file | Adaptation |
|---|---|---|
| `src/blocks/types.ts` | `lib/openpage/types.ts` | Import paths only |
| `src/lib/block-metadata.ts` | `lib/openpage/blockMetadata.ts` | Import paths only |
| `src/lib/theme-presets.ts` | `lib/openpage/themePresets.ts` | Import paths only; no CSS side effects |
| `src/lib/generation-prompt.ts` | `lib/openpage/generationPrompt.ts` | Product name and safety rules adapted |
| `src/lib/generate-site.ts` | `lib/openpage/siteConfig.ts` | Deterministic IDs, strict per-block property sanitising, no browser storage, no direct AI calls |
| `src/lib/templates.ts` | `lib/openpage/layoutPlans.ts` | Only the structural block sequence is retained; upstream sample copy/testimonials/stats are deliberately not imported |
| `src/store/configStore.ts` | `lib/openpage/layoutVariants.ts` + studio reducer | Undo/redo semantics retained, state moved to React so no new Zustand dependency is introduced |
| `api/generate.ts` | `app/api/studio/openpage/*` | Uses JATA's approved server-side AI provider and tenant guards; no client API keys |

## What was deliberately NOT imported

- OpenPage's Vite app shell, React Router routes, Vercel function wrapper and dashboard.
- OpenPage's Gemini key stored in `localStorage` (`openpage-gemini-key`). JATA never
  accepts an AI key from the browser. Generation runs through `lib/ai/registry.ts`.
- OpenPage's Tailwind/theming runtime. JATA's approved storefront renderer remains the
  only production renderer; OpenPage blocks are adapted into JATA Experience sections.
- Upstream sample content (testimonials, statistics, team members, prices). It is
  invented content and must never be presented as a real business's facts.

The upstream MIT license is retained verbatim at `lib/openpage/LICENSE`.

## Capability audit — 2026-12-07 integration programme

The studio's capability surface was re-audited against the pinned upstream SHA
(`9818eb4`, `buildingopen/openpage`) rather than against a summary, because the summary
that circulated ("19 block types") understated the surface by an order of magnitude.

**Counted from upstream source:**

| Surface | Count | Source |
| --- | --- | --- |
| Block types | 19 | `src/blocks/registry.tsx` renderer map |
| Block variants | 42 | `src/lib/block-metadata.ts` `variants` arrays |
| Theme presets | 10 | `src/lib/theme-presets.ts` |
| Editing capabilities | 13 | `src/editor/*`, `src/store/*`, `src/lib/useKeyboardShortcuts.ts` |
| Generation / publishing | 2 | `api/generate.ts`, `api/deploy.ts` |

**JATA's status per surface** is machine-readable at `lib/studio/capabilityInventory.ts` and
asserted by `tests/unit/studio-editor-capabilities.test.ts` and
`tests/unit/studio-design-tokens.test.ts`:

- 19/19 block types and 42/42 variants are implemented and renderer-verified.
- 10/10 theme presets are implemented.
- 12/15 editor/generation/publishing capabilities are implemented; the three exceptions are
  recorded with a stated gap and are deliberate product decisions, not omissions:
  - **Static HTML export** (`src/lib/export-html.ts`) — not carried over. JATA renders sites
    itself; a second export path would create a second source of truth for the customer's
    site. Publish is the supported route.
  - **Pexels stock-photo search** (`api/pexels.ts`) — replaced by the JATA media library.
    Upstream's proxy needed a third-party key in the deploy environment.
  - **Auto-deploy function** (`api/deploy.ts`) — replaced by JATA's own publish pipeline,
    which owns draft/published separation and entitlement checks.

Nothing from the upstream Vite app shell, browser-stored AI keys or sample content was
imported, as recorded above. The MIT licence remains verbatim at `lib/openpage/LICENSE`.

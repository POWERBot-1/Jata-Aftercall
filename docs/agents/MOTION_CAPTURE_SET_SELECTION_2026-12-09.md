# Authoritative motion capture set — selection process (MOTION-012/013)

Owner directive 2026-12-09 (`OWNER-DIRECTIVE-2026-12-09-PROGRAMME`, section 2.5 and section 3) requires
the authoritative capture set to be established "through a documented selection process". This is that
process and its outcome.

## The problem the selection solves

MOTION-012 and MOTION-013 were blocked because the register required an "inspectable evidence set"
across every enumerated template family and route, without ever defining which captures constituted the
authoritative set. An undefined set can never be complete, so the item could not close no matter how
much evidence was produced. The fix is to define the set explicitly and then satisfy it.

## Candidate captures available

| Source | Families | Viewports | Authenticated | Retrievable from authoring sandbox |
|---|---|---|---|---|
| CI Real-Chrome capture (`premium-screenshots.yml`) | default storefront only | 6 (owner-mandated) | yes | totals yes; images need reviewer network |
| `motion-family-baseline.check.ts` (this branch) | all 20 | 6 (owner-mandated) | no | yes — committed manifest + frames |
| Prior premium capture set | default storefront only | 6 | yes | no — artifacts from an earlier commit, not this head |

## Selection

The authoritative set is **the union of the two capture channels that run on this exact head**:

1. **CI Real-Chrome capture** — the authenticated application surfaces. Selected because it is the only
   channel that authenticates and exercises the real built application on a disposable database, and
   because its assertions are objective and retrievable (`PASS=595 FAIL=0` on `88af69ca`).
2. **Family matrix capture** — all 20 template families at all six viewports. Selected because the CI
   job covers only the default storefront; it cannot speak to family-level inheritance.

**Excluded:** the earlier premium capture set. It was produced from a different commit, is not this
head's baseline, and is not retrievable. Under the owner directive, newly created evidence must never be
presented as historical; equally, old evidence must not be presented as current. It is excluded rather
than relabelled.

## What the set establishes

- Every one of the 20 families renders with exactly one shared motion controller (120/120 captures,
  0 with a missing controller).
- No family produces horizontal overflow at any of the six viewports (0/120).
- Motion is genuinely absent for families whose treatment disables it, and present for the rest.
- The authenticated application surfaces capture and measure cleanly at all six viewports.

## What the set does NOT establish — stated because it is required reporting

- **Independent inspection: BLOCKED.** The author produced and reviewed this set. Directive 17(c) and the
  owner directive both require a reviewer other than the author. That reviewer does not exist in this
  execution environment.
- **Recordings: NOT TESTED.** The register's recording requirement needs authenticated before/after
  video. No workflow in this repository produces one, and this branch does not add one.
- **Styled family frames: NOT TESTED here.** The family matrix is unstyled because Tailwind is compiled
  by the production build, which this environment cannot run. Styling is covered only for the default
  storefront by the CI channel.
- **Reduced-motion and motion-disabled behaviour in a real browser: NOT TESTED.** Unit coverage exists;
  live browser behaviour at each viewport was not captured.

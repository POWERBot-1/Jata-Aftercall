# Security-remediation proposal — `ws` (high) and `next` (moderate)

**Status: PROPOSAL + PATCH ARTIFACT. Nothing has been applied to PR #157.**

Owner role: Platform Owner (approval) + engineering (execution).
Scope: two production-tree advisories surfaced by `npm audit`.
Relationship to PR #157: **none.** `package.json` and `package-lock.json` are byte-identical to
base `ee59d95` in this branch.

The `ws` change is supplied as a ready patch: `patches/0001-ws-8.23.1.patch`.

---

## 0. Correction to the previous version of this document

The earlier draft said `ws` was **unreachable** because "no first-party file imports it". That was
**wrong**, and the error matters enough to record rather than quietly fix.

The search covered `app/`, `lib/`, `components/` and `scripts/` — but not `worker/`. A repo-wide
search finds:

```
worker/voice-media/server.ts:15:import { WebSocketServer, type WebSocket } from "ws";
tests/unit/voice-media-server.test.ts:8:import WebSocket from "ws";
```

`worker/voice-media/server.ts` is a **production** module. It is deployed as its own container:

- `Dockerfile.voice-media-worker`
- `docker-compose.voice-worker.yml` → service `voice-media-worker`
- `docs/integrations/voice-media-worker-deployment.md`

So the `ws` advisory is **reachable in a deployable component**, not vestigial. The previous
"not reachable" claim would have justified deferring a live risk. It is withdrawn.

What is *still* true and lowers the practical risk: the worker is a separate opt-in deployment
(`npm run` entry point not on the Next.js request path), and the advisory is a DoS that requires an
attacker to open WebSocket connections to `/media`. It is not remote code execution.

---

## 1. Current measured state

`npm audit --omit=dev --json`, 2026-12-07:

| Package | Installed | Severity | Advisory range |
|---|---|---|---|
| `ws` | **8.22.1** | **high** | `8.0.0 - 8.22.2` |
| `next` | **16.4.2** | **moderate** | `16.0.0 - 16.4.4` |

Production tree: **1 high, 1 moderate, 0 critical.**
(Dev tree adds a critical `cross-spawn` advisory; not shipped, out of scope.)

### 1.1 `ws` — complete dependency path

| Question | Answer |
|---|---|
| Declared by | root `package.json` as `^8.22.1` (**production** dependency) |
| Also required by | `jsdom` (`^8.18.0`, **dev**) and `puppeteer-core` (`^8.21.3`, **dev**) |
| Resolved copies | exactly one, hoisted at `node_modules/ws` |
| Present in a `--omit=dev` install | **yes** — because of the root declaration |
| First-party runtime consumer | `worker/voice-media/server.ts` — `new WebSocketServer({ server, path: "/media" })` |
| First-party test consumer | `tests/unit/voice-media-server.test.ts` (12 tests, all passing) |
| Advisory | **GHSA-37g9-w4hg-h9qr** — memory exhaustion via unbounded automatic pong responses |

**Runtime exposure, precisely stated.** The worker accepts WebSocket connections at `/media`, so a
client that completes the handshake and then sends pings without reading pongs can drive the
process's memory up. The handshake is authenticated (`signMediaStreamToken`), so exploitation
requires a valid media token — this is a denial-of-service primitive available to an authenticated
peer, not an unauthenticated one. That is a lower severity in practice than the advisory's headline,
but it is real and it is in a deployable container.

**API surface the worker depends on**, checked against `ws` for the upgrade:

```
new WebSocketServer({ server, path })
wss.on("connection", …)
socket.on("message", …)
socket.send(…)
socket.close(code, reason)
socket.readyState / socket.OPEN
```

All are long-stable public APIs with no deprecation in the 8.x line. There is no use of
`ws` internals, no `perMessageDeflate` tuning, and no custom `WebSocket` subclass.

### 1.2 `next` — seven advisories, each assessed separately

All seven fall in `next@16.0.0 - 16.4.4`. Assessed individually because a single "moderate" label
hides very different reachability:

| # | GHSA | Subject | Reachable here? | Evidence |
|---|---|---|---|---|
| 1 | `GHSA-mfr8-8qww-v76h` | Info disclosure across root params via `unstable_cache()` | **no** | 0 occurrences of `unstable_cache` repo-wide |
| 2 | `GHSA-vc7v-qv4w-wrv8` | Cache leak across root param values in nested `use cache` | **no** | 0 occurrences of `'use cache'` repo-wide |
| 3 | `GHSA-rhh4-g77r-r9qj` | Cross-user cache disclosure/poisoning with binary args | **no** | depends on `use cache`; 0 occurrences |
| 4 | `GHSA-vvgp-ww4w-46vf` | Cache poisoning of shared fallback shells in Cache Components | **no** | depends on `use cache`; 0 occurrences |
| 5 | `GHSA-7qx7-33qx-rqx2` | SVG rejection bypass in image optimisation | **no, on the default config** | `dangerouslyAllowSVG` is **not set** in `next.config.*`, so the default (`false`) applies and remote SVGs are rejected. `remotePatterns` is `https://**` wide, so **this becomes reachable if `dangerouslyAllowSVG` is ever enabled** — flag for review |
| 6 | `GHSA-f3mh-rxg3-f5g2` | HttpOnly cookie exposure via internal response header (Edge runtime) | **no** | 0 routes declare `export const runtime = "edge"` |
| 7 | `GHSA-pc58-hwjq-p385` | Cross-client response injection in **self-hosted** apps forwarding fetched responses | **no** | deployed on Vercel (`vercel.json`, Vercel deployments in CI), not self-hosted |

**How the evidence was gathered** (reproducible):

```bash
grep -rn "unstable_cache\|'use cache'\|\"use cache\"" --include=*.ts --include=*.tsx app/ lib/ components/ | wc -l   # 0
grep -rln "export const runtime = ['\"]edge['\"]" app/ | wc -l                                                   # 0
grep -n "dangerouslyAllowSVG" next.config.*                                                                      # not set
```

So: four advisories depend on a caching API this codebase never uses; two depend on deployment or
runtime configurations it does not have; one is gated behind a config flag that is off. That is a
materially different risk picture from "seven moderate findings", and it is why `ws` matters more
than `next` here.

**This is not a waiver.** The advisories remain on the record, `npm audit` still fails, and the
`next` bump is still the correct end state. The assessment only establishes *urgency*.

---

## 2. The `ws` patch (ready to apply)

Artifact: `patches/0001-ws-8.23.1.patch` — **35 lines**, spanning one line in `package.json` and
8 lines in `package-lock.json`.

```
 package.json       |  2 +-     "ws": "^8.22.1"  →  "^8.23.1"
 package-lock.json  |  8 +-     version 8.22.1 → 8.23.1, integrity, and one resolved URL
```

Verified:

- `patch -p1 --dry-run` against a clean `git archive` of HEAD: **applies cleanly**.
- The regenerated lockfile resolves **`node_modules/ws` to 8.23.1** and changes **nothing else** —
  every differing lockfile line mentions `ws`, `8.22` or `8.23`.
- `npm audit --omit=dev` after the bump: **high 1 → 0**, `next` moderate remains. The high finding
  is eliminated by this patch alone.

**Compatibility.** `^8.23.1` is a minor bump inside major 8. No breaking change is documented for
8.22 → 8.23, and the worker uses only stable APIs (§1.1). `jsdom`'s `^8.18.0` and
`puppeteer-core`'s `^8.21.3` are both satisfied by the single hoisted 8.23.1, so the dev consumers
need no change and no second copy is introduced.

**Regression requirement before merge of the patch PR:**

| Check | Requirement |
|---|---|
| `npx vitest run tests/unit/voice-media-server.test.ts` | **12/12** — this suite opens a real WebSocket and is the direct test of the upgraded library |
| `npx tsc --noEmit` | still exactly 2 pre-existing TS2307 |
| Full unit + security suites | unchanged counts |
| `npm audit --omit=dev` | 0 high |

**Rollback.** Revert the two-line diff and redeploy the previous image. No schema, data or runtime
state is involved.

---

## 3. The `next` upgrade (not patched; proposed)

- Target: **`next@16.4.6`** (16.4.5 is the first release outside the advisory range; 16.4.6 is the
  current patch). Staying on the 16.4 line keeps the change a patch bump.
- Not supplied as a patch because it cannot be validated without a full build and test cycle, and
  it has no bearing on the `ws` risk. It should be its own PR.

**Regression requirements:** the established figures must be reproduced — unit 3,496/2, integration
1,121/20, security 397/397, `tsc` exactly 2 — plus `next build --webpack` succeeding apart from the
two known pre-existing type errors, and the dev harness routes returning 200. Re-verify that
`next-env.d.ts` churn is reverted (observed on this branch already).

---

## 4. Sequencing

1. **`ws` patch** — small, isolated, removes the only high finding, directly covered by an existing
   12-test suite. Recommended now.
2. **`next` upgrade** — separate PR, own regression run. Lower urgency given §1.2, but still due.

Do not combine them: the review argument for keeping this out of PR #157 applies equally to
combining them with each other.

---

## 5. Decision requested

> Approve a **separate** PR applying `patches/0001-ws-8.23.1.patch` (ws 8.22.1 → 8.23.1), subject
> to `voice-media-server` passing 12/12 and `npm audit --omit=dev` reporting 0 high.

Options:

- **A — apply the `ws` patch now, schedule `next`.** Recommended.
- **B — apply both together** in one dependency PR.
- **C — apply neither;** accept both advisories in writing with an expiry date. Defensible only if
  the voice media worker is not deployed anywhere, which the repository cannot establish — the
  container definition exists.
- **D — defer both** to a planned upgrade window, with the advisories staying disclosed in the main
  packet.

**Recommendation: A.** The `ws` exposure is real but narrow (authenticated DoS on an opt-in
worker), the fix is two lines plus a lockfile, and it is directly covered by tests that already
exist. `next` is lower urgency than its label suggests *provided* `dangerouslyAllowSVG` stays unset
— which is worth an explicit guard, and is raised as a follow-up below.

### 5.1 Follow-up worth its own ticket

`next.config.*` sets `remotePatterns: [{ protocol: "https", hostname: "**" }]` — the image optimiser
will fetch from **any** HTTPS host. Combined with `dangerouslyAllowSVG` being off, the SVG advisory
is currently blocked by one config default. Adding a test that asserts `dangerouslyAllowSVG` is not
enabled would convert that from a convention into a guardrail.

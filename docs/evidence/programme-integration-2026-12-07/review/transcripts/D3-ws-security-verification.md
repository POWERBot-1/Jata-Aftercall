# D3 — `ws` 8.22.1 → 8.23.1 verification

**Status: patch verified. Separate branch/PR NOT yet created — blocked, see bottom.**

## Target advisory

| Field | Value |
|---|---|
| Package | `ws` |
| Advisory | GHSA-37g9-w4hg-h9qr |
| Title | Memory exhaustion DoS via unbounded automatic pong responses |
| Severity | **high** (CVSS 7.5) |
| Affected range | `8.0.0 - 8.22.2` |
| Current in PR #157 | `^8.22.1` → resolves **8.22.1** (affected) |
| Patched | `^8.23.1` → resolves **8.23.1** |

Single import site in the codebase: `worker/voice-media/server.ts:15`
(`import { WebSocketServer, type WebSocket } from "ws"`).

## Patch

`patches/0001-ws-8.23.1.patch` — 10 changed lines across `package.json` and
`package-lock.json` (dependency spec in two places, plus the resolved version,
tarball URL and integrity hash). No other dependency is touched.

Applied to `226534f` with `git apply --check` first: hunk applied at offset 1
(clean, context-only drift from the added npm script). Then `npm install
--no-save --legacy-peer-deps` resolved `node_modules/ws` to **8.23.1**.

## Before / after on the patched tree

| Check | Before (PR #157) | After (`ws` 8.23.1) |
|---|---|---|
| `ws` entry in `npm audit` | present, high, range `8.0.0 - 8.22.2` | **absent** |
| `npm audit` totals | high **1**, critical 1, moderate 8 | high **0**, critical 1, moderate 8 |
| WebSocket tests (`voice-media-server.test.ts`) | 12 passed | **12 passed** |
| Security scan (`tests/security`) | 397 passed | **397 passed** |
| Unit regression (`tests/unit`) | 3546 passed / 2 failed | **3546 passed / 2 failed** |
| Same two failures? | `autopilot-execution-rollback-isolation`, `autopilot-phase1-hardening` | **yes — identical, pre-existing** |

The critical `cross-spawn` advisory is **unrelated and untouched**; it is not in
scope for this change and remains exactly as it was.

## Build — NOT TESTED

`npm run build` fails **before compiling application code**, in the Prisma client
generation step:

```
Error: request to https://binaries.prisma.sh/all_commits/6051973.../libquery_engine.so.node.sha256
failed, reason: Client network socket disconnected before secure TLS connection was established
```

This sandbox permits egress only to GitHub, the npm registry and PyPI;
`binaries.prisma.sh` is not reachable, so Prisma cannot download its native query
engine. The failure is identical with and without the patch, and it is not a
`ws` failure. A plain `npx next build` also fails earlier on a Turbopack/webpack
config conflict — the repo builds via `scripts/build.sh`. **The build gate is
therefore NOT TESTED in this environment and must be run in CI.** It is not
reported as passing.

## Restore

`package.json` and `package-lock.json` were restored with `git checkout --` and
verified byte-identical by SHA-256. PR #157's working tree is clean at `226534f`;
**no `ws` change has entered PR #157.**

## Next.js — still OPEN, and why it is not waived

`next` is installed at **16.4.2**; the advisory range is `16.0.0 - 16.4.4` (moderate). **Seven**
advisories are open, including *SVG rejection bypass in the image optimization*:
cache disclosure/poisoning (3), information disclosure across root params, HttpOnly cookie
exposure on the Edge runtime, and cross-client response injection when forwarding fetched
responses. Nothing in this PR changes any of them, and no patch is supplied for them.

The `remotePatterns` surface is stated as it is, not as a waiver:
`next.config.*` sets `remotePatterns: [{ protocol: "https", hostname: "**" }]`, so the image
optimiser will fetch from **any** HTTPS host. `dangerouslyAllowSVG` is **not set** (re-verified),
so the current default (`false`) rejects remote SVGs. That means the SVG advisory is gated **by
one config default, not by unreachability** — flipping that one flag would expose it. It is
recorded as an open finding for independent remediation, not as a satisfied control.

## Why the separate branch is BLOCKED

Creating the branch is not blocked technically — it is blocked by the *scope*
rule the owner set: work happens only on `arena/0e76ed7c-jata-aftercall`, and
this session may not create, switch to, or push any other branch. Producing the
`ws` branch would require violating that rule, so it is left to the owner to
create (the patch applies cleanly and the evidence above is the verification
set). This is recorded as **BLOCKED**, not folded into PR #157.

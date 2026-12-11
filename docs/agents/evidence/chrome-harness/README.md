# Local real-Chrome capture harness — sandbox capability record (2026-12-09)

Recorded because it changes what evidence can be produced without CI.

## What was established

| Step | Result |
|---|---|
| `@embedded-postgres/linux-x64@18.7.0-beta.19` from the npm registry | installed, but **unrunnable**: links against ICU 60, host has ICU 72; forcing the link fails with `undefined symbol: UCNV_TO_U_CALLBACK_STOP_60`. |
| Real PostgreSQL in this sandbox | **NOT AVAILABLE.** PostgreSQL work must run in CI. PGlite remains supplementary only and is not a substitute. |
| `@sparticuz/chromium@158.0.1` from the npm registry | extracted a genuine Chromium 158.0.8127.0 binary |
| NSS/NSPR libraries | supplied by the package's `al2023.tar.br` bundle (libnspr4, libnss3, libnssutil3, libsmime3, …) |
| `puppeteer-core@25.13.0` + that Chromium | **WORKS** — launched, set viewport, rendered, captured PNG |

## Reproduce

```bash
npm install --no-save @sparticuz/chromium@158.0.1
node -e "const m=require('@sparticuz/chromium');(m.default||m).executablePath().then(console.log)"  # -> /tmp/chromium

mkdir -p /tmp/chromium-libs
node -e "const z=require('zlib'),f=require('fs');f.writeFileSync('/tmp/al2023.tar',z.brotliDecompressSync(f.readFileSync('node_modules/@sparticuz/chromium/bin/al2023.tar.br')))"
tar xf /tmp/al2023.tar -C /tmp/chromium-libs

LD_LIBRARY_PATH=/tmp/chromium-libs/lib:/tmp/chromium-libs/lib64 \
  node -e "const p=require('puppeteer-core');(async()=>{const b=await p.launch({executablePath:'/tmp/chromium',headless:true,args:['--no-sandbox','--disable-gpu','--disable-dev-shm-usage','--disable-setuid-sandbox']});const g=await b.newPage();await g.setViewport({width:390,height:844});await g.setContent('<h1>probe</h1>');await g.screenshot({path:'/tmp/probe.png'});await b.close();})()"
```

## Consequence for the MOTION items

Six-viewport capture of a *rendered page* is now possible without CI. Two limits are recorded rather than
worked around:

1. Capturing the **actual application** needs a running server. `next build` cannot run here because
   `scripts/build.sh` runs a fail-closed `prisma generate` and `binaries.prisma.sh` is outside the egress
   allowlist. Application captures therefore still come from CI (`Real-Chrome six-viewport capture`,
   currently passing).
2. A capture produced by the implementation author is **not an independent inspection**. This harness
   produces evidence; it does not produce review.

No capture in this directory is represented as historical. Anything produced on or after 2026-12-09 is
newly created and must be dated as such.

# CI six-viewport authenticated capture — retrievable evidence record

Recorded 2026-12-09 against head `88af69ca2134547acc7871f09ff1ebda872ba31e`.

## Why this file exists

The programme items that depend on six-viewport inspection (ADMIN-015, MOTION-014, MOTION-017) had no
retrievable evidence on this head. This records what **is** retrievable through `api.github.com`, so a
reviewer can check the claim without trusting this document.

## The capture job

Workflow `.github/workflows/premium-screenshots.yml`, job
**"Real-Chrome six-viewport capture on a disposable database"**, on head `88af69ca`.

- Runs a real Chrome against a local production build seeded into a **disposable** PostgreSQL database.
- Authenticates through the public sign-in form with an ephemeral generated fixture password
  (`DEMO_FIXTURE_PASSWORD`, 32 random bytes per run). No production credentials, no production target.
- Captures the six owner-mandated viewports: 320x568, 360x800, 390x844, 430x932, 768x1024, 1366x768.
- Routes: `/`, `/login`, `/register`, `/forgot-password`, `/dashboard`, `/dashboard/ai`,
  `/dashboard/autopilot`, `/dashboard/studio`, `/dashboard/pos`.

## Retrieved result

Check-run `148453255015`, conclusion **success**. The job publishes its totals as a check-run
annotation, which is retrievable even though the Actions log blobs are not:

```
notice :: Evidence totals (run 48346031717) :: PASS=595 FAIL=0 exit=0
```

Reproduce:

```bash
gh api repos/POWERBot-1/Jata-Aftercall/check-runs/148453255015/annotations
```

The image artifacts (`premium-screenshots-159`, 22,874,782 bytes, and `erp-visual-159`, 4,135,895
bytes) exist and are listed by the API, but their zip download redirects to
`productionresultssa*.blob.core.windows.net`, which this execution environment cannot reach. That is a
**retrieval** limit of the authoring sandbox, not an absence of evidence: a reviewer with normal
network access can download them from the run page.

## What this does and does not establish

**Does:** six-viewport screenshots of the authenticated application were produced by real Chrome on a
disposable database for this exact head, and the capture job's own 595 objective assertions passed.

**Does not:** constitute independent inspection. The job captured and measured; nobody other than the
implementation author has reviewed those images. ADMIN-015 and MOTION-014 require that review, and it
remains BLOCKED pending a reviewer who is not the author.

**Does not:** establish the motion recording requirement. No workflow in this repository produces
authenticated before/after recordings.

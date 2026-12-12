#!/usr/bin/env node
// Uses real authenticated canonical Website Studio HTTP generation, versioned draft save,
// preview and publication. Only the seeded disposable CI database is modified; entitlement
// is a synthetic fixture.
import puppeteer from 'puppeteer-core';
import { PrismaClient } from '@prisma/client';
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const base = new URL(process.env.BASE_URL || 'http://localhost:4100');
if (
  base.protocol !== 'http:' ||
  !['localhost', '127.0.0.1'].includes(base.hostname) ||
  base.port !== '4100' ||
  base.pathname !== '/' ||
  process.env.CI !== 'true' ||
  process.env.MOTION_ISOLATED !== '1' ||
  process.env.DATABASE_URL !== 'postgresql://jata:jata@localhost:5432/jata_e2e?schema=public' ||
  process.env.AUTH_SECRET !== 'interactive-business-e2e-test-secret'
) {
  throw Error('Refusing non-disposable CI');
}
const sha = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
if (sha !== process.env.EXPECTED_SHA) throw Error('HEAD mismatch');
const demoFixturePassword = process.env.DEMO_FIXTURE_PASSWORD;
if (!demoFixturePassword) throw Error('Missing ephemeral DEMO_FIXTURE_PASSWORD');

// All 10 canonical Website Studio theme preset families (matching lib/openpage/themePresets.ts)
const familyThemes = [
  { key: 'default', theme: { bg0: '#09090b', bg1: '#0f0f12', bg2: '#18181b', text0: '#fafafa', text1: '#a1a1aa', accent: '#22c55e', accentDim: '#16a34a' } },
  { key: 'ivory', theme: { bg0: '#fdfcfa', bg1: '#f5f3ef', bg2: '#edebe5', text0: '#1c1917', text1: '#44403c', accent: '#4f46e5', accentDim: '#4338ca' } },
  { key: 'clean', theme: { bg0: '#ffffff', bg1: '#f8f9fa', bg2: '#f1f3f5', text0: '#212529', text1: '#495057', accent: '#228be6', accentDim: '#1c7ed6' } },
  { key: 'sand', theme: { bg0: '#faf6f0', bg1: '#f3ede3', bg2: '#eae1d4', text0: '#26211c', text1: '#594e43', accent: '#c27803', accentDim: '#9f5f02' } },
  { key: 'amber', theme: { bg0: '#0c0a09', bg1: '#151210', bg2: '#1f1a17', text0: '#fafaf9', text1: '#a8a29e', accent: '#f59e0b', accentDim: '#d97706' } },
  { key: 'ocean', theme: { bg0: '#07111a', bg1: '#0c1926', bg2: '#132435', text0: '#f0f9ff', text1: '#94a3b8', accent: '#0ea5e9', accentDim: '#0284c7' } },
  { key: 'rose', theme: { bg0: '#120a0d', bg1: '#1c1015', bg2: '#27171e', text0: '#fff1f2', text1: '#fda4af', accent: '#f43f5e', accentDim: '#e11d48' } },
  { key: 'purple-haze', theme: { bg0: '#0c0914', bg1: '#141020', bg2: '#1d172e', text0: '#f5f3ff', text1: '#c4b5fd', accent: '#a855f7', accentDim: '#9333ea' } },
  { key: 'slate', theme: { bg0: '#0f172a', bg1: '#1e293b', bg2: '#334155', text0: '#f8fafc', text1: '#cbd5e1', accent: '#38bdf8', accentDim: '#0284c7' } },
  { key: 'forest', theme: { bg0: '#07110a', bg1: '#0d1c12', bg2: '#14291b', text0: '#f0fdf4', text1: '#a7f3d0', accent: '#10b981', accentDim: '#059669' } },
];
const sizes = [[320, 568], [360, 800], [390, 844], [430, 932], [768, 1024], [1366, 768]];
const out = 'motion-family-evidence';
mkdirSync(out, { recursive: true });
const prisma = new PrismaClient();
const rows = [];
const steps = [];
let browserVersion = 'unavailable';
const save = () =>
  writeFileSync(
    path.join(out, 'observations.json'),
    JSON.stringify(
      {
        sha,
        browser: browserVersion,
        rows,
        steps,
        limitations:
          'Synthetic isolated entitlement; real canonical Website Studio generation, draft and publishing. No independent review, baseline recording or full route coverage.',
      },
      null,
      2,
    ),
  );

const browser = await puppeteer.launch({
  executablePath: process.env.CHROME_PATH,
  headless: true,
  args: ['--no-sandbox', '--disable-dev-shm-usage'],
});
browserVersion = await browser.version();

let fixture;
try {
  fixture = await prisma.business.findUniqueOrThrow({
    where: { slug: 'marys-beauty-studio' },
    select: { id: true, ownerId: true, slug: true, name: true },
  });
  const plan = await prisma.planConfig.findUniqueOrThrow({ where: { key: 'INTERACTIVE_BUSINESS' } });
  // Replace only this seeded fixture's subscription in the disposable job database. No provider.
  await prisma.subscription.update({
    where: { businessId: fixture.id },
    data: {
      planId: plan.id,
      status: 'ACTIVE',
      expiresAt: new Date(Date.now() + 86400000 * 30),
      graceUntil: new Date(Date.now() + 86400000 * 33),
    },
  });
  await prisma.business.update({ where: { id: fixture.id }, data: { logoUrl: '/workspace/hero-workspace.jpg' } });

  const owner = await browser.newPage();
  await owner.goto(new URL('/login', base).href, { waitUntil: 'domcontentloaded' });
  const login = await owner.evaluate(async (password) => {
    const r = await fetch('/api/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'demo@jata.link', password }),
    });
    return r.status;
  }, demoFixturePassword);
  steps.push({ stage: 'login', status: login });
  if (login !== 200) throw Error(`fixture login failed HTTP ${login}`);

  const api = (url, method = 'GET', payload) =>
    owner.evaluate(
      async (url, method, payload) => {
        const r = await fetch(url, {
          method,
          headers: payload ? { 'content-type': 'application/json' } : {},
          body: payload ? JSON.stringify(payload) : undefined,
          cache: 'no-store',
        });
        return { status: r.status, body: await r.json().catch(() => null) };
      },
      url,
      method,
      payload,
    );

  // Seed a sample product through the application's API.
  const product = await api('/api/products', 'POST', {
    businessId: fixture.id,
    name: 'Fictional sample balm',
    basePriceKES: 450,
    isActive: true,
  });
  steps.push({ stage: 'sample-product', status: product.status });
  if (![200, 201].includes(product.status)) throw Error(`sample product failed: ${product.status}`);

  // Open canonical Website Studio to initialize default StudioWebsite cleanly.
  const studioResp = await owner.goto(new URL(`/dashboard/businesses/${fixture.id}/studio`, base).href, {
    waitUntil: 'domcontentloaded',
    timeout: 45000,
  });
  steps.push({ stage: 'open-studio', status: studioResp?.status() ?? null });
  const defaultSite = await prisma.studioWebsite.findFirstOrThrow({
    where: { businessId: fixture.id, isDefault: true },
    select: { id: true },
  });

  // Generate a real canonical Website Studio config via POST /api/studio/openpage/native-generate.
  const generated = await api('/api/studio/openpage/native-generate', 'POST', {
    websiteId: defaultSite.id,
    prompt: 'Luxury Nairobi beauty studio showcasing skincare products, studio gallery, customer reviews, FAQ, and booking contact.',
    mode: 'generate',
  });
  steps.push({
    stage: 'generate',
    status: generated.status,
    blocks: generated.body?.config?.blocks?.length ?? 0,
  });
  if (generated.status !== 200 || !Array.isArray(generated.body?.config?.blocks) || generated.body.config.blocks.length === 0) {
    throw Error(`native-generate failed ${generated.status}: ${JSON.stringify(generated.body).slice(0, 400)}`);
  }
  const baseConfig = generated.body.config;

  for (const preset of familyThemes) {
    const family = preset.key;
    try {
      const existing = await prisma.openPageSiteDocument.findUnique({
        where: { websiteId: defaultSite.id },
        select: { draftVersion: true, publishedVersion: true },
      });
      const expectedDraftVersion = existing?.draftVersion ?? 0;
      const expectedPublishedVersion = existing?.publishedVersion ?? 0;
      const candidateConfig = {
        ...baseConfig,
        theme: { ...(baseConfig.theme || {}), ...preset.theme },
        templateFamily: family,
        motionPreference: 'motion',
      };

      const applied = await api('/api/studio/openpage/document', 'PUT', {
        websiteId: defaultSite.id,
        expectedDraftVersion,
        config: candidateConfig,
        source: `motion-family-${family}`,
      });
      steps.push({ family, stage: 'apply', status: applied.status, draftVersion: applied.body?.draftVersion });
      if (applied.status !== 200) throw Error(`apply ${family}: ${applied.status} ${JSON.stringify(applied.body).slice(0, 250)}`);

      for (const preview of [true, false]) {
        if (!preview) {
          const published = await api('/api/studio/openpage/publish', 'POST', {
            websiteId: defaultSite.id,
            expectedDraftVersion: applied.body.draftVersion,
            expectedPublishedVersion,
          });
          steps.push({ family, stage: 'publish', status: published.status, version: published.body?.version });
          if (published.status !== 200) {
            throw Error(`publish ${family}: ${published.status} ${JSON.stringify(published.body).slice(0, 400)}`);
          }
        }
        for (const [width, height] of sizes) {
          for (const reduced of [false, true]) {
            const p = preview ? owner : await browser.newPage();
            const route = `/b/${fixture.slug}${preview ? '?preview=draft' : ''}`;
            const row = {
              sha,
              browser: browserVersion,
              family,
              route,
              mode: preview ? 'authorized draft' : 'published',
              viewport: `${width}x${height}`,
              reduced,
            };
            try {
              await p.setViewport({ width, height, deviceScaleFactor: 1 });
              await p.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: reduced ? 'reduce' : 'no-preference' }]);
              const response = await p.goto(new URL(route, base).href, { waitUntil: 'domcontentloaded', timeout: 45000 });
              row.status = response?.status() ?? null;
              await p
                .waitForFunction(() => Boolean(document.querySelector('.openpage-public-root')?.dataset.renderMode), {
                  timeout: 10000,
                })
                .catch(() => {});
              row.observation = await p.evaluate(() => {
                const r = document.querySelector('.openpage-public-root');
                const ts = [...(r?.querySelectorAll('[data-motion-recipe]') || [])];
                return {
                  family: r?.dataset.templateFamily,
                  mode: r?.dataset.renderMode,
                  reason: r?.dataset.motionReason,
                  engine: r?.dataset.motionEngine,
                  probes: r?.querySelectorAll('[data-motion-probe]').length,
                  targets: ts.length,
                  played: ts.filter((e) => e.dataset.motionPlayed).length,
                  overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
                };
              });
              const name = `${family}-${preview ? 'draft' : 'published'}-${width}x${height}-${reduced ? 'reduced' : 'normal'}.jpg`;
              await p.screenshot({ path: path.join(out, name), type: 'jpeg', quality: 45, fullPage: true });
              row.screenshot = name;
              row.result =
                row.status === 200 &&
                row.observation.family === family &&
                row.observation.probes === 1 &&
                (!reduced || row.observation.mode === 'lite')
                  ? 'OBSERVED'
                  : 'FAIL';
            } catch (e) {
              row.result = 'ERROR';
              row.error = String(e).slice(0, 400);
            }
            rows.push(row);
            save();
            if (!preview) await p.close();
          }
        }
      }
    } catch (e) {
      steps.push({ family, stage: 'ERROR', error: String(e).slice(0, 400) });
      save();
    }
  }
} catch (e) {
  steps.push({ stage: 'BLOCKED', error: String(e).slice(0, 800) });
} finally {
  save();
  await browser.close();
  await prisma.$disconnect();
}

const summary = {
  sha,
  browser: browserVersion,
  expected: familyThemes.length * 2 * 6 * 2,
  rows: rows.length,
  observed: rows.filter((r) => r.result === 'OBSERVED').length,
  failures: rows.filter((r) => r.result !== 'OBSERVED').length,
  provisioningErrors: steps.filter((s) => s.stage === 'ERROR' || s.stage === 'BLOCKED').slice(0, 10),
};
console.log(`::notice title=Generated family evidence::${JSON.stringify(summary)}`);
if (summary.rows !== summary.expected || summary.failures || summary.provisioningErrors.length) process.exitCode = 1;

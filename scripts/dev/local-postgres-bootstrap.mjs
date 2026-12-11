#!/usr/bin/env node
/**
 * Prepare an isolated PGlite data directory for the local PostgreSQL harness.
 *
 * Applies the repository's committed migration chain in filename order — the same order
 * `prisma migrate deploy` uses — so the harness serves the real schema, not a hand-written
 * approximation. Idempotent: migrations already recorded in `_local_harness_migrations` are
 * skipped.
 *
 * This writes NO application data and connects to no external database. It refuses to touch
 * a directory that is currently served by a running harness (a live `postmaster.pid`).
 *
 * Usage:
 *   node scripts/dev/local-postgres-bootstrap.mjs --data-dir .cache/pgdata [--reset] [--status]
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

function arg(name, fallback) {
  const index = process.argv.indexOf(`--${name}`);
  if (index === -1) return fallback;
  const value = process.argv[index + 1];
  return value && !value.startsWith("--") ? value : true;
}

const dataDir = resolve(String(arg("data-dir", ".cache/pgdata")));
const reset = Boolean(arg("reset", false));
const statusOnly = Boolean(arg("status", false));

const pidFile = resolve(dataDir, "postmaster.pid");
if (existsSync(pidFile)) {
  console.error(
    `BLOCKED: ${pidFile} exists, so a harness may still be serving this directory.\n` +
      "Stop the harness first; applying migrations underneath a running server corrupts it.",
  );
  process.exit(2);
}

const pgliteEntry = resolve("node_modules/@electric-sql/pglite/dist/index.js");
if (!existsSync(pgliteEntry)) {
  console.error("BLOCKED: @electric-sql/pglite is not installed. Run npm install --no-save @electric-sql/pglite@0.5.14");
  process.exit(2);
}
const { PGlite } = await import(pathToFileURL(pgliteEntry).href);

if (reset) {
  rmSync(dataDir, { recursive: true, force: true });
  console.log(`[bootstrap] removed ${dataDir}`);
}
mkdirSync(dataDir, { recursive: true });

const db = await PGlite.create(dataDir);
await db.exec(`CREATE TABLE IF NOT EXISTS _local_harness_migrations (
  name TEXT PRIMARY KEY,
  applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
)`);
const applied = new Set(
  (await db.query("SELECT name FROM _local_harness_migrations")).rows.map((row) => row.name),
);

const migrations = readdirSync("prisma/migrations", { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map((entry) => entry.name)
  .sort();

if (statusOnly) {
  const missing = migrations.filter((name) => !applied.has(name));
  console.log(`[bootstrap] applied=${applied.size} pending=${missing.length}`);
  if (missing.length) console.log(missing.join("\n"));
  await db.close();
  process.exit(missing.length ? 1 : 0);
}

let count = 0;
for (const name of migrations) {
  if (applied.has(name)) continue;
  const file = resolve("prisma/migrations", name, "migration.sql");
  if (!existsSync(file)) continue;
  try {
    await db.exec(readFileSync(file, "utf8"));
    await db.query("INSERT INTO _local_harness_migrations (name) VALUES ($1) ON CONFLICT DO NOTHING", [name]);
    count += 1;
    console.log(`[bootstrap] applied ${name}`);
  } catch (error) {
    console.error(`[bootstrap] FAILED ${name}: ${String(error?.message ?? error).slice(0, 500)}`);
    await db.close();
    process.exit(1);
  }
}

const tables = await db.query(
  "SELECT count(*)::int AS n FROM information_schema.tables WHERE table_schema = 'public' AND table_name <> '_local_harness_migrations'",
);
const version = await db.query("select version() as v");
console.log(`[bootstrap] ${version.rows[0].v}`);
console.log(`[bootstrap] applied ${count} new migration(s); ${tables.rows[0].n} application tables in ${dataDir}`);
await db.close();

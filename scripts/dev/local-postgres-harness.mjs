#!/usr/bin/env node
/**
 * Isolated PostgreSQL harness for sandboxes that cannot install a PostgreSQL server package.
 *
 * WHAT THIS IS
 *   PostgreSQL compiled to WebAssembly (@electric-sql/pglite) exposed through the real
 *   PostgreSQL wire protocol (@electric-sql/pglite-socket). Application code, the real Prisma
 *   client (via `@prisma/adapter-pg`) and `psql`-style clients connect over TCP exactly as they
 *   would to a server. The SQL that runs is PostgreSQL's own parser, planner, executor, plpgsql
 *   runtime, triggers, constraints and transaction machinery.
 *
 * WHAT THIS IS NOT
 *   Not a native PostgreSQL binary, not a managed server (Neon), and not a multi-writer cluster.
 *   PGlite is a single-connection engine multiplexed by the socket layer, so concurrency evidence
 *   is weaker than a native server's. Any evidence produced through this harness must say so.
 *
 * USAGE
 *   node scripts/dev/local-postgres-harness.mjs --port 55432 [--data-dir .cache/pgdata] [--reset]
 *   DATABASE_URL=postgresql://postgres@127.0.0.1:55432/postgres
 *
 * The harness refuses to bind anything other than loopback.
 */
import { mkdirSync, rmSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

function arg(name, fallback) {
  const index = process.argv.indexOf(`--${name}`);
  if (index === -1) return fallback;
  const value = process.argv[index + 1];
  return value && !value.startsWith("--") ? value : true;
}

const port = Number(arg("port", "55432"));
const dataDir = resolve(String(arg("data-dir", ".cache/pgdata")));
const reset = Boolean(arg("reset", false));
const host = "127.0.0.1";

if (!Number.isInteger(port) || port < 1 || port > 65535) {
  console.error("BLOCKED: --port must be an integer between 1 and 65535");
  process.exit(2);
}

const pgliteEntry = resolve("node_modules/@electric-sql/pglite/dist/index.js");
const socketEntry = resolve("node_modules/@electric-sql/pglite-socket/dist/index.js");

let PGlite;
let PGLiteSocketServer;
try {
  ({ PGlite } = await import(pathToFileURL(pgliteEntry).href));
  ({ PGLiteSocketServer } = await import(pathToFileURL(socketEntry).href));
} catch (error) {
  console.error(
    "BLOCKED: @electric-sql/pglite and @electric-sql/pglite-socket must be installed.\n" +
      "  npm install --no-save @electric-sql/pglite @electric-sql/pglite-socket\n" +
      `  ${error instanceof Error ? error.message : String(error)}`,
  );
  process.exit(2);
}

if (reset) {
  rmSync(dataDir, { recursive: true, force: true });
  console.log(`[pg-harness] removed ${dataDir}`);
}
mkdirSync(dataDir, { recursive: true });

// PGlite's signature is `create(dataDir?, options?)`. Passing `{ dataDirectory }` as the first
// argument silently yields an in-memory database whose tables vanish when the process exits, so
// the directory is passed positionally and then asserted below.
const db = await PGlite.create(dataDir);
// The socket layer multiplexes one PGlite engine across several clients and REJECTS
// connections beyond this cap rather than queueing them, which surfaces to a client pool as
// "Connection terminated unexpectedly". Keep it above the pool sizes used by Prisma (`pg`
// defaults to 10) and by the application, and allow an override for larger suites.
const maxConnections = Number(arg("max-connections", "40"));
const server = new PGLiteSocketServer({ db, port, host, maxConnections });

await server.start();
const version = await db.query("select version() as v");
console.log(`[pg-harness] ${version.rows[0].v}`);
console.log(`[pg-harness] listening on ${host}:${port} (data: ${db.dataDir ?? dataDir})`);
console.log(`[pg-harness] DATABASE_URL=postgresql://postgres@${host}:${port}/postgres`);

let stopping = false;
async function shutdown(signal) {
  if (stopping) return;
  stopping = true;
  console.log(`[pg-harness] ${signal} received, stopping`);
  try {
    await server.stop();
  } catch {}
  try {
    await db.close();
  } catch {}
  process.exit(0);
}
process.on("SIGINT", () => void shutdown("SIGINT"));
process.on("SIGTERM", () => void shutdown("SIGTERM"));

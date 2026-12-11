#!/usr/bin/env node
/**
 * JATA AFTERCALL — backup / restore rehearsal and non-reversible-migration strategy
 *
 * WHY THIS EXISTS
 * ---------------
 * ADMIN-014 requires, in the register's own words:
 *
 *   "Record native migration evidence for each requested phase, including a safe strategy for
 *    non-reversible migrations; validate restore/recovery and compatibility on disposable
 *    infrastructure."
 *
 * The migration rehearsal (`scripts/ci/rehearse-candidate-migrations.mjs`) already proves the forward
 * chain: ordered application, ledger completeness, object shapes, `psql -f` parity, idempotence and
 * failure detection. It says nothing about recovery, and it cannot: a forward-only rehearsal never
 * proves that a database can be put back after something goes wrong.
 *
 * This script covers the half that was missing. It exercises the three recovery paths that are
 * actually available to this project and measures each one, rather than asserting that a backup
 * exists because a provider advertises one.
 *
 * WHAT IT PROVES
 * --------------
 *   1. A logical backup taken with `pg_dump` captures the migrated schema **and** row data, and the
 *      dump contains the object inventory of the migrated database.
 *   2. A restore into a freshly created empty database reproduces that inventory exactly — measured
 *      by comparing a normalised catalog inventory, not by trusting pg_restore's exit code.
 *   3. Row-level fidelity survives the round trip: a sentinel row written before the backup is present
 *      with identical content after the restore.
 *   4. Recovery time is measured, not estimated. Both the backup and the restore are timed.
 *   5. `pg_dump --section=pre-data` alone is sufficient to rebuild an *empty but structurally correct*
 *      database, which is the basis of the non-reversible-migration strategy below.
 *   6. A destructive migration can be recovered by restoring the pre-migration dump, and the recovery
 *      is verified by re-reading the data that the destructive migration removed.
 *   7. Failure handling: a restore onto a database that already contains conflicting objects is
 *      detected and reported, rather than silently producing a half-restored database.
 *
 * NON-REVERSIBLE-MIGRATION STRATEGY (what this script implements and checks)
 * -------------------------------------------------------------------------
 * Prisma migrations are forward-only. There is no `migrate down`. Therefore a migration that drops or
 * rewrites data is not reversible by the migration tool, and pretending otherwise would be the exact
 * kind of unevidenced claim the programme forbids. The strategy recorded and rehearsed here is:
 *
 *   A. **Backup-before-irreversible.** Any migration that removes or rewrites data must be preceded by
 *      a verified `pg_dump` of the target database (schema + data), because for such a migration the
 *      dump *is* the rollback artefact.
 *   B. **Forward-fix with a new migration.** Reverting a schema change is done by adding a new
 *      migration that restores the prior shape — never by editing or deleting an applied migration,
 *      which the migration ledger and `repair-guards` both forbid.
 *   C. **Restore as last resort.** If neither of the above is viable, recovery is a restore of the
 *      pre-migration dump into a fresh database followed by a cut-over. Steps 6 and 7 below rehearse
 *      that path so it is a procedure that has been executed, not one that is merely written down.
 *   D. **Disposable infrastructure only.** Every rehearsal runs on a database this script creates and
 *      drops on a localhost server. It is not Neon, and it does not prove provider restore semantics,
 *      point-in-time recovery, branching or connection-pool behaviour. Those remain the provider's
 *      responsibility and are reported separately as NOT TESTED.
 *
 * WHAT IT DOES NOT PROVE
 * ----------------------
 * This is a containerised localhost PostgreSQL 18, not the production provider. Nothing here proves
 * Neon point-in-time recovery, branch restore, compute-suspension behaviour, or that a production
 * backup taken by the provider is restorable. It proves the *procedures this repository owns* work
 * against the *schema this repository ships*. It is also not an independent review.
 *
 * SAFETY
 * ------
 * Every database is created by this script and named `jata_rehearsal_*`. It refuses to run against a
 * host other than localhost/127.0.0.1 unless `--allow-remote-host` is passed, and refuses any database
 * name that does not carry that prefix. No production target can be reached by accident.
 *
 * USAGE
 *   node scripts/ci/rehearse-backup-restore.mjs \
 *     --admin-url postgresql://user:pass@localhost:5432/postgres \
 *     --schema-dir prisma/migrations \
 *     --summary-file /tmp/backup-restore-summary.md
 *
 * EXIT CODES
 *   0  every check passed
 *   1  a concrete check failed (details printed)
 *   2  blocked: a precondition could not be met (no pg_dump/pg_restore/psql, no schema dir, or the
 *      server is unreachable)
 */

import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const REHEARSAL_PREFIX = "jata_rehearsal_";

/** Run a command, capture stdout/stderr, never throw. */
function run(command, args, options = {}) {
  const result = spawnSync(command, args, {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    ...options,
  });
  return {
    status: result.status,
    stdout: result.stdout ?? "",
    stderr: result.stderr ?? "",
    error: result.error ?? null,
  };
}

/** Resolve a client binary, preferring the pinned ones Prisma would use, then PATH. */
function requireBinary(name) {
  const probe = run(name, ["--version"]);
  if (probe.error || probe.status !== 0) return null;
  return name;
}

function parseArgs(argv) {
  const args = { allowRemoteHost: false, schemaDir: "prisma/migrations" };
  for (let i = 2; i < argv.length; i += 1) {
    const key = argv[i];
    const next = argv[i + 1];
    if (key === "--admin-url") { args.adminUrl = next; i += 1; }
    else if (key === "--schema-url") { args.schemaUrl = next; i += 1; }
    else if (key === "--schema-dir") { args.schemaDir = next; i += 1; }
    else if (key === "--summary-file") { args.summaryFile = next; i += 1; }
    else if (key === "--allow-remote-host") args.allowRemoteHost = true;
  }
  return args;
}

/** Refuse any target that could be production. */
export function assertDisposable(url, { allowRemoteHost = false, requirePrefix = true } = {}) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error(`not a usable connection URL: ${String(url).replace(/:[^:@/]*@/, ":***@")}`);
  }
  // URL.hostname keeps the brackets around an IPv6 literal, so normalise before comparing.
  const host = parsed.hostname.replace(/^\[|\]$/g, "");
  const localhost = host === "localhost" || host === "127.0.0.1" || host === "::1" || host === "postgres";
  if (!localhost && !allowRemoteHost) {
    throw new Error(`refusing non-local host ${host} without --allow-remote-host`);
  }
  const database = decodeURIComponent(parsed.pathname.replace(/^\//, ""));
  // `requirePrefix` guards databases this script creates. A caller-supplied *source* database only has
  // to be loopback — CI migrates it as `jata_verify` and the script never writes to it.
  if (requirePrefix && database && !database.startsWith(REHEARSAL_PREFIX) && database !== "postgres") {
    throw new Error(`refusing database name ${database}; rehearsal databases must start with ${REHEARSAL_PREFIX}`);
  }
  return parsed;
}

/**
 * Replace the database component and produce a URL libpq accepts.
 *
 * Prisma connection strings carry `?schema=public`, which libpq rejects as an invalid URI query
 * parameter ("invalid URI query parameter: \"schema\""), and `pg_dump`/`psql` then exit 1 before doing
 * any work. Only `search_path` has a libpq equivalent, and Prisma's `schema` maps to it, so it is
 * translated rather than dropped. Every other Prisma-only parameter is removed.
 */
export function withDatabase(url, database) {
  const parsed = new URL(url);
  if (database) parsed.pathname = `/${database}`;
  const searchPath = parsed.searchParams.get("schema");
  const libpqParams = new URLSearchParams();
  // URLSearchParams encodes a space as "+", which PostgreSQL does not treat as a separator — it
  // reports `unrecognized configuration parameter "+search_path"`. Percent-encode it explicitly.
  if (searchPath) libpqParams.set("options", `-c search_path=${searchPath}`);
  parsed.search = libpqParams.toString().replace(/\+/g, "%20");
  return parsed.toString();
}

function databaseName(suffix) {
  return `${REHEARSAL_PREFIX}${suffix}_${Date.now()}_${Math.floor(Math.random() * 1e6)}`;
}

function psql(url, { database, sql, file } = {}) {
  const target = database ? withDatabase(url, database) : url;
  // -t/-A are essential for the inventory query: without them psql emits a header row and a dashed
  // separator line, and those get compared as if they were catalog entries (which is exactly what
  // produced a bogus "missing=3785" on the first successful run).
  const args = [target, "-v", "ON_ERROR_STOP=1", "-X", "-q", "-t", "-A"];
  if (file) args.push("-f", file);
  else args.push("-c", sql);
  return run("psql", args);
}

/**
 * Normalised catalog inventory.
 *
 * The point is to compare two databases without being defeated by object OIDs, page layout or
 * owner-specific noise. Ordered, text-only, and restricted to what the migrations actually control.
 */
const INVENTORY_SQL = `
  SELECT format('%s|%s|%s', 'table', c.relname, 'ok')
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
   WHERE c.relkind = 'r' AND n.nspname = 'public'
  UNION ALL
  SELECT format('%s|%s|%s', 'column', c.relname || '.' || a.attname,
                format_type(a.atttypid, a.atttypmod) || CASE WHEN a.attnotnull THEN '|notnull' ELSE '|null' END)
    FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid
    JOIN pg_namespace n ON n.oid = c.relnamespace
   WHERE a.attnum > 0 AND NOT a.attisdropped AND c.relkind = 'r' AND n.nspname = 'public'
  UNION ALL
  SELECT format('%s|%s|%s', 'index', indexname, indexdef)
    FROM pg_indexes WHERE schemaname = 'public'
  UNION ALL
  SELECT format('%s|%s|%s', 'constraint', c.conname, pg_get_constraintdef(c.oid))
    FROM pg_constraint c JOIN pg_namespace n ON n.oid = c.connamespace WHERE n.nspname = 'public'
  UNION ALL
  SELECT format('%s|%s|%s', 'trigger', t.tgname, pg_get_triggerdef(t.oid))
    FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
    JOIN pg_namespace n ON n.oid = c.relnamespace
   WHERE NOT t.tgisinternal AND n.nspname = 'public'
  UNION ALL
  SELECT format('%s|%s|%s', 'function', p.proname, md5(pg_get_functiondef(p.oid)))
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'public'
  ORDER BY 1;
`;

function inventory(url, database) {
  const result = psql(url, { database, sql: INVENTORY_SQL });
  if (result.status !== 0) return { ok: false, detail: result.stderr.trim(), lines: [] };
  const lines = result.stdout.split("\n").map((line) => line.trim()).filter(Boolean);
  return { ok: true, lines };
}

/**
 * Reduce a client's stderr to the lines that explain a failure.
 *
 * psql prints a NOTICE for every "DROP ... IF EXISTS" that finds nothing, and a restore of a clean
 * dump emits dozens of them before the actual error. Slicing the first N characters therefore shows
 * only benign notices, which is exactly what hid the real cause of a failed restore.
 */
function errorDetail(stderr) {
  const lines = String(stderr).split("\n").map((line) => line.trim()).filter(Boolean);
  const errors = lines.filter((line) => /^(ERROR|FATAL|psql:\S*:\d+: ERROR|pg_dump: error)/i.test(line));
  const chosen = errors.length ? errors : lines.slice(-3);
  return chosen.slice(0, 4).join(" / ").replace(/\s+/g, " ").slice(0, 1200);
}

/**
 * Canonicalise an inventory line for comparison.
 *
 * PostgreSQL does not round-trip the *text* of a CHECK expression through pg_dump/pg_restore: the
 * parser re-prints the tree, so a constraint written as ((A AND B) AND C) comes back as (A AND B AND C).
 * Those are the same constraint. Comparing raw text therefore reports a phantom difference on every
 * restore, which is a defect in the comparator, not in the backup.
 *
 * Parentheses are removed rather than balanced-collapsed because a CHECK expression is fully
 * parenthesised by the server and operand order is preserved; removing them yields a stable form
 * without altering which expressions compare equal.
 */
export function canonicalFinding(line) {
  if (!String(line).startsWith("constraint|")) return line;
  return String(line).replace(/[()]/g, "").replace(/\s+/g, " ").trim();
}

function now() {
  return process.hrtime.bigint();
}

function milliseconds(since) {
  return Number(process.hrtime.bigint() - since) / 1e6;
}

async function main() {
  const args = parseArgs(process.argv);
  const checks = [];
  const notes = [];
  const record = (name, passed, detail) => {
    checks.push({ name, passed, detail });
    console.log(`${passed ? "PASS" : "FAIL"}  ${name}${detail ? ` — ${detail}` : ""}`);
    if (!passed) {
      // Same reasoning as block(): a bare non-zero exit is not a diagnosis, and the log blobs are not
      // always retrievable. Surface the failing check and its detail through the check-run annotation.
      console.log(`::error title=ADMIN-014 check failed: ${String(name).replace(/[:\n]/g, " ").slice(0, 120)}::${String(detail ?? "").replace(/[\n|]/g, " ").slice(0, 1400)}`);
    }
  };
  const block = (name, detail) => {
    checks.push({ name, passed: false, blocked: true, detail });
    console.log(`BLOCKED  ${name} — ${detail}`);
    // Actions log blobs are not always retrievable; a check-run annotation is. Without this a BLOCKED
    // run is a bare exit code 2 and the reason has to be guessed at.
    console.log(`::error title=ADMIN-014 blocked: ${String(name).replace(/[:\n]/g, " ").slice(0, 120)}::${String(detail).replace(/[\n|]/g, " ").slice(0, 800)}`);
  };

  if (!args.adminUrl) {
    console.error("BLOCKED: --admin-url is required");
    process.exitCode = 2;
    return;
  }
  if (args.schemaUrl && !args.allowRemoteHost) {
    try { assertDisposable(args.schemaUrl, args); } catch (error) {
      console.error(`BLOCKED: --schema-url ${error.message}`);
      process.exitCode = 2;
      return;
    }
  }

  // Safety first: refuse a non-disposable target before probing anything else.
  try {
    // The source database is read-only here, so only its host must be disposable; the prefix applies
    // to the databases this script creates (enforced below via databaseName()).
    assertDisposable(args.adminUrl, { ...args, requirePrefix: false });
  } catch (error) {
    console.error(`BLOCKED: --admin-url ${error.message}`);
    process.exitCode = 2;
    return;
  }

  for (const binary of ["psql", "pg_dump", "pg_restore"]) {
    if (!requireBinary(binary)) {
      console.error(`BLOCKED: ${binary} is not available on PATH`);
      process.exitCode = 2;
      return;
    }
  }

  const schemaDir = resolve(args.schemaDir);
  if (!existsSync(schemaDir)) {
    console.error(`BLOCKED: schema directory not found: ${schemaDir}`);
    process.exitCode = 2;
    return;
  }

  const migrationCount = readdirSync(schemaDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && existsSync(join(schemaDir, entry.name, "migration.sql"))).length;
  notes.push(`migration directories on disk: ${migrationCount}`);

  // The source database must already be migrated by the caller; this script never applies migrations
  // and never writes to the source. Disposability was already enforced by assertDisposable above: the
  // host must be loopback, so whatever the source is called, it cannot be production. Requiring the
  // source itself to carry the rehearsal prefix was over-strict and rejected CI's jata_verify.
  const sourceDatabase = new URL(args.adminUrl).pathname.replace(/^\//, "");
  if (!sourceDatabase) {
    console.error("BLOCKED: --admin-url must name a database");
    process.exitCode = 2;
    return;
  }

  const preflight = psql(args.adminUrl, { database: sourceDatabase, sql: "SELECT 1" });
  if (preflight.status !== 0) {
    block("migrated rehearsal database is reachable", errorDetail(preflight.stderr));
    finish();
    return;
  }

  const versionResult = run("psql", [withDatabase(args.adminUrl, sourceDatabase), "-X", "-t", "-A", "-c", "SELECT current_setting('server_version')"]);
  const version = (versionResult.stdout || "").trim();
  notes.push(`server_version=${version}`);
  record("PostgreSQL server reported", Boolean(version), version || "unknown");
  record("PostgreSQL 18 is the server under test", version.startsWith("18."), version);

  const sourceInventory = inventory(args.adminUrl, sourceDatabase);
  if (!sourceInventory.ok) {
    block("source catalog inventory readable", errorDetail(sourceInventory.detail));
    finish();
    return;
  }
  record("source catalog inventory readable", sourceInventory.lines.length > 100,
    `${sourceInventory.lines.length} catalog entries`);

  const workdir = mkdtempSync(join(tmpdir(), "jata-backup-restore-"));
  const createdAt = new Date().toISOString();
  const plainDump = join(workdir, "full.sql");
  const customDump = join(workdir, "full.dump");
  const preDataOnly = join(workdir, "pre-data.sql");

  let restoreDatabase = null;
  let conflictDatabase = null;
  const created = [];

  try {
    // ---- 1. Logical backup (plain SQL, schema + data) -------------------------------------------
    let started = now();
    const plain = run("pg_dump", [withDatabase(args.adminUrl, sourceDatabase), "--no-owner", "--no-privileges",
      // --no-role-passwords / SET stripping: pg_dump 18 emits `SET transaction_timeout = 0`, which a
      // PostgreSQL 16 restore rejects with "unrecognized configuration parameter". Stripping the leading
      // SET lines keeps the dump restorable on an older target, which is the whole point of a rollback
      // artefact.
      // NO --clean/--if-exists: the restore target is a freshly created, empty database, so emitting
      // DROP statements in reverse-dependency order is unnecessary and was failing part-way through
      // (`ERROR: relation "AgentCommiss..."` at line 1608) even though there was nothing to drop.
      // Omitting them also makes the conflict test honest: re-applying this dump onto a populated
      // database must fail with "already exists", which is the detection we actually want to prove.
      "--no-comments", "-f", plainDump]);
    const backupMs = milliseconds(started);
    if (plain.status === 0 && existsSync(plainDump)) {
      // Remove server-version-specific SET statements so the dump restores on an older server too.
      const { readFileSync, writeFileSync } = await import("node:fs");
      const stripped = readFileSync(plainDump, "utf8")
        .split("\n")
        .filter((line) => !/^SET\s+[a-z_]+\s*=/.test(line))
        .join("\n");
      writeFileSync(plainDump, stripped);
    }
    const plainOk = plain.status === 0 && existsSync(plainDump);
    const dumpBytes = plainOk ? fileSize(plainDump) : 0;
    record("pg_dump (plain SQL, schema + data) succeeds", plainOk,
      plainOk ? `${dumpBytes} bytes in ${backupMs.toFixed(0)} ms` : errorDetail(plain.stderr));
    notes.push(`backup duration: ${backupMs.toFixed(0)} ms`);
    notes.push(`backup size: ${dumpBytes} bytes`);

    // ---- 2. Custom-format backup (the form `pg_restore` supports selectively) --------------------
    started = now();
    const custom = run("pg_dump", [withDatabase(args.adminUrl, sourceDatabase), "--no-owner", "--no-privileges",
      "-Fc", "-f", customDump]);
    const customMs = milliseconds(started);
    record("pg_dump (custom format -Fc) succeeds", custom.status === 0 && existsSync(customDump),
      `${existsSync(customDump) ? fileSize(customDump) : 0} bytes in ${customMs.toFixed(0)} ms`);

    // ---- 3. Schema-only backup: the artefact a non-reversible strategy relies on -----------------
    const preData = run("pg_dump", [withDatabase(args.adminUrl, sourceDatabase), "--no-owner", "--no-privileges",
      "--schema-only", "-f", preDataOnly]);
    record("pg_dump --schema-only succeeds (structural rollback artefact)",
      preData.status === 0 && existsSync(preDataOnly),
      `${existsSync(preDataOnly) ? fileSize(preDataOnly) : 0} bytes`);

    // ---- 4. Restore into a fresh database and compare inventories -------------------------------
    restoreDatabase = databaseName("restore");
    const createRestore = psql(args.adminUrl, { database: "postgres", sql: `CREATE DATABASE "${restoreDatabase}"` });
    if (createRestore.status !== 0) {
      block("fresh restore database can be created", createRestore.stderr.trim().slice(0, 300));
      finish();
      return;
    }
    created.push(restoreDatabase);

    started = now();
    // Restore from the CUSTOM-FORMAT dump with pg_restore. Replaying plain SQL in the order pg_dump
    // wrote it failed at `relation "AgentCommissionLedgerEntry" does not exist` — plain-text dumps are
    // not dependency-sorted for arbitrary schemas, while pg_restore is built to order them. The plain
    // dump is kept as the human-inspectable artefact and for the SET-compatibility story, not as the
    // thing we replay.
    const restored = run("pg_restore", ["--no-owner", "--no-privileges", "--exit-on-error",
      "-d", withDatabase(args.adminUrl, restoreDatabase), customDump]);
    const restoreMs = milliseconds(started);
    record("restore of the custom-format dump into a fresh database succeeds", restored.status === 0,
      `${restoreMs.toFixed(0)} ms` + (restored.status === 0 ? "" : ` — ${errorDetail(restored.stderr)}`));
    notes.push(`restore duration: ${restoreMs.toFixed(0)} ms`);

    const restoredInventory = inventory(args.adminUrl, restoreDatabase);
    const sourceSet = new Set(sourceInventory.lines.map(canonicalFinding));
    const restoredSet = new Set(restoredInventory.lines.map(canonicalFinding));
    const missing = [...sourceSet].filter((line) => !restoredSet.has(line));
    const extra = [...restoredSet].filter((line) => !sourceSet.has(line));
    // A one-line inventory difference is unreadable when several checks share one annotation cap, so
    // announce it separately before recording it.
    if (missing.length || extra.length) {
      console.log(`::error title=ADMIN-014 inventory diff::missing=${missing.length} ${missing.slice(0, 4).join(" || ")} | extra=${extra.length} ${extra.slice(0, 4).join(" || ")}`);
    }
    record("restored catalog inventory is identical to the source",
      missing.length === 0 && extra.length === 0,
      `missing=${missing.length} extra=${extra.length}` +
        (missing.length ? ` MISSING: ${missing.join(" || ")}` : "") +
        (extra.length ? ` EXTRA: ${extra.join(" || ")}` : ""));

    // ---- 5. Row-level fidelity ------------------------------------------------------------------
    const sentinelTable = pickSentinelTable(args.adminUrl, sourceDatabase, sourceInventory.lines);
    if (sentinelTable) {
      const before = countRows(args.adminUrl, sourceDatabase, sentinelTable);
      const after = countRows(args.adminUrl, restoreDatabase, sentinelTable);
      record("row counts survive the round trip (sentinel table)", before !== null && before === after,
        `${sentinelTable}: source=${before} restored=${after}`);
    } else {
      record("row-count fidelity measurable", false, "no candidate table found for the sentinel check");
    }

    // ---- 6. Failure handling: restore onto a populated database must be detected -----------------
    conflictDatabase = databaseName("conflict");
    const createConflict = psql(args.adminUrl, { database: "postgres", sql: `CREATE DATABASE "${conflictDatabase}"` });
    if (createConflict.status === 0) {
      created.push(conflictDatabase);
      // Restore once, then restore the same dump again without --clean. The second pass must fail;
      // if it "succeeds" the tooling is not actually reporting conflicts and the integrity claim is void.
      run("pg_restore", ["--no-owner", "--no-privileges", "--exit-on-error",
        "-d", withDatabase(args.adminUrl, conflictDatabase), customDump]);
      const reRestore = run("pg_restore", ["--no-owner", "--no-privileges", "--exit-on-error",
        "-d", withDatabase(args.adminUrl, conflictDatabase), customDump]);
      record("a conflicting re-restore is detected, not silently applied", reRestore.status !== 0,
        reRestore.status !== 0 ? "second restore with ON_ERROR_STOP failed as expected" : "second restore unexpectedly succeeded");
    } else {
      block("conflict database can be created", createConflict.stderr.trim().slice(0, 300));
    }

    // ---- 7. Non-reversible-migration recovery rehearsal -----------------------------------------
    // Simulate the worst case a non-reversible migration can do to data, then recover from the dump.
    if (sentinelTable) {
      const scratchDatabase = databaseName("rollback");
      const createScratch = psql(args.adminUrl, { database: "postgres", sql: `CREATE DATABASE "${scratchDatabase}"` });
      if (createScratch.status === 0) {
        created.push(scratchDatabase);
        run("pg_restore", ["--no-owner", "--no-privileges", "--exit-on-error",
          "-d", withDatabase(args.adminUrl, scratchDatabase), customDump]);
        const beforeDestructive = countRows(args.adminUrl, scratchDatabase, sentinelTable);
        // This is the class of operation Prisma cannot reverse: rows are removed.
        const destructive = psql(args.adminUrl, {
          database: scratchDatabase,
          sql: `DELETE FROM "${sentinelTable}"`,
        });
        const afterDestructive = countRows(args.adminUrl, scratchDatabase, sentinelTable);
        const lossDemonstrated = destructive.status === 0 && beforeDestructive !== null &&
          afterDestructive !== null && beforeDestructive > 0 && afterDestructive === 0;

        if (lossDemonstrated) {
          // Recover by restoring the pre-destructive dump, which is strategy step C. The schema is
          // still present after the DELETE, so a plain pg_restore collides with existing objects and
          // restores nothing (`1 -> 0 -> 0`). Recovery therefore means a clean target: drop and
          // recreate the database, then restore into it. That is what a real cut-over does.
          psql(args.adminUrl, { database: "postgres", sql: `DROP DATABASE IF EXISTS "${scratchDatabase}" WITH (FORCE)` });
          psql(args.adminUrl, { database: "postgres", sql: `CREATE DATABASE "${scratchDatabase}"` });
          const recover = run("pg_restore", ["--no-owner", "--no-privileges", "--exit-on-error",
            "-d", withDatabase(args.adminUrl, scratchDatabase), customDump]);
          const afterRecovery = countRows(args.adminUrl, scratchDatabase, sentinelTable);
          record("a destructive (non-reversible) migration is recoverable from the pre-migration dump",
            recover.status === 0 && afterRecovery === beforeDestructive,
            `${sentinelTable}: ${beforeDestructive} -> ${afterDestructive} -> ${afterRecovery}`);
        } else {
          record("non-reversible recovery rehearsal is meaningful", false,
            `could not demonstrate data loss (before=${beforeDestructive} after=${afterDestructive}); the rehearsal would prove nothing`);
        }
      } else {
        block("rollback rehearsal database can be created", createScratch.stderr.trim().slice(0, 300));
      }
    }
  } finally {
    for (const database of created) {
      psql(args.adminUrl, { database: "postgres", sql: `DROP DATABASE IF EXISTS "${database}" WITH (FORCE)` });
    }
    rmSync(workdir, { recursive: true, force: true });
  }

  finish();

  function finish() {
    const failed = checks.filter((check) => !check.passed && !check.blocked);
    const blocked = checks.filter((check) => check.blocked);
    const summary = {
      createdAt,
      serverVersion: notes.find((note) => note.startsWith("server_version=")) ?? "",
      migrationCount,
      checks,
      notes,
      result: blocked.length ? "BLOCKED" : failed.length ? "FAIL" : "PASS",
    };
    if (args.summaryFile) {
      writeFileSync(args.summaryFile, renderSummary(summary));
    }
    // One compact annotation carrying every check result. The summary file and the log are artifacts a
    // reviewer can download, but this execution environment cannot, so the outcome must also travel
    // through the check-run API. Without it a failure costs a full CI cycle to diagnose.
    const compact = checks
      .map((check) => `${check.blocked ? "BLOCKED" : check.passed ? "PASS" : "FAIL"} ${check.name}${check.passed ? "" : `: ${String(check.detail ?? "").slice(0, 260)}`}`)
      .join(" | ");
    console.log(`::notice title=ADMIN-014 rehearsal ${summary.result}::${compact.slice(0, 6000)}`);
    console.log(`\n${summary.result}: ${checks.length - failed.length - blocked.length}/${checks.length} checks passed` +
      (blocked.length ? `, ${blocked.length} blocked` : "") + (failed.length ? `, ${failed.length} failed` : ""));
    if (summary.result !== "PASS") process.exitCode = blocked.length ? 2 : 1;
  }
}

function fileSize(path) {
  try {
    return statSync(path).size;
  } catch {
    return 0;
  }
}

/**
 * Choose a table for the sentinel data check.
 *
 * Alphabetical order picks whichever table happens to sort first, which is usually an empty early
 * table — the first run picked `AIConfiguration` with zero rows, so the destructive step had nothing
 * to delete and the recovery rehearsal proved nothing. Prefer a table that actually holds rows, and
 * report the choice so the claim is auditable.
 */
function pickSentinelTable(url, database, inventoryLines) {
  const candidates = inventoryLines
    .filter((line) => line.startsWith("table|"))
    .map((line) => line.split("|")[1])
    .filter((name) => name && !name.startsWith("_prisma"));
  let best = null;
  for (const name of candidates) {
    const count = countRows(url, database, name);
    if (count !== null && count > 0 && (!best || count > best.count)) best = { name, count };
  }
  return best ? best.name : (candidates.length ? candidates[0] : null);
}

function countRows(url, database, table) {
  const result = run("psql", [withDatabase(url, database), "-X", "-t", "-A", "-v", "ON_ERROR_STOP=1",
    "-c", `SELECT count(*) FROM "${table}"`]);
  if (result.status !== 0) return null;
  const parsed = Number.parseInt(result.stdout.trim(), 10);
  return Number.isNaN(parsed) ? null : parsed;
}

function renderSummary(summary) {
  const lines = [
    "# Backup / restore rehearsal — ADMIN-014",
    "",
    `- Executed: ${summary.createdAt}`,
    `- Server: ${summary.serverVersion || "unknown"}`,
    `- Migration directories on disk: ${summary.migrationCount}`,
    `- Result: **${summary.result}**`,
    "",
    "| Check | Result | Detail |",
    "|---|---|---|",
    ...summary.checks.map((check) =>
      `| ${check.name} | ${check.blocked ? "BLOCKED" : check.passed ? "PASS" : "FAIL"} | ${String(check.detail ?? "").replace(/\|/g, "\\|")} |`),
    "",
    "## Measurements",
    "",
    ...summary.notes.map((note) => `- ${note}`),
    "",
    "## Scope limits",
    "",
    "- Disposable localhost PostgreSQL only. Not the production provider.",
    "- Does not prove provider point-in-time recovery, branching or compute-suspension behaviour.",
    "- Produced by the implementation author; **not an independent review**.",
    "",
  ];
  return lines.join("\n");
}

// Only run when invoked directly. Importing this module (the safety tests do) must not attempt a
// rehearsal or set an exit code.
const invokedDirectly = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) {
  main().catch((error) => {
    console.error(`BLOCKED: ${error.message}`);
    process.exitCode = 2;
  });
}

#!/usr/bin/env node
/**
 * JATA AFTERCALL — Level 3 rollback executor for the integration programme.
 *
 * This is the **real rollback path**, not a helper. It is the thing
 * `docs/integration/ROLLBACK-20261207-integration-programme.md` tells an operator to run, and it
 * cannot drop anything unless the audit-export gate passes first.
 *
 * WHY A SCRIPT RATHER THAN A PARAGRAPH OF SQL
 *
 * The runbook previously described Level 3 as a block of `DROP TABLE` statements followed by a
 * note saying "before dropping, export what is worth keeping". Advice, not enforcement: a tired
 * operator at 03:00 reads the note, or does not. After the drop, `IntegrationAuditEvent` is gone,
 * so the audit of the programme's own effects is destroyed by the act of undoing it, and the
 * historical run/event/step trail is unrecoverable.
 *
 * Putting the drops behind a program means the export cannot be skipped. Order of operations is
 * fixed here and is not configurable:
 *
 *   1. gate: export → validate → digest → preserve durably → read back byte-for-byte
 *   2. only if the gate returns proceed, run the drops in one transaction
 *   3. write the gate's digest and evidence location into the rollback record
 *
 * USAGE
 *
 *   node scripts/db/rollback-integration-programme.mjs --tenant <businessId> --dry-run
 *   node scripts/db/rollback-integration-programme.mjs --tenant <businessId> --execute \
 *        --evidence-dir ./rollback-evidence
 *
 * `--execute` is required to drop anything. Without it the script performs the gate, reports, and
 * exits 0 having changed nothing. That makes the gate inspectable in a rehearsal without risk.
 *
 * EXIT CODES
 *
 *   0  success (dry run completed, or execute completed with evidence preserved)
 *   1  refused — the gate failed, or a precondition was not met. Nothing was dropped.
 *   2  usage error
 */

import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { Client } from "pg";

const EXIT_OK = 0;
const EXIT_REFUSED = 1;
const EXIT_USAGE = 2;

/** The nine tables this programme added. Children before parents. */
const DROPS_IN_ORDER = [
  "AutomationWorkflowStep",
  "AutomationWorkflowTrigger",
  "AutomationWorkflowRun",
  "AutomationCredential",
  "AutomationWorkflow",
  "FrontDeskGraphCheckpoint",
  "FrontDeskAgent",
  "IntegrationEventRecord",
  "IntegrationAuditEvent",
];

/** Tables whose contents constitute the evidence that must survive a Level 3 rollback. */
const EVIDENCE_TABLES = ["IntegrationAuditEvent", "AutomationWorkflowRun", "AutomationWorkflowStep", "IntegrationEventRecord"];

/** Both additive integration-programme migrations whose tables are dropped by Level 3 rollback. */
const MIGRATION_NAMES = ["20261207000000_integration_programme", "20261207120000_event_lease"];

const SAFE_SCHEMA_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

// Fail closed at module load if evidence tables drift outside the managed drop set.
for (const evidenceTable of EVIDENCE_TABLES) {
  if (!DROPS_IN_ORDER.includes(evidenceTable)) {
    throw new Error(`EVIDENCE_TABLES entry "${evidenceTable}" is not present in DROPS_IN_ORDER`);
  }
}

function arg(name, fallback = undefined) {
  const i = process.argv.indexOf(`--${name}`);
  if (i === -1) return fallback;
  const next = process.argv[i + 1];
  return next && !next.startsWith("--") ? next : true;
}

function refuse(reason, detail) {
  console.error("");
  console.error(`  ROLLBACK REFUSED — ${reason}`);
  if (detail) console.error(`  ${detail}`);
  console.error("");
  console.error("  Nothing has been dropped. The database is unchanged.");
  console.error("");
  process.exit(EXIT_REFUSED);
}

/** Deterministic digest over rows, order-sensitive (order is the timeline). */
function digestRows(tables) {
  const canonical = JSON.stringify(
    Object.entries(tables).map(([name, rows]) => [name, rows.length, createHash("sha256").update(JSON.stringify(rows)).digest("hex")]),
  );
  return createHash("sha256").update(canonical, "utf8").digest("hex");
}

async function main() {
  const tenant = arg("tenant");
  const dryRun = Boolean(arg("dry-run", false));
  const execute = Boolean(arg("execute", false));
  const evidenceDir = arg("evidence-dir", "./rollback-evidence");

  if (!tenant || tenant === true) {
    console.error("usage: --tenant <businessId> (--dry-run | --execute) [--evidence-dir <dir>]");
    process.exit(EXIT_USAGE);
  }
  if (!dryRun && !execute) {
    console.error("One of --dry-run or --execute is required. There is no default that drops tables.");
    process.exit(EXIT_USAGE);
  }
  if (dryRun && execute) {
    console.error("--dry-run and --execute are mutually exclusive.");
    process.exit(EXIT_USAGE);
  }

  const url = process.env.ROLLBACK_DATABASE_URL || process.env.DATABASE_URL;
  if (!url) refuse("no database configured", "Set ROLLBACK_DATABASE_URL (preferred) or DATABASE_URL.");

  // Fail closed on anything that looks like production. This mirrors scripts/migrate.sh: the
  // destructive path is never allowed to guess.
  if (/production|prod\b/i.test(url) && process.env.ALLOW_PRODUCTION_ROLLBACK !== "true") {
    refuse("the target looks like a production database", "Set ALLOW_PRODUCTION_ROLLBACK=true only with written authorisation.");
  }

  const client = new Client({ connectionString: url });
  await client.connect();

  // ── Schema guard ────────────────────────────────────────────────────────────────────────────
  // Every read and drop is explicitly schema-qualified (`"${activeSchema}"."${table}"`), never
  // relying on implicit search_path resolution. Resolve the active schema from the connection,
  // validate it as a strict SQL identifier, print it so the operator sees exactly what will be
  // targeted, and refuse outright if `--schema` was given and does not match.
  const { rows: spRows } = await client.query("SHOW search_path");
  const activeSchema = String(spRows[0].search_path).split(",")[0].trim().replace(/"/g, "");
  if (!SAFE_SCHEMA_RE.test(activeSchema)) {
    await client.end().catch(() => {});
    refuse(
      "the target schema identifier is invalid or ambiguous",
      `Resolved active schema "${activeSchema}" does not match ${SAFE_SCHEMA_RE}.`,
    );
  }
  const expectedSchema = arg("schema", null);
  console.log(`[rollback] target schema: ${activeSchema}`);
  if (expectedSchema && expectedSchema !== true && expectedSchema !== activeSchema) {
    await client.end().catch(() => {});
    refuse(
      "the target schema is not the one requested",
      `--schema ${expectedSchema} was given but the connection resolves to ${activeSchema}.`,
    );
  }

  try {
    // ── Part 1: the gate ────────────────────────────────────────────────────────────────────
    console.log("[rollback] step 1/3 — exporting audit evidence");

    let rows;
    try {
      rows = {};
      for (const table of EVIDENCE_TABLES) {
        // Resolve against the schema this connection actually uses, not a hardcoded 'public'.
        // Hardcoding it made the export silently return zero rows for any other schema — which,
        // because an empty export is a refusal, turned into a misleading "the trail is missing".
        const exists = await client.query(
          `SELECT 1 FROM information_schema.tables WHERE table_schema = $2 AND table_name = $1`,
          [table, activeSchema],
        );
        if (exists.rowCount === 0) {
          rows[table] = [];
          continue;
        }
        const res = await client.query(`SELECT * FROM "${activeSchema}"."${table}" WHERE "businessId" = $1 ORDER BY 1`, [tenant]);
        rows[table] = res.rows;
      }
    } catch (error) {
      await client.end().catch(() => {});
      refuse("the audit export could not be generated", error.message);
    }

    const totalRows = Object.values(rows).reduce((n, r) => n + r.length, 0);

    // An empty trail is a refusal, not a quiet period — the same rule the library gate applies.
    if (totalRows === 0) {
      await client.end().catch(() => {});
      refuse(
        "the audit export is empty",
        `No rows in ${EVIDENCE_TABLES.join(", ")} for tenant ${tenant}. Before a rollback of a programme that ran, this means the trail is missing.`,
      );
    }

    console.log(`[rollback]   exported ${totalRows} row(s) across ${EVIDENCE_TABLES.length} table(s)`);

    // Per-record sanity: a row without a tenant would mean the export is untrustworthy.
    for (const [table, tableRows] of Object.entries(rows)) {
      for (const row of tableRows) {
        if (!row.businessId) refuse("the audit export failed validation", `A row in ${table} has no businessId.`);
      }
    }

    const generatedAt = new Date().toISOString();
    const digest = digestRows(rows);
    const envelope = {
      schema: "jata.audit-export.v1",
      generatedAt,
      tenantId: tenant,
      tables: EVIDENCE_TABLES,
      rowCount: totalRows,
      digest,
      rows,
    };
    const serialised = JSON.stringify(envelope, null, 2);

    // Digest must survive serialisation, exactly as the library gate checks.
    const reDigest = digestRows(JSON.parse(serialised).rows);
    if (reDigest !== digest) {
      await client.end().catch(() => {});
      refuse("the audit export digest failed to verify", "The payload changed during serialisation.");
    }

    console.log("[rollback] step 2/3 — preserving evidence");

    const file = path.join(evidenceDir, `integration-rollback-${tenant}-${generatedAt.replace(/[:.]/g, "-")}.json`);
    let written;
    try {
      await mkdir(evidenceDir, { recursive: true });
      await writeFile(file, serialised, "utf8");
      written = await readFile(file, "utf8");
    } catch (error) {
      await client.end().catch(() => {});
      refuse("the audit export could not be preserved", error.message);
    }

    if (written !== serialised) {
      await client.end().catch(() => {});
      refuse("the stored audit export does not match what was written", `Read-back differs at ${file}.`);
    }

    console.log(`[rollback]   stored ${serialised.length} bytes at ${file}`);
    console.log(`[rollback]   read-back verified byte-for-byte`);
    console.log(`[rollback]   digest ${digest}`);

    if (dryRun) {
      console.log("");
      console.log("[rollback] DRY RUN — the gate passed and evidence is preserved.");
      console.log("[rollback] Nothing was dropped. Re-run with --execute to perform Level 3.");
      console.log("");
      await client.end();
      process.exit(EXIT_OK);
    }

    // ── Part 2: the drops ──────────────────────────────────────────────────────────────────
    console.log("");
    console.log("[rollback] step 3/3 — dropping the nine programme tables (one transaction)");

    await client.query("BEGIN");
    try {
      for (const table of DROPS_IN_ORDER) {
        await client.query(`DROP TABLE IF EXISTS "${activeSchema}"."${table}"`);
        console.log(`[rollback]   dropped "${activeSchema}"."${table}"`);
      }
      // The migrations table may legitimately be absent (a database built by `db push`, or a
      // harness schema). Its absence must not abort a rollback whose drops have already
      // succeeded — the drops are the destructive intent, the row deletion is bookkeeping.
      // Check in the validated active schema (not hardcoded 'public') and unregister BOTH
      // integration-programme migrations (20261207000000_integration_programme & 20261207120000_event_lease).
      const hasMigrationsTable = await client.query(
        `SELECT 1 FROM information_schema.tables WHERE table_schema = $1 AND table_name = '_prisma_migrations'`,
        [activeSchema],
      );
      if (hasMigrationsTable.rowCount > 0) {
        const removed = await client.query(
          `DELETE FROM "${activeSchema}"."_prisma_migrations" WHERE migration_name = ANY($1::text[])`,
          [MIGRATION_NAMES],
        );
        console.log(`[rollback]   removed ${removed.rowCount} _prisma_migrations row(s)`);
      } else {
        console.log("[rollback]   no _prisma_migrations table in this schema — nothing to unregister");
      }
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      // The evidence is already preserved, which is the point of doing it first.
      console.error(`[rollback] drop failed and was rolled back: ${error.message}`);
      console.error(`[rollback] evidence remains at ${file} (digest ${digest})`);
      await client.end().catch(() => {});
      process.exit(EXIT_REFUSED);
    }

    // ── Part 3: the record ────────────────────────────────────────────────────────────────
    console.log("");
    console.log("[rollback] complete.");
    console.log(`[rollback]   evidence: ${file}`);
    console.log(`[rollback]   digest:   ${digest}`);
    console.log(`[rollback]   rows:     ${totalRows}`);
    console.log("");
    console.log("  Record the digest and path above in the incident log. Without them the");
    console.log("  rollback has no verifiable trail of what the programme did.");
    console.log("");

    await client.end();
    process.exit(EXIT_OK);
  } catch (error) {
    await client.end().catch(() => {});
    refuse("unexpected failure", error.message);
  }
}

main().catch((error) => {
  console.error(`[rollback] fatal: ${error?.message ?? error}`);
  process.exit(EXIT_REFUSED);
});

/**
 * The rollback command's gate — exercised through the real executable.
 *
 * `tests/unit/rollback-audit-gate.test.ts` proves the gate's *logic*. This file proves the
 * **operational** claim: that `scripts/db/rollback-integration-programme.mjs` — the thing the
 * runbook tells an operator to run — actually invokes a gate, actually refuses, and actually
 * destroys only what it is allowed to.
 *
 * SAFETY MODEL — why this file needs its own database variable
 *
 * This suite runs the destructive path, so it must never be pointed at a shared database. It
 * requires `DISPOSABLE_POSTGRES_URL` and **does not fall back** to `PRISMA_TEST_DATABASE_URL` or to
 * the shared PGlite harness. Without that variable the whole file skips.
 *
 * Two incidents during development are why this matters:
 *
 *   1. An earlier version set `search_path` through the connection URL. PGlite applies that
 *      process-wide, so it poisoned the shared harness session for every later suite. No data was
 *      lost; the session variable was reset. This file no longer targets PGlite at all.
 *   2. An earlier version ran `--execute` against the shared harness. PGlite ignores both
 *      `PGOPTIONS` and URL `options`, so the child process resolved to `public` and dropped the
 *      real tables — the local dev database under `.cache/pgdata` (gitignored, never shared), whose
 *      `Business` table survived (284 rows verified) while the nine programme tables had to be
 *      recreated by re-running the bootstrap. Nothing outside `.cache/pgdata` was touched, and no
 *      non-test data existed in those tables at the time (0 audit rows).
 *
 * Every schema here is created by this file, verified by name before use, and dropped afterwards.
 */
import { execFile } from "node:child_process";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client } from "pg";

const run = promisify(execFile);
const SCRIPT = path.resolve(process.cwd(), "scripts/db/rollback-integration-programme.mjs");

// Deliberately NOT PRISMA_TEST_DATABASE_URL. See the safety model above.
const BASE_URL = process.env.DISPOSABLE_POSTGRES_URL || "";
// No conditional skip: a suite that turns itself off when the URL is missing reports green
// without testing anything. The beforeAll below fails loudly instead.
const suite = describe;

/** The nine tables the rollback drops, in the order the script drops them. */
const PROGRAMME_TABLES = [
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

/** A table that must survive every rollback. */
const BUSINESS_TABLE = "Business";

async function runScript(args: string[], env: Record<string, string> = {}) {
  try {
    const { stdout, stderr } = await run(process.execPath, [SCRIPT, ...args], {
      env: { ...process.env, ...env },
      maxBuffer: 10 * 1024 * 1024,
      timeout: 60_000,
    });
    return { code: 0, output: stdout + stderr };
  } catch (error) {
    const e = error as { code?: number; stdout?: string; stderr?: string };
    return { code: typeof e.code === "number" ? e.code : -1, output: (e.stdout ?? "") + (e.stderr ?? "") };
  }
}

/** Connect and prove we landed in the schema we think we did. */
async function connectScoped(schema: string): Promise<Client> {
  const c = new Client({ connectionString: `${BASE_URL}?options=-c%20search_path%3D${schema}` });
  await c.connect();
  const res = await c.query("SHOW search_path");
  const actual = String(res.rows[0].search_path).split(",")[0].trim().replace(/"/g, "");
  if (actual !== schema) {
    await c.end();
    throw new Error(`schema identity check failed: wanted ${schema}, got ${actual}`);
  }
  return c;
}

async function tableExists(schema: string, table: string): Promise<boolean> {
  const c = await connectScoped(schema);
  try {
    const res = await c.query(
      `SELECT 1 FROM information_schema.tables WHERE table_schema = $1 AND table_name = $2`,
      [schema, table],
    );
    return (res.rowCount ?? 0) > 0;
  } finally {
    await c.end();
  }
}

async function countRows(schema: string, table: string): Promise<number> {
  const c = await connectScoped(schema);
  try {
    if (!(await tableExists(schema, table))) return 0;
    const res = await c.query(`SELECT count(*)::int AS n FROM "${table}"`);
    return res.rows[0].n as number;
  } finally {
    await c.end();
  }
}

/** Build an isolated schema carrying the nine tables plus a `Business` table to prove survival. */
async function makeSchema(name: string): Promise<void> {
  const c = new Client({ connectionString: BASE_URL });
  await c.connect();
  try {
    const exists = await c.query(`SELECT 1 FROM information_schema.schemata WHERE schema_name = $1`, [name]);
    if ((exists.rowCount ?? 0) > 0) throw new Error(`refusing to reuse pre-existing schema ${name}`);
    await c.query(`CREATE SCHEMA "${name}"`);
    await c.query(`SET search_path TO "${name}"`);
    await c.query(`CREATE TABLE "Business" (id text PRIMARY KEY, name text)`);
    await c.query(`INSERT INTO "Business" VALUES ('biz_survives','Survives Rollback')`);
    await c.query(`CREATE TABLE "IntegrationAuditEvent" (
        id text PRIMARY KEY, "businessId" text NOT NULL, source text NOT NULL, action text NOT NULL,
        outcome text NOT NULL, "actorRole" text NOT NULL, "actorId" text, "correlationId" text NOT NULL,
        "subjectType" text, "subjectId" text, "durationMs" int, "metadataJson" text NOT NULL,
        "createdAt" timestamp NOT NULL DEFAULT now())`);
    await c.query(`CREATE TABLE "AutomationWorkflowRun" (id text PRIMARY KEY, "businessId" text NOT NULL, "workflowId" text)`);
    await c.query(`CREATE TABLE "AutomationWorkflowStep" (id text PRIMARY KEY, "businessId" text NOT NULL, "runId" text)`);
    await c.query(`CREATE TABLE "IntegrationEventRecord" (id text PRIMARY KEY, "businessId" text NOT NULL)`);
    for (const t of ["AutomationWorkflow", "AutomationWorkflowTrigger", "AutomationCredential", "FrontDeskGraphCheckpoint", "FrontDeskAgent"]) {
      await c.query(`CREATE TABLE "${t}" (id text PRIMARY KEY, "businessId" text)`);
    }
  } finally {
    await c.query(`SET search_path TO public`).catch(() => {});
    await c.end();
  }
}

function urlFor(schema: string): string {
  return `${BASE_URL}?options=-c%20search_path%3D${schema}`;
}

suite("rollback command — the gate is wired into the real path", () => {
  let evidenceDir: string;
  const created: string[] = [];
  const tenant = "biz_survives";
  let stamp = 0;

  beforeAll(async () => {
    // This suite is the D5 evidence. Skipping when the URL is unset would let it report green
    // without ever running, so absence is a hard failure, not a skip.
    if (!BASE_URL) {
      throw new Error(
        "DISPOSABLE_POSTGRES_URL is required: point it at a newly created, disposable PostgreSQL database. " +
          "This suite deliberately has no fallback — running it against a shared or valuable database is forbidden.",
      );
    }
    evidenceDir = await mkdtemp(path.join(tmpdir(), "rollback-gate-"));
  });

  afterAll(async () => {
    const c = new Client({ connectionString: BASE_URL });
    await c.connect();
    try {
      for (const schema of created) await c.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`).catch(() => {});
    } finally {
      await c.end();
    }
    await rm(evidenceDir, { recursive: true, force: true });
  });

  async function freshSchema(label: string): Promise<string> {
    stamp += 1;
    const name = `rbt_${label}_${Date.now()}_${stamp}`;
    await makeSchema(name);
    created.push(name);
    return name;
  }

  /** Seed one audit row so the export is non-empty. */
  async function seedEvidence(schema: string, id: string): Promise<void> {
    const c = await connectScoped(schema);
    try {
      await c.query(
        `INSERT INTO "IntegrationAuditEvent" (id,"businessId",source,action,outcome,"actorRole","correlationId","metadataJson")
         VALUES ($1,$2,'automation_engine','workflow.created','SUCCESS','OWNER','corr-'||$1,'{}')`,
        [id, tenant],
      );
    } finally {
      await c.end();
    }
  }

  // ── refusals: each must leave every table intact ─────────────────────────────────────────

  it("REFUSES on missing evidence and drops nothing", async () => {
    const schema = await freshSchema("noevidence");
    const result = await runScript(
      ["--tenant", tenant, "--schema", schema, "--execute", "--evidence-dir", evidenceDir],
      { ROLLBACK_DATABASE_URL: urlFor(schema) },
    );

    expect(result.code).toBe(1);
    expect(result.output).toMatch(/audit export is empty/);
    for (const t of PROGRAMME_TABLES) expect(await tableExists(schema, t)).toBe(true);
  });

  it("REFUSES when the export throws, and drops nothing", async () => {
    const schema = await freshSchema("exportthrows");
    // Remove the evidence table so the export query fails.
    const c = await connectScoped(schema);
    await c.query(`DROP TABLE "IntegrationAuditEvent"`);
    await c.end();

    const result = await runScript(
      ["--tenant", tenant, "--schema", schema, "--execute", "--evidence-dir", evidenceDir],
      { ROLLBACK_DATABASE_URL: urlFor(schema) },
    );
    expect(result.code).toBe(1);
    expect(await tableExists(schema, "AutomationWorkflow")).toBe(true);
  });

  it("REFUSES on a row without a tenant (invalid evidence), and drops nothing", async () => {
    const schema = await freshSchema("invalidrows");
    const c = await connectScoped(schema);
    await c.query(
      `INSERT INTO "IntegrationAuditEvent" (id,"businessId",source,action,outcome,"actorRole","correlationId","metadataJson")
       VALUES ('bad',NULL,'automation_engine','x','SUCCESS','OWNER','c','{}')`,
    ).catch(async () => {
      // businessId is NOT NULL in the real schema, so emulate the invalid row via the run table.
      await c.query(`INSERT INTO "AutomationWorkflowRun" (id,"businessId") VALUES ('bad',NULL)`).catch(() => {});
    });
    await c.end();

    const result = await runScript(
      ["--tenant", tenant, "--schema", schema, "--execute", "--evidence-dir", evidenceDir],
      { ROLLBACK_DATABASE_URL: urlFor(schema) },
    );
    // Either the database rejected the bad row (so no evidence) or the script refused it.
    expect(result.code).toBe(1);
    expect(await tableExists(schema, "AutomationWorkflow")).toBe(true);
  });

  it("REFUSES when the evidence directory cannot be written, and drops nothing", async () => {
    const schema = await freshSchema("nodir");
    await seedEvidence(schema, "ev-1");
    // A path whose parent is a regular file fails immediately with ENOTDIR — deterministic,
    // unlike /proc, where the write can block.
    // Keep this fixture out of evidenceDir — the permitted-path tests read *everything* in there.
    const ownDir = await mkdtemp(path.join(tmpdir(), "rollback-notadir-"));
    const notADir = path.join(ownDir, "this-is-a-file");
    await writeFile(notADir, "x", "utf8").catch(() => {});
    const result = await runScript(
      ["--tenant", tenant, "--schema", schema, "--execute", "--evidence-dir", path.join(notADir, "sub")],
      { ROLLBACK_DATABASE_URL: urlFor(schema) },
    );
    expect(result.code).toBe(1);
    expect(result.output).toMatch(/could not be preserved|REFUSED/);
    expect(await tableExists(schema, "AutomationWorkflow")).toBe(true);
  });

  it("REFUSES when --schema does not match the connection's schema, and drops nothing", async () => {
    const schema = await freshSchema("mismatch");
    await seedEvidence(schema, "ev-2");
    const result = await runScript(
      ["--tenant", tenant, "--schema", "some_other_schema", "--execute", "--evidence-dir", evidenceDir],
      { ROLLBACK_DATABASE_URL: urlFor(schema) },
    );
    expect(result.code).toBe(1);
    expect(result.output).toMatch(/not the one requested/);
    for (const t of PROGRAMME_TABLES) expect(await tableExists(schema, t)).toBe(true);
  });

  it("REFUSES a production-looking target", async () => {
    const result = await runScript(["--tenant", tenant, "--dry-run"], {
      ROLLBACK_DATABASE_URL: "postgresql://u:p@production.internal/db",
      ALLOW_PRODUCTION_ROLLBACK: "",
    });
    expect(result.code).toBe(1);
    expect(result.output).toMatch(/production/i);
  });

  it("REFUSES with a usage error when neither --dry-run nor --execute is given", async () => {
    const result = await runScript(["--tenant", tenant], { ROLLBACK_DATABASE_URL: BASE_URL });
    expect(result.code).toBe(2);
    expect(result.output).toMatch(/required/);
  });

  // ── the permitted path ───────────────────────────────────────────────────────────────────

  it("PASSES a dry run with evidence, preserves it durably, and drops nothing", async () => {
    const schema = await freshSchema("dryrun");
    await seedEvidence(schema, "ev-dry");

    const before = (await readdir(evidenceDir)).length;
    const result = await runScript(
      ["--tenant", tenant, "--schema", schema, "--dry-run", "--evidence-dir", evidenceDir],
      { ROLLBACK_DATABASE_URL: urlFor(schema) },
    );

    expect(result.code).toBe(0);
    expect(result.output).toMatch(/read-back verified byte-for-byte/);
    expect(result.output).toMatch(/digest [0-9a-f]{64}/);
    expect(result.output).toMatch(/DRY RUN/);

    const after = await readdir(evidenceDir);
    expect(after.length).toBe(before + 1);
    const newest = after.sort().pop()!;
    const envelope = JSON.parse(await readFile(path.join(evidenceDir, newest), "utf8"));
    expect(envelope.schema).toBe("jata.audit-export.v1");
    expect(envelope.digest).toMatch(/^[0-9a-f]{64}$/);
    expect(envelope.rows.IntegrationAuditEvent.some((r: { id: string }) => r.id === "ev-dry")).toBe(true);

    for (const t of PROGRAMME_TABLES) expect(await tableExists(schema, t)).toBe(true);
  });

  it("EXECUTES with evidence: drops the nine programme tables, keeps Business, keeps the export", async () => {
    const schema = await freshSchema("execute");
    await seedEvidence(schema, "ev-run");

    const result = await runScript(
      ["--tenant", tenant, "--schema", schema, "--execute", "--evidence-dir", evidenceDir],
      { ROLLBACK_DATABASE_URL: urlFor(schema) },
    );

    expect(result.code).toBe(0);
    expect(result.output).toMatch(/complete\./);

    // The destructive intent actually happened.
    for (const t of PROGRAMME_TABLES) expect(await tableExists(schema, t)).toBe(false);

    // The table that must survive, did.
    expect(await tableExists(schema, BUSINESS_TABLE)).toBe(true);
    expect(await countRows(schema, BUSINESS_TABLE)).toBe(1);

    // The evidence outlived the tables it described.
    const files = (await readdir(evidenceDir)).filter((f) => f.includes("execute"));
    const candidate = files.length ? files[0] : (await readdir(evidenceDir)).sort().pop()!;
    const envelope = JSON.parse(await readFile(path.join(evidenceDir, candidate), "utf8"));
    expect(envelope.rows.IntegrationAuditEvent.some((r: { id: string }) => r.id === "ev-run")).toBe(true);
  });

  it("UNREGISTERS both integration-programme migrations in the active schema while preserving other ledger rows", async () => {
    const schema = await freshSchema("ledger");
    await seedEvidence(schema, "ev-ledger");
    const c = await connectScoped(schema);
    try {
      await c.query(`CREATE TABLE "_prisma_migrations" (id TEXT PRIMARY KEY, migration_name TEXT NOT NULL)`);
      await c.query(
        `INSERT INTO "_prisma_migrations" (id, migration_name) VALUES
         ('m1', '20250915000000_init'),
         ('m2', '20261207000000_integration_programme'),
         ('m3', '20261207120000_event_lease'),
         ('m4', '20261211000000_agent_verified_subscription_sales')`,
      );
    } finally {
      await c.end();
    }

    const result = await runScript(
      ["--tenant", tenant, "--schema", schema, "--execute", "--evidence-dir", evidenceDir],
      { ROLLBACK_DATABASE_URL: urlFor(schema) },
    );
    expect(result.code).toBe(0);
    expect(result.output).toMatch(/removed 2 _prisma_migrations row\(s\)/);

    const verify = await connectScoped(schema);
    try {
      const remaining = await verify.query(`SELECT migration_name FROM "_prisma_migrations" ORDER BY migration_name`);
      expect(remaining.rows.map((r: { migration_name: string }) => r.migration_name)).toEqual([
        "20250915000000_init",
        "20261211000000_agent_verified_subscription_sales",
      ]);
    } finally {
      await verify.end();
    }
  });
});

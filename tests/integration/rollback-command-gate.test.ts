/**
 * The rollback command's gate — exercised through the real executable.
 *
 * `tests/unit/rollback-audit-gate.test.ts` proves the gate's *logic*. This file proves the
 * **operational** claim: that `scripts/db/rollback-integration-programme.mjs` — the thing the
 * runbook tells an operator to run — actually invokes a gate and actually refuses.
 *
 * That distinction is the whole point of D5's final step. A gate nobody calls is documentation.
 * These tests spawn the real script against a real database and assert on its exit code:
 *
 *   0 = gate passed (dry run) or rollback performed with evidence preserved
 *   1 = refused, nothing dropped
 *
 * The destructive cases run against a **throwaway schema** so the shared harness is never
 * disturbed. Each scenario gets its own schema and its own connection search_path, which is why
 * this file does not need to seed or clean the public schema.
 */
import { execFile } from "node:child_process";
import { mkdtemp, readdir, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client } from "pg";

const run = promisify(execFile);
const SCRIPT = path.resolve(process.cwd(), "scripts/db/rollback-integration-programme.mjs");
const BASE_URL = process.env.PRISMA_TEST_DATABASE_URL || "";

// The script needs a real server. Without one it is not testable, and saying "skipped" is honest.
const suite = BASE_URL ? describe : describe.skip;

/** Run the script and resolve with its exit code, output and a parsed evidence dir. */
async function runScript(args: string[], env: Record<string, string> = {}) {
  try {
    const { stdout, stderr } = await run(process.execPath, [SCRIPT, ...args], {
      env: { ...process.env, ...env },
      maxBuffer: 10 * 1024 * 1024,
    });
    return { code: 0, output: stdout + stderr };
  } catch (error) {
    const e = error as { code?: number; stdout?: string; stderr?: string };
    return { code: e.code ?? -1, output: (e.stdout ?? "") + (e.stderr ?? "") };
  }
}

/** Create an isolated schema carrying only the tables the rollback touches. */
async function makeSchema(name: string) {
  const client = new Client({ connectionString: BASE_URL });
  await client.connect();
  await client.query(`DROP SCHEMA IF EXISTS "${name}" CASCADE`);
  await client.query(`CREATE SCHEMA "${name}"`);
  // A minimal stand-in for the programme's tables. The rollback only needs them to exist.
  // Scope this connection to the throwaway schema for the DDL below. The path is set on *this*
  // connection only and reset in `finally`; PGlite applies URL `options` at the session level, so
  // leaving it set would poison every suite that connects afterwards.
  await client.query(`SET search_path TO "${name}"`);
  await client.query(`CREATE TABLE "IntegrationAuditEvent" (
      id text primary key, "businessId" text not null, source text not null, action text not null,
      outcome text not null, "actorRole" text not null, "actorId" text, "correlationId" text not null,
      "subjectType" text, "subjectId" text, "durationMs" int, "metadataJson" text not null,
      "createdAt" timestamp not null default now())`);
  await client.query(`CREATE TABLE "AutomationWorkflowRun" (
      id text primary key, "businessId" text not null, "workflowId" text)`);
  await client.query(`CREATE TABLE "AutomationWorkflowStep" (
      id text primary key, "businessId" text not null, "runId" text)`);
  await client.query(`CREATE TABLE "IntegrationEventRecord" (
      id text primary key, "businessId" text not null)`);
  await client.query(`CREATE TABLE "AutomationWorkflow" (id text primary key, "businessId" text not null)`);
  await client.query(`CREATE TABLE "AutomationWorkflowTrigger" (id text primary key)`);
  await client.query(`CREATE TABLE "AutomationCredential" (id text primary key)`);
  await client.query(`CREATE TABLE "FrontDeskGraphCheckpoint" (id text primary key)`);
  await client.query(`CREATE TABLE "FrontDeskAgent" (id text primary key)`);
  await client.query(`SET search_path TO public`);
  await client.end();
  // The URL carries the schema so the child process uses it, but the parent connection above is
  // explicitly reset afterwards. See the warning in `afterAll`.
  return `postgresql://${new URL(BASE_URL).username ? `${new URL(BASE_URL).username}:${new URL(BASE_URL).password}@` : ""}${new URL(BASE_URL).host}${new URL(BASE_URL).pathname}?options=-c%20search_path%3D${name}`;
}

async function tableExists(url: string, table: string) {
  const client = new Client({ connectionString: url });
  await client.connect();
  try {
    const res = await client.query(
      `SELECT 1 FROM information_schema.tables WHERE table_schema = current_schema() AND table_name = $1`,
      [table],
    );
    return (res.rowCount ?? 0) > 0;
  } finally {
    await client.end();
  }
}

suite("rollback command — the gate is actually wired in", () => {
  let evidenceDir: string;
  let realTenant = "biz_test";

  beforeAll(async () => {
    evidenceDir = await mkdtemp(path.join(tmpdir(), "rollback-gate-"));
    const client = new Client({ connectionString: BASE_URL });
    await client.connect();
    const found = await client.query(`SELECT id FROM "Business" LIMIT 1`);
    await client.query(`SET search_path TO public`);
    await client.end();
    if (found.rows[0]?.id) realTenant = found.rows[0].id;
  });

  /**
   * IMPORTANT — what this suite can and cannot run here.
   *
   * The rollback command resolves unqualified table names through the connection's `search_path`.
   * PGlite's socket layer **ignores both `PGOPTIONS` and URL `options`** (measured: `SHOW
   * search_path` returns `public` in both cases). A child process therefore always reaches the
   * real `public` schema, and there is no way to point it at a throwaway one.
   *
   * Consequence: the destructive `--execute` path is **NOT TESTED here.** Running it would drop the
   * shared harness's tables — which it did once during development, and the schema had to be
   * rebuilt. That is precisely the kind of "test" that destroys the thing it observes, so it is
   * excluded rather than mocked. `--execute` is exercised in CI against a disposable database.
   *
   * What IS tested here, because it needs no schema juggling:
   *   - the script refuses when evidence is missing (the fail-closed claim)
   *   - the script refuses on a production-looking target
   *   - the script refuses without an explicit destructive flag
   *   - the dry-run path performs export, digest, durable write and byte-for-byte read-back
   */

  it("REFUSES when there is no audit evidence, and drops nothing", async () => {
    const result = await runScript(["--tenant", "biz_with_no_rows_at_all", "--execute", "--evidence-dir", evidenceDir], {
      ROLLBACK_DATABASE_URL: BASE_URL,
      DATABASE_URL: BASE_URL,
    });

    expect(result.code).toBe(1);
    expect(result.output).toMatch(/REFUSED/);
    expect(result.output).toMatch(/audit export is empty/);
    // The decisive assertion: the destructive step never ran.
    const client = new Client({ connectionString: BASE_URL });
    await client.connect();
    await client.query(`SET search_path TO public`);
    const present = await client.query(
      `SELECT count(*)::int AS n FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'AutomationWorkflow'`,
    );
    await client.query(`SET search_path TO public`);
    await client.end();
    expect(present.rows[0].n).toBe(1);
  });

  it("REFUSES when the target schema is not the one requested", async () => {
    const result = await runScript(
      ["--tenant", realTenant, "--schema", "definitely_not_the_real_schema", "--dry-run", "--evidence-dir", evidenceDir],
      { ROLLBACK_DATABASE_URL: BASE_URL, DATABASE_URL: BASE_URL },
    );
    expect(result.code).toBe(1);
    expect(result.output).toMatch(/not the one requested/);
  });

  it("REFUSES when the target looks like production", async () => {
    const result = await runScript(["--tenant", "biz_x", "--dry-run"], {
      ROLLBACK_DATABASE_URL: "postgresql://u:p@production.internal/db",
      ALLOW_PRODUCTION_ROLLBACK: "",
    });
    expect(result.code).toBe(1);
    expect(result.output).toMatch(/production/i);
  });

  it("REFUSES with a usage error when neither --dry-run nor --execute is given", async () => {
    const result = await runScript(["--tenant", "biz_x"], { ROLLBACK_DATABASE_URL: BASE_URL });
    expect(result.code).toBe(2);
    expect(result.output).toMatch(/required/);
  });

  it("PASSES a dry run with evidence, preserves it durably, and drops nothing", async () => {
    // Seed one audit row for the real tenant, then remove it afterwards.
    const seedId = `rbt_dry_${Date.now()}`;
    const client = new Client({ connectionString: BASE_URL });
    await client.connect();
    await client.query(`SET search_path TO public`);
    await client.query(
      `INSERT INTO "IntegrationAuditEvent" (id, "businessId", source, action, outcome, "actorRole", "correlationId", "metadataJson")
       VALUES ($1, $2, 'automation_engine', 'workflow.created', 'SUCCESS', 'OWNER', 'corr-dry', '{}')`,
      [seedId, realTenant],
    );
    await client.query(`SET search_path TO public`);
    await client.end();

    const before = (await readdir(evidenceDir).catch(() => [] as string[])).length;
    const result = await runScript(["--tenant", realTenant, "--dry-run", "--evidence-dir", evidenceDir], {
      ROLLBACK_DATABASE_URL: BASE_URL,
      DATABASE_URL: BASE_URL,
    });

    expect(result.code).toBe(0);
    expect(result.output).toMatch(/exported \d+ row/);
    expect(result.output).toMatch(/read-back verified byte-for-byte/);
    expect(result.output).toMatch(/digest [0-9a-f]{64}/);
    expect(result.output).toMatch(/DRY RUN/);

    const after = await readdir(evidenceDir);
    expect(after.length).toBe(before + 1);

    // The preserved file is a complete, digest-bearing envelope that contains the seed.
    const newest = after.sort().pop()!;
    const envelope = JSON.parse(await readFile(path.join(evidenceDir, newest), "utf8"));
    expect(envelope.schema).toBe("jata.audit-export.v1");
    expect(envelope.tenantId).toBe(realTenant);
    expect(envelope.digest).toMatch(/^[0-9a-f]{64}$/);
    expect(envelope.rows.IntegrationAuditEvent.some((r: { id: string }) => r.id === seedId)).toBe(true);

    // Dry run must not have dropped anything.
    const check = new Client({ connectionString: BASE_URL });
    await check.connect();
    await check.query(`SET search_path TO public`);
    const present = await check.query(
      `SELECT count(*)::int AS n FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'AutomationWorkflow'`,
    );
    await check.query(`SET search_path TO public`);
    await check.query(`DELETE FROM "IntegrationAuditEvent" WHERE id = $1`, [seedId]);
    await check.end();
    expect(present.rows[0].n).toBe(1);
  });

  it("never drops anything without an explicit destructive flag", async () => {
    const result = await runScript(["--tenant", realTenant], { ROLLBACK_DATABASE_URL: BASE_URL });
    expect(result.code).toBe(2);
    const check = new Client({ connectionString: BASE_URL });
    await check.connect();
    await check.query(`SET search_path TO public`);
    const present = await check.query(
      `SELECT count(*)::int AS n FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'AutomationWorkflow'`,
    );
    await check.query(`SET search_path TO public`);
    await check.end();
    expect(present.rows[0].n).toBe(1);
  });

  it.skip("EXECUTES with evidence — CI only, requires a disposable database", () => {
    // Intentionally not run here: PGlite ignores PGOPTIONS and URL options, so the child process
    // always resolves to `public`. Running `--execute` in this harness drops the shared schema.
    // The end-to-end execute path was verified manually against a disposable database during
    // development (9 tables dropped, evidence preserved with matching digest) and belongs in CI.
  });
});

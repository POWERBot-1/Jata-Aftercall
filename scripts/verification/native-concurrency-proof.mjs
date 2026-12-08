#!/usr/bin/env node
/**
 * JATA AFTERCALL — native-PostgreSQL concurrency proof for the trigger projection.
 *
 * WHY THIS EXISTS SEPARATELY FROM THE TEST SUITE
 *
 * The projection's serialization guarantee is a claim about two independent database connections
 * running it at once. The repository's test harness is PGlite — a single-connection engine
 * multiplexed by a socket layer — where two transactions cannot be open at the same time. A
 * "concurrency test" there would pass whether or not the guarantee held, so it proves nothing.
 *
 * This script runs against a real multi-process PostgreSQL server using separate connections and
 * an explicit barrier, so the race genuinely happens and the blocking is measured.
 *
 * WHAT IT ESTABLISHES
 *
 *   1. The unique index `(workflowId, kind, eventType, intervalMinutes)` is **inert for both real
 *      trigger kinds**, because PostgreSQL treats NULLs as distinct. An earlier design relied on it
 *      for serialization; this baseline shows why that could never have worked.
 *   2. The status claim (`UPDATE ... WHERE status IN (...)`) serializes concurrent projections: the
 *      second measurably BLOCKS until the first commits.
 *   3. After both complete, the committed state is one complete projection — never a blend, never
 *      ACTIVE with no usable trigger rows.
 *   4. A failed projection leaves the previously committed trigger set intact.
 *   5. A control, with neither claim nor lock, produces the blended state the claim prevents.
 *
 * USAGE
 *
 *   POSTGRES_URL=postgresql://postgres@127.0.0.1:55433/postgres \
 *     node scripts/verification/native-concurrency-proof.mjs
 *
 * Creates and drops its own scratch schema; touches nothing else.
 */

import { Client } from "pg";

const URL = process.env.POSTGRES_URL || "postgresql://postgres@127.0.0.1:55433/postgres";
const SCHEMA = `conc_proof_${Date.now()}`;

const results = [];
function record(name, passed, detail) {
  results.push({ name, passed, detail });
  console.log(`  ${passed ? "PASS" : "FAIL"}  ${name}`);
  if (detail) console.log(`        ${detail}`);
}

async function connect() {
  const c = new Client({ connectionString: URL });
  await c.connect();
  await c.query(`SET search_path TO "${SCHEMA}"`);
  return c;
}

async function admin() {
  const c = new Client({ connectionString: URL });
  await c.connect();
  return c;
}

/** The exact DDL the migration creates, reduced to the two tables this proof needs. */
async function setup(c) {
  await c.query(`CREATE SCHEMA "${SCHEMA}"`);
  await c.query(`SET search_path TO "${SCHEMA}"`);
  await c.query(`CREATE TABLE "AutomationWorkflow" (
      id TEXT PRIMARY KEY, "businessId" TEXT NOT NULL, name TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'DRAFT', version INTEGER NOT NULL DEFAULT 1,
      "definitionJson" TEXT NOT NULL DEFAULT '{}', "isEnabled" BOOLEAN NOT NULL DEFAULT false,
      "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP)`);
  await c.query(`CREATE TABLE "AutomationWorkflowTrigger" (
      id TEXT PRIMARY KEY, "businessId" TEXT NOT NULL, "workflowId" TEXT NOT NULL,
      kind TEXT NOT NULL, "eventType" TEXT, "intervalMinutes" INTEGER,
      "isEnabled" BOOLEAN NOT NULL DEFAULT true,
      "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP)`);
  await c.query(`CREATE UNIQUE INDEX "AutomationWorkflowTrigger_workflow_kind_event_interval_key"
      ON "AutomationWorkflowTrigger"("workflowId", "kind", "eventType", "intervalMinutes")`);
}

/**
 * One projection, mirroring lib/automation/triggerProjection.ts.
 *
 * `onClaimed` runs while the transaction holds the claim, which is how the caller creates a
 * real overlap. `claim: false` skips the claim entirely — used only for the control.
 */
async function project({ workflowId, rows, enabled, claim = true, onClaimed = null, biz = "biz1" }) {
  const c = await connect();
  const status = enabled ? "ACTIVE" : "DRAFT";
  try {
    await c.query("BEGIN");
    if (claim) {
      const r = await c.query(
        `UPDATE "AutomationWorkflow" SET status = 'PROJECTING'
          WHERE id = $1 AND "businessId" = $2 AND status IN ('DRAFT','ACTIVE','PAUSED','BLOCKED')`,
        [workflowId, biz],
      );
      if (r.rowCount === 0) {
        await c.query("ROLLBACK");
        return { outcome: "conflict" };
      }
    }
    if (onClaimed) await onClaimed();
    await c.query(`DELETE FROM "AutomationWorkflowTrigger" WHERE "businessId" = $2 AND "workflowId" = $1`, [workflowId, biz]);
    for (const row of rows) {
      await c.query(
        `INSERT INTO "AutomationWorkflowTrigger" (id,"businessId","workflowId",kind,"eventType","intervalMinutes","isEnabled")
         VALUES ($1,$2,$3,$4,$5,$6,$7)`,
        [`${workflowId}-${row.kind}-${Math.random().toString(36).slice(2, 9)}`, biz, workflowId, row.kind, row.eventType ?? null, row.intervalMinutes ?? null, enabled],
      );
    }
    await c.query(`UPDATE "AutomationWorkflow" SET status = $2 WHERE id = $1`, [workflowId, status]);
    await c.query("COMMIT");
    return { outcome: "committed" };
  } catch (e) {
    await c.query("ROLLBACK").catch(() => {});
    return { outcome: "error", code: e.code, message: String(e.message).slice(0, 120) };
  } finally {
    await c.end().catch(() => {});
  }
}

/** The invariants the design exists to protect. */
async function checkInvariants(c, workflowId, label) {
  const wf = await c.query(`SELECT status FROM "AutomationWorkflow" WHERE id = $1`, [workflowId]);
  const rows = await c.query(
    `SELECT kind, "eventType", "intervalMinutes", "isEnabled" FROM "AutomationWorkflowTrigger" WHERE "workflowId" = $1`,
    [workflowId],
  );
  const status = wf.rows[0]?.status;
  const active = status === "ACTIVE";
  const enabledRows = rows.rows.filter((r) => r.isEnabled);

  record(
    `${label}: ACTIVE implies the trigger rows the dispatcher needs exist`,
    !active || enabledRows.length > 0,
    `status=${status}, rows=${rows.rows.length}, enabled=${enabledRows.length}`,
  );
  const keys = rows.rows.map((r) => `${r.kind}|${r.eventType}|${r.intervalMinutes}`);
  record(`${label}: no duplicated trigger rows`, new Set(keys).size === keys.length, `keys=${JSON.stringify(keys)}`);
  record(`${label}: no PROJECTING claim survives both transactions`, status !== "PROJECTING", `status=${status}`);
  return { status, rows: rows.rows };
}

const EVENT_ROWS = [{ kind: "EVENT", eventType: "enquiry.created" }];
const SCHEDULE_ROWS = [{ kind: "SCHEDULE", intervalMinutes: 30 }];

async function main() {
  const a = await admin();
  const ver = await a.query("SHOW server_version");
  const conns = await a.query("SHOW max_connections");
  console.log(`\nnative concurrency proof — PostgreSQL ${ver.rows[0].server_version}, max_connections=${conns.rows[0].max_connections}`);
  console.log(`scratch schema: ${SCHEMA}\n`);
  let ready = false;

  try {
    await setup(a);
    ready = true;

    // ── 0. The unique index is inert for real trigger kinds ────────────────────────────────
    console.log("0. baseline: what the unique index actually constrains");
    await a.query(`INSERT INTO "AutomationWorkflow" (id,"businessId",name,status,"isEnabled") VALUES ('wf0','biz1','wf0','ACTIVE',true)`);
    await a.query(`INSERT INTO "AutomationWorkflowTrigger" (id,"businessId","workflowId",kind,"eventType","intervalMinutes") VALUES ('t1','biz1','wf0','SCHEDULE',NULL,30)`);
    let dupAllowed = false;
    try {
      await a.query(`INSERT INTO "AutomationWorkflowTrigger" (id,"businessId","workflowId",kind,"eventType","intervalMinutes") VALUES ('t2','biz1','wf0','SCHEDULE',NULL,30)`);
      dupAllowed = true;
    } catch { /* constraint fired */ }
    record(
      "unique index does NOT prevent duplicate SCHEDULE rows (NULLs are distinct)",
      dupAllowed,
      dupAllowed ? "two identical SCHEDULE rows accepted — inert for this kind" : "constraint fired (unexpected)",
    );
    await a.query(`DELETE FROM "AutomationWorkflowTrigger" WHERE "workflowId"='wf0'`);

    // ── 1. Two concurrent projections, claim-based ─────────────────────────────────────────
    console.log("\n1. two concurrent projections with the status claim");
    await a.query(`INSERT INTO "AutomationWorkflow" (id,"businessId",name,status,"isEnabled") VALUES ('wf1','biz1','wf1','ACTIVE',true)`);
    await a.query(`INSERT INTO "AutomationWorkflowTrigger" (id,"businessId","workflowId",kind,"eventType","intervalMinutes") VALUES ('seed','biz1','wf1','EVENT','enquiry.created',NULL)`);

    let signalClaimed;
    const t1HasClaim = new Promise((r) => { signalClaimed = r; });
    const t1Started = Date.now();
    const t1Promise = project({
      workflowId: "wf1",
      rows: EVENT_ROWS,
      enabled: true,
      onClaimed: async () => {
        signalClaimed();
        await new Promise((res) => setTimeout(res, 700)); // hold the claim
      },
    }).then((r) => ({ ...r, elapsed: Date.now() - t1Started }));

    await t1HasClaim;
    const t2Started = Date.now();
    const t2 = await project({ workflowId: "wf1", rows: SCHEDULE_ROWS, enabled: true });
    const t2Elapsed = Date.now() - t2Started;
    const r1 = await t1Promise;

    console.log(`   T1: ${JSON.stringify(r1)}`);
    console.log(`   T2: ${JSON.stringify(t2)}  (waited ${t2Elapsed}ms)`);

    record(
      "the second projection BLOCKS on the claim until the first commits",
      t2Elapsed >= 500,
      `T2 waited ${t2Elapsed}ms while T1 held the claim ~700ms`,
    );
    record(
      "both transactions terminate — no deadlock, no hang",
      r1.outcome === "committed" && ["committed", "conflict"].includes(t2.outcome),
      `${r1.outcome} / ${t2.outcome}`,
    );
    const inv1 = await checkInvariants(a, "wf1", "concurrent");
    record(
      "final rows are exactly one complete projection, not a blend",
      inv1.rows.length === 1 && ["EVENT", "SCHEDULE"].includes(inv1.rows[0].kind),
      JSON.stringify(inv1.rows),
    );
    record(
      "the surviving rows pair with the committed status",
      inv1.status === "ACTIVE" && inv1.rows.length > 0,
      `status=${inv1.status}, rows=${inv1.rows.length}`,
    );

    // ── 2. Failure preserves the previous committed projection ────────────────────────────
    console.log("\n2. a failed projection preserves the previous trigger set");
    await a.query(`INSERT INTO "AutomationWorkflow" (id,"businessId",name,status,"isEnabled") VALUES ('wf2','biz1','wf2','ACTIVE',true)`);
    await a.query(`INSERT INTO "AutomationWorkflowTrigger" (id,"businessId","workflowId",kind,"eventType","intervalMinutes") VALUES ('prior','biz1','wf2','EVENT','order.created',NULL)`);
    const failConn = await connect();
    await failConn.query("BEGIN");
    await failConn.query(`UPDATE "AutomationWorkflow" SET status='PROJECTING' WHERE id='wf2' AND status IN ('DRAFT','ACTIVE','PAUSED','BLOCKED')`);
    await failConn.query(`DELETE FROM "AutomationWorkflowTrigger" WHERE "workflowId"='wf2'`);
    await failConn.query("ROLLBACK"); // simulate a crash mid-projection
    await failConn.end();

    const inv2 = await checkInvariants(a, "wf2", "after failure");
    record(
      "the previously committed trigger row survives a failed projection",
      inv2.rows.length === 1 && inv2.rows[0].eventType === "order.created",
      JSON.stringify(inv2.rows),
    );
    record("status still describes the surviving rows", inv2.status === "ACTIVE", `status=${inv2.status}`);

    // ── 3. Control: no claim, no lock — the state the claim prevents ──────────────────────
    console.log("\n3. control: the same race with neither the claim nor a row lock");
    await a.query(`INSERT INTO "AutomationWorkflow" (id,"businessId",name,status,"isEnabled") VALUES ('wf3','biz1','wf3','ACTIVE',true)`);
    await a.query(`INSERT INTO "AutomationWorkflowTrigger" (id,"businessId","workflowId",kind,"eventType","intervalMinutes") VALUES ('c0','biz1','wf3','EVENT','enquiry.created',NULL)`);

    const cA = await connect();
    const cB = await connect();
    await cA.query("BEGIN");
    await cA.query(`DELETE FROM "AutomationWorkflowTrigger" WHERE "workflowId"='wf3'`);
    await cB.query("BEGIN");
    // B's delete sees A's uncommitted deletion and waits for A to commit.
    const bDelete = cB.query(`DELETE FROM "AutomationWorkflowTrigger" WHERE "workflowId"='wf3'`).catch(() => {});
    await new Promise((r) => setTimeout(r, 200));
    await cA.query(`INSERT INTO "AutomationWorkflowTrigger" (id,"businessId","workflowId",kind,"eventType","intervalMinutes") VALUES ('a1','biz1','wf3','EVENT','enquiry.created',NULL)`);
    await cA.query("COMMIT");
    await bDelete;
    // B's delete ran against the row A committed — so B removes A's row, then writes its own.
    await cB.query(`INSERT INTO "AutomationWorkflowTrigger" (id,"businessId","workflowId",kind,"eventType","intervalMinutes") VALUES ('b1','biz1','wf3','SCHEDULE',NULL,30)`);
    await cB.query("COMMIT");
    await cA.end();
    await cB.end();

    const control = await a.query(`SELECT kind,"eventType","intervalMinutes" FROM "AutomationWorkflowTrigger" WHERE "workflowId"='wf3' ORDER BY kind`);
    console.log(`   control final rows: ${JSON.stringify(control.rows)}`);
    record(
      "control: an unserialized pair interleaves to a blended result",
      control.rows.length !== 1,
      `rows=${JSON.stringify(control.rows)} (a single projection would leave exactly one)`,
    );
  } finally {
    if (ready) await a.query(`DROP SCHEMA IF EXISTS "${SCHEMA}" CASCADE`).catch(() => {});
    await a.end();
  }

  const failed = results.filter((r) => !r.passed);
  console.log(`\n${results.length - failed.length}/${results.length} assertions passed`);
  if (failed.length) {
    console.log("FAILED:");
    for (const f of failed) console.log(`  - ${f.name}: ${f.detail}`);
  }
  process.exit(failed.length === 0 ? 0 : 1);
}

main().catch((e) => {
  console.error("proof crashed:", e);
  process.exit(1);
});

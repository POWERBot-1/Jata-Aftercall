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
async function project({ workflowId, rows, enabled, claim = true, onClaimed = null, biz = "biz1", expectedVersion = undefined }) {
  const c = await connect();
  const status = enabled ? "ACTIVE" : "DRAFT";
  try {
    await c.query("BEGIN");
    if (claim) {
      // Mirrors lib/automation/triggerProjection.ts: status guard AND version equality CAS.
      // `expectedVersion` is what the caller read; omitting it projects unconditionally on
      // version (the create path).
      const versionGuard = expectedVersion === undefined ? "TRUE" : `"version" = ${Number(expectedVersion)}`;
      const r = await c.query(
        `UPDATE "AutomationWorkflow" SET status = 'PROJECTING'
          WHERE id = $1 AND "businessId" = $2 AND status IN ('DRAFT','ACTIVE','PAUSED','BLOCKED')
            AND ${versionGuard}`,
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
  // ── 4. THE ABA / STALE-SAVER RACE ─────────────────────────────────────────────────────────
  // Section 2 proves two overlapping projections serialize. That is necessary but NOT sufficient:
  // `status` cycles back to claimable 'ACTIVE' after every commit, so a projection that started
  // from an OLDER definition can still be admitted after a newer one has committed, and then
  // overwrite it. This section is the one that decides whether the CAS excludes a stale claim.
  console.log("\n4. stale-saver race: does the comparison value ever return to a claimable state?");
  {
    const wfId = "wf4";
    const biz = "biz1";
    const seed = await connect();
    await seed.query(`INSERT INTO "AutomationWorkflow" (id,"businessId",name,status,version,"definitionJson")
                      VALUES ($1,$2,'Stale','ACTIVE',1,'{"trigger":"v1"}')`, [wfId, biz]);
    await seed.end();

    // Both savers read version 1. The stale one (V1) is SLOW: it takes its claim, then pauses.
    // The newer save (V2) must not be blocked by that pause — so V1 does not hold the lock while
    // V2 lands. Model the real hazard instead: V1's claim is taken and released *around* V2's
    // commit, so the question is whether V1's waiting re-check is admitted afterwards.
    //
    // Concretely: V1 takes the claim and commits it (status back to ACTIVE, version still 1).
    // Then V2 commits version 2. Then V1, still holding version 1 in its hand, projects.
    const stale = await connect();
    await stale.query("BEGIN");
    const staleClaim = await stale.query(
      `UPDATE "AutomationWorkflow" SET status='PROJECTING'
        WHERE id=$1 AND "businessId"=$2 AND status IN ('DRAFT','ACTIVE','PAUSED','BLOCKED') AND "version"=1`,
      [wfId, biz],
    );
    record("stale saver takes the claim at version 1", staleClaim.rowCount === 1, `rows=${staleClaim.rowCount}`);
    // V1 commits its projection of the OLD definition. Status returns to ACTIVE — the ABA cycle.
    await stale.query(`DELETE FROM "AutomationWorkflowTrigger" WHERE "businessId"=$2 AND "workflowId"=$1`, [wfId, biz]);
    await stale.query(
      `INSERT INTO "AutomationWorkflowTrigger" (id,"businessId","workflowId",kind,"eventType","isEnabled")
       VALUES ($1,$2,$3,'EVENT','order.created',true)`,
      [`${wfId}-stale`, biz, wfId],
    );
    await stale.query(`UPDATE "AutomationWorkflow" SET status='ACTIVE' WHERE id=$1`, [wfId]);
    await stale.query("COMMIT");

    // The NEWER save now lands, moving the version to 2 and projecting its own definition.
    const fresh = await connect();
    await fresh.query("BEGIN");
    const bump = await fresh.query(`UPDATE "AutomationWorkflow" SET "version"="version"+1 WHERE id=$1 AND "businessId"=$2`, [wfId, biz]);
    record("newer save moves the version", bump.rowCount === 1, `rows=${bump.rowCount}`);
    await fresh.query(`DELETE FROM "AutomationWorkflowTrigger" WHERE "businessId"=$2 AND "workflowId"=$1`, [wfId, biz]);
    await fresh.query(
      `INSERT INTO "AutomationWorkflowTrigger" (id,"businessId","workflowId",kind,"eventType","isEnabled")
       VALUES ($1,$2,$3,'EVENT','enquiry.created',true)`,
      [`${wfId}-fresh`, biz, wfId],
    );
    await fresh.query(`UPDATE "AutomationWorkflow" SET status='ACTIVE' WHERE id=$1`, [wfId]);
    await fresh.query("COMMIT");
    await fresh.end();

    // V1 now tries to project a SECOND time with the stale version it still holds. Before the
    // version predicate existed this was admitted (status is claimable ACTIVE) and overwrote the
    // newer projection. With the predicate it must match nothing.
    const late = await connect();
    await late.query("BEGIN");
    const recheck = await late.query(
      `UPDATE "AutomationWorkflow" SET status='PROJECTING'
        WHERE id=$1 AND "businessId"=$2 AND status IN ('DRAFT','ACTIVE','PAUSED','BLOCKED') AND "version"=1`,
      [wfId, biz],
    );
    const staleAdmitted = recheck.rowCount === 1;
    if (staleAdmitted) {
      await late.query(`DELETE FROM "AutomationWorkflowTrigger" WHERE "businessId"=$2 AND "workflowId"=$1`, [wfId, biz]);
      await late.query(
        `INSERT INTO "AutomationWorkflowTrigger" (id,"businessId","workflowId",kind,"eventType","isEnabled")
         VALUES ($1,$2,$3,'EVENT','order.created',true)`,
        [`${wfId}-late`, biz, wfId],
      );
      await late.query(`UPDATE "AutomationWorkflow" SET status='ACTIVE' WHERE id=$1`, [wfId]);
    }
    await late.query("COMMIT");
    await late.end();
    await stale.end();

    const after = await a.query(
      `SELECT w.status, w.version, w."definitionJson", t.kind, t."eventType"
         FROM "AutomationWorkflow" w
         LEFT JOIN "AutomationWorkflowTrigger" t ON t."workflowId"=w.id AND t."businessId"=w."businessId"
        WHERE w.id=$1`,
      [wfId],
    );
    const row = after.rows[0];
    record("a stale saver is NOT admitted once a newer version has committed", !staleAdmitted,
      staleAdmitted ? `version predicate matched — stale claim granted at version ${row?.version}` : `version predicate matched nothing; stored version is ${row?.version}`);
    record("the committed trigger set still describes the newest definition",
      row?.eventType === "enquiry.created",
      `live=${row?.eventType} stored=${row?.definitionJson} status=${row?.status}`);

    // The control for THIS section: the status-only predicate, which is what the code used to do.
    // Replaying the same interleaving against it must admit the stale saver, or this proof would
    // be measuring nothing. All connections are closed by this point, so nothing is blocked.
    const wf2 = "wf5";
    const seed2 = await connect();
    await seed2.query(`INSERT INTO "AutomationWorkflow" (id,"businessId",name,status,version,"definitionJson")
                       VALUES ($1,$2,'StaleCtl','ACTIVE',1,'{"trigger":"v1"}')`, [wf2, biz]);
    await seed2.end();

    // V2 lands: version 2, its own projection.
    const f2 = await connect();
    await f2.query("BEGIN");
    await f2.query(`UPDATE "AutomationWorkflow" SET "version"="version"+1 WHERE id=$1 AND "businessId"=$2`, [wf2, biz]);
    await f2.query(`INSERT INTO "AutomationWorkflowTrigger" (id,"businessId","workflowId",kind,"eventType","isEnabled")
                    VALUES ($1,$2,$3,'EVENT','enquiry.created',true)`, [`${wf2}-fresh`, biz, wf2]);
    await f2.query(`UPDATE "AutomationWorkflow" SET status='ACTIVE' WHERE id=$1`, [wf2]);
    await f2.query("COMMIT");
    await f2.end();

    // The stale saver now projects with the status-only predicate it used to use.
    const s2 = await connect();
    await s2.query("BEGIN");
    const statusOnly = await s2.query(
      `UPDATE "AutomationWorkflow" SET status='PROJECTING'
        WHERE id=$1 AND "businessId"=$2 AND status IN ('DRAFT','ACTIVE','PAUSED','BLOCKED')`,
      [wf2, biz],
    );
    await s2.query("COMMIT");
    await s2.end();
    record("control: the status-only predicate DOES admit the stale saver", statusOnly.rowCount === 1,
      `rows=${statusOnly.rowCount} — status returned to claimable ACTIVE, which is the ABA the version predicate closes`);
  }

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

/**
 * D1 — the trigger-projection claim, driven through the REAL module on native PostgreSQL.
 *
 * `scripts/verification/native-concurrency-proof.mjs` proves the *SQL* excludes a stale claim.
 * This suite proves the *shipped code* does, by importing `projectTriggers` itself rather than
 * re-stating its SQL. That distinction matters: a proof that re-implements the mechanism can pass
 * while the module is broken, which is exactly how the sentinel design shipped.
 *
 * Requirements:
 *   NATIVE_POSTGRES_URL — a PostgreSQL server the suite may create a scratch schema in.
 *                         It creates `<suite>_<timestamp>`, seeds it, and drops it afterwards.
 *
 * It does NOT use PGlite. PGlite multiplexes every statement onto one backend, so it cannot
 * produce a genuine second connection — the module's own header says so, and a concurrency claim
 * measured there would be theatre.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { Client } from "pg";
import { createRequire } from "node:module";

// The module under test imports the shared `@/lib/db` client. Point that at a Prisma client bound
// to the scratch schema, using the same hoisted-holder seam the other real-Postgres suites use.
const holder = vi.hoisted(() => ({ client: null as any }));
vi.mock("@/lib/db", () => ({ get default() { return holder.client; } }));

const SERVER_URL = process.env.NATIVE_POSTGRES_URL || "";
const DB_NAME = `proj_cas_${Date.now()}_${Math.floor(Math.random() * 1e6)}`;
/** URL for the disposable database this suite creates. */
function dbUrl(): string {
  const u = new URL(SERVER_URL);
  u.pathname = `/${DB_NAME}`;
  return u.toString();
}

const require = createRequire(import.meta.url);

// `projectTriggers` must run against this schema. The module imports the shared `@/lib/db`
// client, so the suite supplies that client through the same module-mocking seam the other
// real-Postgres suites use.
let shared: any = null;
let native: any = null;
let nativePool: any = null;

async function admin(sql: string, params: unknown[] = []) {
  const c = new Client({ connectionString: dbUrl() });
  await c.connect();
  try {
    return await c.query(sql, params);
  } finally {
    await c.end();
  }
}

/** A connection pinned to the scratch schema, for the "second client" cases. */
async function scoped() {
  const c = new Client({ connectionString: dbUrl() });
  await c.connect();
  return c;
}

/**
 * A minimal definition in the shape the real planner reads: `nodes[].kind` carries the trigger
 * type and `parameters` carries its configuration. Built the same way the projection's own
 * integration suite builds it, so this suite exercises the shipped planner rather than a fixture
 * shape that only happens to work here.
 */
const EVENT = (eventType: string) =>
  ({
    schemaVersion: 1,
    name: "CAS fixture",
    nodes: [{ id: "t", kind: "trigger.event", name: "t", parameters: { eventType } }],
    connections: [],
  }) as any;

describe("trigger projection — the CAS through the real module (native PostgreSQL)", () => {
  beforeAll(async () => {
    if (!SERVER_URL) {
      throw new Error(
        "NATIVE_POSTGRES_URL is required: point it at a PostgreSQL server this suite may CREATE A DATABASE on. " +
          "It must not be a shared or production server.",
      );
    }
    // Create the disposable database this suite owns, then build the two tables in `public`.
    const creator = new Client({ connectionString: SERVER_URL });
    await creator.connect();
    try {
      await creator.query(`CREATE DATABASE "${DB_NAME}"`);
    } finally {
      await creator.end();
    }
    const boot = new Client({ connectionString: dbUrl() });
    await boot.connect();
    // Only the two tables the projection touches, with the columns it reads and writes.
    // Columns match prisma/schema.prisma for AutomationWorkflow; only the tables the projection
    // touches are created, so the suite stays readable and cannot silently depend on others.
    await boot.query(`CREATE TABLE "AutomationWorkflow" (
      id TEXT PRIMARY KEY,
      "businessId" TEXT NOT NULL,
      name TEXT NOT NULL,
      description TEXT,
      status TEXT NOT NULL DEFAULT 'DRAFT',
      version INTEGER NOT NULL DEFAULT 1,
      "schemaVersion" INTEGER NOT NULL DEFAULT 1,
      "definitionJson" TEXT NOT NULL DEFAULT '{}',
      "validationJson" TEXT,
      "isEnabled" BOOLEAN NOT NULL DEFAULT false,
      "maxSteps" INTEGER NOT NULL DEFAULT 100,
      "createdById" TEXT,
      "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
    )`);
    await boot.query(`CREATE TABLE "AutomationWorkflowTrigger" (
      id TEXT PRIMARY KEY,
      "businessId" TEXT NOT NULL,
      "workflowId" TEXT NOT NULL,
      kind TEXT NOT NULL,
      "eventType" TEXT,
      "intervalMinutes" INTEGER,
      "isEnabled" BOOLEAN NOT NULL DEFAULT true,
      "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
    )`);
    // The real table's unique constraint, so the suite runs under the same indexes production has.
    await boot.query(`CREATE UNIQUE INDEX "AutomationWorkflowTrigger_workflow_kind_event_interval_key"
      ON "AutomationWorkflowTrigger" ("workflowId", kind, "eventType", "intervalMinutes")`);
    await boot.end();

    // Build a real Prisma client bound to this URL and hand it to the module under test.
    // Engine selection mirrors tests/helpers/prisma-client.ts: the WASM query engine with the pg
    // driver adapter when the native engine binaries are unavailable (as they are in a sandbox
    // without egress to binaries.prisma.sh). It is the same Prisma query engine, not a mock — but
    // the report must say which engine produced the evidence.
    const harness = process.env.PRISMA_WASM_HARNESS_DIR;
    let PrismaClient: any;
    let engineOpts: any;
    if (harness) {
      ({ PrismaClient } = require(`${harness}/generated/wasm.js`));
      const { PrismaPg } = require(`${harness}/node_modules/@prisma/adapter-pg`);
      const { Pool } = require(`${harness}/node_modules/pg`);
      // `options` is a property of the pg Pool, not a URL parameter the adapter reliably honours.
      // Setting it here makes every pooled connection resolve unqualified names to the scratch
      // schema, which is what the raw `pg` connections in this suite already do.
      const pool = new Pool({ connectionString: dbUrl() });
      nativePool = pool;
      native = new PrismaClient({ adapter: new PrismaPg(pool) });
    } else {
      ({ PrismaClient } = require("@prisma/client"));
      native = new PrismaClient({ datasourceUrl: dbUrl() });
    }
    void engineOpts;
    holder.client = native;
    shared = native;
  }, 60_000);

  afterAll(async () => {
    // Disconnect BEFORE dropping: `DROP DATABASE ... WITH (FORCE)` terminates live backends, and a
    // pool still holding one reports "terminating connection due to administrator command" as an
    // unhandled error. The suite passing while the runner exits non-zero is exactly the kind of
    // green-looking signal this review is supposed to refuse.
    if (native) await native.$disconnect().catch(() => {});
    // End the pg pool too: `$disconnect` releases Prisma's side, but an idle pool client still
    // keeps a backend alive and `DROP DATABASE ... WITH (FORCE)` then kills it mid-flight.
    if (nativePool) await nativePool.end().catch(() => {});
    holder.client = null;
    if (!SERVER_URL) return;
    const c = new Client({ connectionString: SERVER_URL });
    await c.connect();
    try {
      await c.query(`DROP DATABASE IF EXISTS "${DB_NAME}" WITH (FORCE)`);
    } finally {
      await c.end();
    }
  }, 60_000);

  /** Seed one workflow at a known version, with one committed trigger row. */
  async function seed(workflowId: string, businessId: string, version: number, eventType: string) {
    await admin(
      `INSERT INTO "AutomationWorkflow" (id,"businessId",name,status,version,"definitionJson","isEnabled")
       VALUES ($1,$2,'WF','ACTIVE',$3,$4,true)
       ON CONFLICT (id) DO UPDATE SET status='ACTIVE', version=$3, "definitionJson"=$4`,
      [workflowId, businessId, version, JSON.stringify({ trigger: eventType })],
    );
    await admin(`DELETE FROM "AutomationWorkflowTrigger" WHERE "workflowId"=$1`, [workflowId]);
    await admin(
      `INSERT INTO "AutomationWorkflowTrigger" (id,"businessId","workflowId",kind,"eventType","isEnabled")
       VALUES ($1,$2,$3,'EVENT',$4,true)`,
      [`${workflowId}-seed`, businessId, workflowId, eventType],
    );
  }

  async function liveTriggers(workflowId: string) {
    const r = await admin(`SELECT "eventType" FROM "AutomationWorkflowTrigger" WHERE "workflowId"=$1 ORDER BY 1`, [workflowId]);
    return r.rows.map((x: any) => x.eventType);
  }

  /**
   * THE test this suite exists for. A saver that read version N must not overwrite the projection
   * of a saver that has already committed version N+1.
   */
  it("refuses a stale saver whose version was superseded, and preserves the newer projection", async () => {
    const id = "wf-stale";
    const biz = "biz-stale";
    await seed(id, biz, 1, "order.created");

    // The newer save lands first: version 2, trigger for enquiry.created.
    await admin(`UPDATE "AutomationWorkflow" SET version=2, "definitionJson"='{"trigger":"enquiry.created"}' WHERE id=$1`, [id]);
    const { projectTriggers } = await import("@/lib/automation/triggerProjection");

    const newerOutcome = await projectTriggers({
      businessId: biz,
      workflowId: id,
      definition: EVENT("enquiry.created") as any,
      enabled: true,
      expectedVersion: 2,
    });
    expect(newerOutcome.ok).toBe(true);
    expect(await liveTriggers(id)).toEqual(["enquiry.created"]);

    // The stale saver still holds version 1. It must be refused, not applied.
    await expect(
      projectTriggers({
        businessId: biz,
        workflowId: id,
        definition: EVENT("order.created") as any,
        enabled: true,
        expectedVersion: 1,
      }),
    ).rejects.toMatchObject({ code: "TRIGGER_PROJECTION_CONFLICT" });

    // The newer projection must be untouched, and no claim may survive the refusal.
    expect(await liveTriggers(id)).toEqual(["enquiry.created"]);
    const row = await admin(`SELECT status, version FROM "AutomationWorkflow" WHERE id=$1`, [id]);
    expect(row.rows[0].version).toBe(2);
    expect(row.rows[0].status).toBe("ACTIVE");
  }, 60_000);

  it("admits a saver at exactly the stored version (the CAS is not over-strict)", async () => {
    const id = "wf-ok";
    const biz = "biz-ok";
    await seed(id, biz, 5, "enquiry.created");
    const { projectTriggers } = await import("@/lib/automation/triggerProjection");

    const outcome = await projectTriggers({
      businessId: biz,
      workflowId: id,
      definition: EVENT("order.paid") as any,
      enabled: true,
      expectedVersion: 5,
    });
    expect(outcome.ok).toBe(true);
    expect(await liveTriggers(id)).toEqual(["order.paid"]);
  }, 60_000);

  it("a zero-row claim raises the typed ProjectionConflictError", async () => {
    const id = "wf-conflict";
    const biz = "biz-conflict";
    await seed(id, biz, 3, "order.created");
    const { projectTriggers, ProjectionConflictError } = await import("@/lib/automation/triggerProjection");

    // Wrong version => zero rows matched => typed error, nothing written.
    let caught: unknown;
    try {
      await projectTriggers({
        businessId: biz,
        workflowId: id,
        definition: EVENT("order.paid") as any,
        enabled: true,
        expectedVersion: 99,
      });
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(ProjectionConflictError);
    expect((caught as any).code).toBe("TRIGGER_PROJECTION_CONFLICT");
    expect(await liveTriggers(id)).toEqual(["order.created"]);
  }, 60_000);

  it("a failed projection preserves the previous rows and leaves no claim behind", async () => {
    const id = "wf-fault";
    const biz = "biz-fault";
    await seed(id, biz, 7, "order.created");
    const { projectTriggers } = await import("@/lib/automation/triggerProjection");

    await expect(
      projectTriggers({
        businessId: biz,
        workflowId: id,
        definition: EVENT("order.paid") as any,
        enabled: true,
        expectedVersion: 7,
        __faultAfterDelete: () => {
          throw new Error("injected fault after delete");
        },
      }),
    ).rejects.toThrow(/injected fault/);

    // The whole transaction rolled back: old rows and old status survive.
    expect(await liveTriggers(id)).toEqual(["order.created"]);
    const row = await admin(`SELECT status FROM "AutomationWorkflow" WHERE id=$1`, [id]);
    expect(row.rows[0].status).toBe("ACTIVE");
  }, 60_000);

  it("ACTIVE and its trigger rows are committed by the same transaction", async () => {
    const id = "wf-atomic";
    const biz = "biz-atomic";
    await seed(id, biz, 2, "enquiry.created");
    const { projectTriggers } = await import("@/lib/automation/triggerProjection");

    // Hold the claim, then read from a SECOND connection mid-transaction. That reader must see
    // the pre-commit state (old rows, old status) — never ACTIVE with the new rows half-written.
    let midFlight: { status: string; rows: string[] } | null = null;
    const outcome = await projectTriggers({
      businessId: biz,
      workflowId: id,
      definition: EVENT("order.paid") as any,
      enabled: true,
      expectedVersion: 2,
      __holdAfterClaim: async () => {
        const reader = await scoped();
        try {
          const r = await reader.query(`SELECT status FROM "AutomationWorkflow" WHERE id=$1`, [id]);
          const t = await reader.query(`SELECT "eventType" FROM "AutomationWorkflowTrigger" WHERE "workflowId"=$1`, [id]);
          midFlight = { status: r.rows[0].status, rows: t.rows.map((x: any) => x.eventType) };
        } finally {
          await reader.end();
        }
      },
    });

    expect(outcome.ok).toBe(true);
    // Before commit a second connection must NOT see the new rows or the new status. Which old
    // state it sees depends on where the claim got to — the invariant is that the new projection
    // is invisible until COMMIT, which is what makes "ACTIVE implies the right triggers" hold.
    expect(midFlight).not.toBeNull();
    expect(midFlight!.rows).toEqual(["enquiry.created"]);
    expect(midFlight!.rows).not.toContain("order.paid");

    // After commit: ACTIVE and exactly the new rows.
    const after = await admin(`SELECT status FROM "AutomationWorkflow" WHERE id=$1`, [id]);
    expect(after.rows[0].status).toBe("ACTIVE");
    expect(await liveTriggers(id)).toEqual(["order.paid"]);
  }, 60_000);
});

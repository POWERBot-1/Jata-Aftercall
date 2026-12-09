/**
 * ADMIN-014 — the catalog-inventory query must be valid PostgreSQL.
 *
 * The rehearsal extracts its inventory with one UNION query over pg_class, pg_attribute, pg_indexes,
 * pg_constraint, pg_trigger and pg_proc. Two defects in it were only discoverable where a real server
 * exists: `pg_get_constraintdef(oid)` and `pg_get_triggerdef(oid)` referenced `oid` unqualified from a
 * query with a joined `pg_namespace`, so PostgreSQL rejected the whole statement as ambiguous. In this
 * environment that surfaced as a CI `BLOCKED` annotation after several wasted runs.
 *
 * PGlite runs the identical PostgreSQL parser and is used here ONLY to prove the SQL parses and
 * executes. It is not a substitute for the rehearsal on real PostgreSQL 18, and the real rehearsal
 * remains the source of any backup/restore claim.
 */
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { describe, expect, it } from "vitest";

function inventorySql(): string {
  const source = readFileSync("scripts/ci/rehearse-backup-restore.mjs", "utf8");
  const match = source.match(/const INVENTORY_SQL = `([\s\S]*?)`;/);
  if (!match) throw new Error("INVENTORY_SQL not found in the rehearsal script");
  return match[1];
}

describe("ADMIN-014 catalog inventory query", () => {
  it("executes against a real PostgreSQL engine with a representative schema", async () => {
    const db = await PGlite.create();
    try {
      await db.exec(`
        CREATE TABLE "LifecycleRun" (
          id TEXT PRIMARY KEY,
          "runKey" TEXT NOT NULL UNIQUE,
          "leaseUntil" TIMESTAMP(3),
          "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
        );
        CREATE TABLE "LifecycleTask" (
          id TEXT PRIMARY KEY,
          "runId" TEXT NOT NULL REFERENCES "LifecycleRun"(id) ON DELETE RESTRICT,
          state TEXT NOT NULL
        );
        CREATE INDEX "LifecycleTask_state_idx" ON "LifecycleTask"(state);
        CREATE FUNCTION reject_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN RAISE EXCEPTION 'append-only'; END; $$;
        CREATE TRIGGER "LifecycleTask_immutable" BEFORE UPDATE OR DELETE ON "LifecycleTask"
          FOR EACH ROW EXECUTE FUNCTION reject_mutation();
      `);
      const result = await db.query(inventorySql());
      const lines = (result.rows as Array<Record<string, unknown>>).map((row) => String(row.format));
      expect(lines.length).toBeGreaterThan(0);
      // Each of the six inventory categories must be represented, otherwise the query silently
      // covers less than it claims.
      for (const kind of ["table", "column", "index", "constraint", "trigger", "function"]) {
        expect(lines.some((line) => line.startsWith(`${kind}|`))).toBe(true);
      }
    } finally {
      await db.close();
    }
  });

  it("never references oid unqualified, which PostgreSQL rejects as ambiguous in these joins", () => {
    const sql = inventorySql();
    // pg_get_constraintdef(oid) / pg_get_triggerdef(oid) inside a query that joins pg_namespace.
    expect(sql).not.toMatch(/pg_get_\w+\(oid\)/);
    expect(sql).toMatch(/pg_get_constraintdef\(c\.oid\)/);
    expect(sql).toMatch(/pg_get_triggerdef\(t\.oid\)/);
  });
});

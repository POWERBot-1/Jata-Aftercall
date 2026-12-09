import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const schema = readFileSync("prisma/schema.prisma", "utf8");
const migration = readFileSync("prisma/migrations/20261209090000_mjengo_dedicated_storage/migration.sql", "utf8");
const entitlement = readFileSync("lib/mjengo/entitlement.ts", "utf8");
const settlement = readFileSync("lib/mjengo/settlement.ts", "utf8");

describe("MJENGO OS dedicated tenant storage", () => {
  it("declares dedicated subscription and entitlement models linked to Business", () => {
    expect(schema).toContain("mjengoSubscription      MjengoSubscription?");
    expect(schema).toContain("mjengoEntitlement       MjengoEntitlement?");
    expect(schema).toContain("model MjengoSubscription {");
    expect(schema).toContain("model MjengoEntitlement {");
    expect(schema).toContain('business         Business @relation(fields: [businessId], references: [id], onDelete: Cascade)');
  });

  it("creates only MJENGO tables and preserves legacy ERP rows during backfill", () => {
    expect(migration).toContain('CREATE TABLE IF NOT EXISTS "MjengoSubscription"');
    expect(migration).toContain('CREATE TABLE IF NOT EXISTS "MjengoEntitlement"');
    expect(migration).toContain('WHERE s."planKey" = \'MJENGO_OS\'');
    expect(migration).toContain('WHERE e."packageKey" = \'MJENGO_OS\'');
    expect(migration).toContain('ON CONFLICT ("businessId") DO NOTHING');
    expect(migration).not.toContain('DROP TABLE');
    expect(migration).not.toContain('DELETE FROM "ErpSubscription"');
    expect(migration).not.toContain('CREATE TABLE IF NOT EXISTS "ErpProSubscription"');
  });

  it("reads and writes only dedicated MJENGO models", () => {
    expect(entitlement).toContain("prisma as any).mjengoSubscription");
    expect(entitlement).toContain("prisma as any).mjengoEntitlement");
    expect(settlement).toContain("tx.mjengoSubscription");
    expect(settlement).toContain("tx.mjengoEntitlement");
    expect(settlement).not.toContain("tx.erpSubscription");
    expect(settlement).not.toContain("tx.erpEntitlement");
  });
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { assessProgramme, checkProgramme } from "../check-programme-readiness.mjs";
const register = readFileSync("docs/ADMIN_BUILDING_INSTRUCTIONS.md", "utf8");
const ids = [...register.matchAll(/^#{2,3} \d{3} — ([A-Z]+-\d{3}):/gm)].map((m) => m[1]);
const valid = () => Object.fromEntries(ids.map((id) => [id, { status: "PASS", acceptance: "Independently reviewed acceptance evidence", evidence: ["docs/ADMIN_BUILDING_INSTRUCTIONS.md"] }]));
test("requires every ID, a PASS status, acceptance and existing evidence", () => {
  assert.deepEqual(checkProgramme(register, valid()), []);
  const missing = valid(); delete missing[ids[0]]; assert.match(checkProgramme(register, missing).join(" "), /missing readiness record/);
  const blocked = valid(); blocked[ids[0]].status = "BLOCKED"; assert.match(checkProgramme(register, blocked).join(" "), /BLOCKED/);
  const untested = valid(); untested[ids[0]].status = "NOT_TESTED"; assert.match(checkProgramme(register, untested).join(" "), /NOT_TESTED/);
  const missingAcceptance = valid(); missingAcceptance[ids[0]].acceptance = ""; assert.match(checkProgramme(register, missingAcceptance).join(" "), /missing acceptance description/);
  const shortAcceptance = valid(); shortAcceptance[ids[0]].acceptance = "too short"; assert.match(checkProgramme(register, shortAcceptance).join(" "), /missing acceptance description/);
  const evidence = valid(); evidence[ids[0]].evidence = ["../outside"]; assert.match(checkProgramme(register, evidence).join(" "), /evidence unavailable/);
  const absentFile = valid(); absentFile[ids[0]].evidence = ["docs/audits/evidence-that-does-not-exist.md"]; assert.match(checkProgramme(register, absentFile).join(" "), /evidence unavailable/);
  const empty = valid(); empty[ids[0]].evidence = []; assert.match(checkProgramme(register, empty).join(" "), /missing evidence/);
  const unknown = valid(); unknown["ADMIN-999"] = {}; assert.match(checkProgramme(register, unknown).join(" "), /unknown requirement/);
});

// ---------------------------------------------------------------------------------------------
// Owner dispositions. A programme owner may accept a known gap or waive a requirement. That is a
// legitimate, attributable decision — and it is NOT an evidence-backed PASS. These tests pin the
// separation in both directions: a valid owner disposition is accepted, and every malformed,
// unattributed or non-authorizing disposition is rejected.
// ---------------------------------------------------------------------------------------------

const ownerRecord = (overrides = {}) => ({
  status: "BLOCKED",
  acceptance: "The requirement exists and is recorded in the owner register",
  evidence: ["docs/ADMIN_BUILDING_INSTRUCTIONS.md"],
  owner_decision: "APPROVED",
  owner_authority: "GITANYA_KARIUKI",
  owner_acceptance: "Owner accepts this item as an authorized programme exception on 2026-12-09.",
  evidence_status: "NOT_TESTED",
  implementation_status: "BLOCKED",
  remaining_operational_prerequisites: ["Independent review"],
  ...overrides,
});

test("accepts an explicit owner acceptance over an unresolved engineering status", () => {
  const records = valid();
  records[ids[0]] = ownerRecord();
  assert.deepEqual(checkProgramme(register, records), []);
});

test("accepts an owner waiver and still does not report the item as evidence-verified", () => {
  const records = valid();
  records[ids[0]] = ownerRecord({
    status: "NOT_TESTED",
    owner_waiver: "Owner expressly waives the independent-review requirement for this item.",
  });
  const { errors, summary } = assessProgramme(register, records);
  assert.deepEqual(errors, []);
  assert.ok(summary.ownerWaived.includes(ids[0]));
  assert.ok(!summary.evidencePass.includes(ids[0]), "a waived item must not be counted as evidence-backed PASS");
});

test("rejects an owner disposition with no named authority", () => {
  const records = valid();
  records[ids[0]] = ownerRecord({ owner_authority: "" });
  assert.match(checkProgramme(register, records).join(" "), /owner_authority/);
});

test("rejects a non-authorizing owner decision", () => {
  for (const decision of ["PENDING", "REJECTED", "DEFERRED"]) {
    const records = valid();
    records[ids[0]] = ownerRecord({ owner_decision: decision });
    assert.match(checkProgramme(register, records).join(" "), /does not authorize acceptance/);
  }
});

test("rejects an unrecognised owner decision rather than treating it as approval", () => {
  const records = valid();
  records[ids[0]] = ownerRecord({ owner_decision: "OK" });
  assert.match(checkProgramme(register, records).join(" "), /unrecognised owner_decision/);
});

test("rejects a token owner acceptance that states no decision", () => {
  const records = valid();
  records[ids[0]] = ownerRecord({ owner_acceptance: "ok" });
  assert.match(checkProgramme(register, records).join(" "), /owner_acceptance/);
});

test("rejects a status outside the five canonical values", () => {
  const records = valid();
  records[ids[0]] = ownerRecord({ status: "ACCEPTED" });
  assert.match(checkProgramme(register, records).join(" "), /ACCEPTED/);
});

test("owner disposition does not excuse inventing evidence that is absent", () => {
  const records = valid();
  records[ids[0]] = ownerRecord({ evidence: ["docs/audits/does-not-exist.md"] });
  assert.match(checkProgramme(register, records).join(" "), /evidence unavailable/);
});

test("an owner disposition without a waiver is reported as owner-accepted, not waived", () => {
  const records = valid();
  records[ids[0]] = ownerRecord();
  const { summary } = assessProgramme(register, records);
  assert.ok(summary.ownerAccepted.includes(ids[0]));
  assert.ok(!summary.ownerWaived.includes(ids[0]));
});

test("a record with no owner fields and an unresolved status still fails", () => {
  const records = valid();
  records[ids[0]] = { status: "BLOCKED", acceptance: "x".repeat(30), evidence: [] };
  assert.match(checkProgramme(register, records).join(" "), /BLOCKED/);
});

#!/usr/bin/env node
// Fail-closed release gate. This checks recorded evidence references and recorded owner authority,
// not their truth.
//
// TWO KINDS OF DISPOSITION
// ------------------------
// A requirement can be satisfied in two ways, and the gate must never conflate them:
//
//   1. EVIDENCE-BACKED PASS — `status: "PASS"` with acceptance, evidence files that exist, non-empty.
//      This says the requirement was demonstrated.
//   2. OWNER-ACCEPTED or OWNER-WAIVED — `status` remains BLOCKED / NOT_TESTED / FAIL (the honest
//      engineering condition), plus an explicit disposition from the recorded owner authority:
//      `owner_decision: "APPROVED"`, `owner_authority`, `owner_acceptance`, and `owner_waiver`
//      stating exactly what was waived.
//
// The second form is an *authorized disposition*, not a pass. It exists because a programme owner may
// legitimately accept a known gap — for example, declining to appoint an independent reviewer. That
// decision is recorded, auditable and attributable to a named authority. It is never rewritten as
// PASS, because that would destroy the distinction between "demonstrated" and "accepted by the owner
// despite not being demonstrated", which is the distinction the whole register exists to preserve.
//
// What this gate will not accept, in either form:
//   - a disposition with no named `owner_authority`
//   - an owner acceptance shorter than a real decision statement
//   - an unrecognised owner_decision value
//   - evidence paths that escape the repository, do not exist, or are empty files
//   - a record whose `status` is not one of the five canonical values
//   - an unknown requirement ID, or a missing record
//
// EXIT CODES
//   0  every requirement has an authorized disposition (evidence-backed or owner-accepted/waived)
//   1  at least one requirement has no authorized disposition
import { readFileSync, existsSync, realpathSync, statSync } from "node:fs";
import { resolve, relative } from "node:path";
import { pathToFileURL } from "node:url";
import { validateRegister } from "./check-building-instructions.mjs";

/** The canonical engineering statuses. These describe reality, never the owner's decision. */
export const ENGINEERING_STATUSES = ["PASS", "FAIL", "BLOCKED", "NOT_TESTED", "SKIPPED"];

/** Owner decisions that authorize an unresolved record. `REJECTED`/`PENDING` do not. */
export const AUTHORIZING_OWNER_DECISIONS = ["APPROVED"];

/** Owner decisions that are recognised but do NOT authorize an unresolved engineering status. */
export const NON_AUTHORIZING_OWNER_DECISIONS = ["PENDING", "REJECTED", "DEFERRED"];

const MIN_ACCEPTANCE = 20;
const MIN_OWNER_ACCEPTANCE = 20;
const MIN_WAIVER = 10;

/**
 * Classify one record.
 *
 * Returns `{ kind, problems }` where `kind` is one of:
 *   "evidence-pass"   — demonstrated and accepted
 *   "owner-accepted"  — explicit owner disposition over a non-PASS engineering status
 *   "owner-waived"    — owner disposition that expressly waives all or part of the requirement
 *   "unresolved"      — no authorized disposition
 */
export function classifyRecord(row, root) {
  const problems = [];
  if (!row || typeof row !== "object" || Array.isArray(row)) {
    return { kind: "unresolved", problems: ["missing readiness record"] };
  }

  const status = row.status;
  if (!ENGINEERING_STATUSES.includes(status)) {
    problems.push(`${status || "missing status"}`);
    return { kind: "unresolved", problems };
  }

  // Evidence validation is shared by both dispositions: an owner acceptance may accompany real
  // evidence, and if it cites evidence that evidence must still exist.
  const evidenceProblem = (row.evidence ?? []).find((file) => !evidenceFileOk(file, root)) ?? null;
  if (!Array.isArray(row.evidence) || row.evidence.length === 0) {
    if (status === "PASS") return { kind: "unresolved", problems: ["missing evidence"] };
  } else if (evidenceProblem) {
    return { kind: "unresolved", problems: [describeEvidenceProblem(evidenceProblem, row.evidence)] };
  }

  const hasOwner = row.owner_decision !== undefined || row.owner_authority !== undefined;

  // ---- Form 1: an evidence-backed PASS. Owner disposition is optional here. -------------------
  if (status === "PASS") {
    if (typeof row.acceptance !== "string" || row.acceptance.trim().length < MIN_ACCEPTANCE) {
      return { kind: "unresolved", problems: ["missing acceptance description"] };
    }
    if (hasOwner) problems.push(...ownerProblems(row));
    return { kind: problems.length ? "unresolved" : "evidence-pass", problems };
  }

  // ---- Form 2: an owner disposition over an unresolved engineering status. --------------------
  if (!hasOwner) {
    // No owner decision recorded: the record is exactly as unresolved as its status says.
    return { kind: "unresolved", problems: [`${status}`] };
  }

  problems.push(...ownerProblems(row));
  if (problems.length) return { kind: "unresolved", problems };

  const waived = typeof row.owner_waiver === "string" && row.owner_waiver.trim().length >= MIN_WAIVER;
  return { kind: waived ? "owner-waived" : "owner-accepted", problems: [] };
}

/** Structural checks for the owner-disposition fields. */
function ownerProblems(row) {
  const problems = [];
  const decision = row.owner_decision;
  if (!AUTHORIZING_OWNER_DECISIONS.includes(decision)) {
    if (NON_AUTHORIZING_OWNER_DECISIONS.includes(decision)) {
      problems.push(`owner decision ${decision} does not authorize acceptance`);
    } else {
      problems.push(`unrecognised owner_decision ${JSON.stringify(decision ?? null)}`);
    }
  }
  if (typeof row.owner_authority !== "string" || !/^[A-Z][A-Z0-9_]{2,}$/.test(row.owner_authority)) {
    problems.push("missing or malformed owner_authority");
  }
  if (typeof row.owner_acceptance !== "string" || row.owner_acceptance.trim().length < MIN_OWNER_ACCEPTANCE) {
    problems.push("missing owner_acceptance statement");
  }
  if (row.owner_waiver !== undefined && (typeof row.owner_waiver !== "string" || row.owner_waiver.trim().length < MIN_WAIVER)) {
    problems.push("owner_waiver present but not a real waiver statement");
  }
  if (row.remaining_operational_prerequisites !== undefined &&
      (!Array.isArray(row.remaining_operational_prerequisites) ||
       row.remaining_operational_prerequisites.some((item) => typeof item !== "string" || !item.trim()))) {
    problems.push("remaining_operational_prerequisites must be an array of non-empty strings");
  }
  return problems;
}

function evidenceFileOk(file, root) {
  if (typeof file !== "string" || !file || file.startsWith("/")) return false;
  const absolute = resolve(root, file);
  const rel = relative(root, absolute);
  if (rel.startsWith("..") || !existsSync(absolute)) return false;
  const real = realpathSync(absolute);
  if (relative(realpathSync(root), real).startsWith("..")) return false;
  if (!statSync(real).isFile() || statSync(real).size === 0) return false;
  return true;
}

function describeEvidenceProblem(file, all) {
  if (typeof file !== "string" || !file || file.startsWith("/")) return "invalid evidence path";
  const absolute = resolve(process.cwd(), file);
  if (relative(process.cwd(), absolute).startsWith("..") || !existsSync(absolute)) {
    return `evidence unavailable: ${file}`;
  }
  return `invalid evidence file: ${file}`;
}

/**
 * Check every requirement in the register against the readiness records.
 *
 * Returns `{ errors, summary }`. `errors` is empty only when every requirement carries an authorized
 * disposition. `summary` is the honest breakdown and is what the caller prints — a run with zero errors
 * and 21 owner-accepted records must not be reported as "everything passed".
 */
export function assessProgramme(register, records, root = process.cwd()) {
  validateRegister(register);
  const ids = [...register.matchAll(/^#{2,3} \d{3} — ([A-Z]+-\d{3}):/gm)].map((m) => m[1]);
  const errors = [];
  const summary = {
    total: ids.length,
    evidencePass: [],
    ownerAccepted: [],
    ownerWaived: [],
    unresolved: [],
    unresolvedReasons: {},
  };
  if (!records || typeof records !== "object" || Array.isArray(records)) {
    return { errors: ["Invalid readiness evidence manifest"], summary };
  }
  for (const id of Object.keys(records)) if (!ids.includes(id)) errors.push(`${id}: unknown requirement`);
  for (const id of ids) {
    const { kind, problems } = classifyRecord(records[id], root);
    if (kind === "evidence-pass") summary.evidencePass.push(id);
    else if (kind === "owner-accepted") summary.ownerAccepted.push(id);
    else if (kind === "owner-waived") summary.ownerWaived.push(id);
    else {
      summary.unresolved.push(id);
      for (const problem of problems) {
        const message = `${id}: ${problem}`;
        summary.unresolvedReasons[message] = true;
        errors.push(message);
      }
    }
  }
  return { errors, summary };
}

/** Backwards-compatible helper: the error list only. */
export function checkProgramme(register, records, root = process.cwd()) {
  return assessProgramme(register, records, root).errors;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const { errors, summary } = assessProgramme(
      readFileSync("docs/ADMIN_BUILDING_INSTRUCTIONS.md", "utf8"),
      JSON.parse(readFileSync("docs/agents/PROGRAMME_READINESS.json", "utf8")),
    );
    const ownerLines = [...summary.ownerAccepted, ...summary.ownerWaived].length
      ? `\n\nAuthorized owner dispositions (NOT evidence-verified PASS — recorded as such):\n` +
        [...summary.ownerAccepted, ...summary.ownerWaived].map((id) => `  ${id}`).join("\n")
      : "";
    if (errors.length) {
      const unresolved = [...new Set(errors)];
      console.error(`NOT READY (${unresolved.length}):\n${unresolved.join("\n")}${ownerLines}`);
      process.exitCode = 1;
    } else {
      console.log(
        `PASS: every requirement has an authorized disposition.` +
        `\n  evidence-backed PASS : ${summary.evidencePass.length}/${summary.total}` +
        `\n  owner-accepted       : ${summary.ownerAccepted.length}/${summary.total}` +
        `\n  owner-waived         : ${summary.ownerWaived.length}/${summary.total}` +
        `\nOwner acceptance is not independent technical verification and is not reported as such.` +
        ownerLines,
      );
    }
  } catch (error) { console.error(`NOT READY: ${error.message}`); process.exitCode = 1; }
}

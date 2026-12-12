import test from "node:test";
import assert from "node:assert/strict";
import {
  evaluateRetiredRouteProbe,
  resolveRetiredRouteMode,
} from "../ci/live-production-readonly-probe.mjs";

test("resolveRetiredRouteMode defaults strictly to post-deploy", () => {
  assert.equal(resolveRetiredRouteMode(undefined), "post-deploy");
  assert.equal(resolveRetiredRouteMode(""), "post-deploy");
  assert.equal(resolveRetiredRouteMode("anything-else"), "post-deploy");
  assert.equal(resolveRetiredRouteMode("post-deploy"), "post-deploy");
  assert.equal(resolveRetiredRouteMode("pre-deploy"), "pre-deploy");
});

test("post-deploy mode strictly accepts 404 only and rejects 401/200/500", () => {
  assert.equal(evaluateRetiredRouteProbe({ status: 404, json: null }, "post-deploy"), true);
  assert.equal(evaluateRetiredRouteProbe({ status: 401, json: { error: "Please sign in" } }, "post-deploy"), false);
  assert.equal(evaluateRetiredRouteProbe({ status: 200, json: { ok: true } }, "post-deploy"), false);
  assert.equal(evaluateRetiredRouteProbe({ status: 500, json: { error: "boom" } }, "post-deploy"), false);
});

test("pre-deploy mode accepts fail-closed 401 (with JSON error, no tenant payload) or 404, and rejects open/leaking/5xx responses", () => {
  assert.equal(evaluateRetiredRouteProbe({ status: 404, json: null }, "pre-deploy"), true);
  assert.equal(evaluateRetiredRouteProbe({ status: 401, json: { error: "Please sign in to continue." } }, "pre-deploy"), true);
  // Reject 401 without error body or with leaked tenant data
  assert.equal(evaluateRetiredRouteProbe({ status: 401, json: null }, "pre-deploy"), false);
  assert.equal(evaluateRetiredRouteProbe({ status: 401, json: { error: "nope", document: { id: "x" } } }, "pre-deploy"), false);
  assert.equal(evaluateRetiredRouteProbe({ status: 401, json: { error: "nope", websites: [] } }, "pre-deploy"), false);
  // Reject open / redirect / server error
  assert.equal(evaluateRetiredRouteProbe({ status: 200, json: { ok: true } }, "pre-deploy"), false);
  assert.equal(evaluateRetiredRouteProbe({ status: 302, json: null }, "pre-deploy"), false);
  assert.equal(evaluateRetiredRouteProbe({ status: 500, json: { error: "server" } }, "pre-deploy"), false);
});

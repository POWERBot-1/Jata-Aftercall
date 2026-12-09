import { test } from "node:test";
import assert from "node:assert/strict";
import { assertDisposable, canonicalFinding, withDatabase } from "../ci/rehearse-backup-restore.mjs";

// ADMIN-014 safety contract. The rehearsal itself needs a real PostgreSQL 18 with
// pg_dump/pg_restore/psql, which runs in CI. What must be provable everywhere is the part that
// decides *where* the rehearsal may write. A recovery rehearsal that can be aimed at production
// is a worse liability than no rehearsal at all, so each refusal path is pinned here.

const rehearsalDb = (host = "localhost", name = "jata_rehearsal_abc_123") =>
  `postgresql://jata_ci:pw@${host}:5432/${name}?schema=public`;

test("accepts a localhost rehearsal database", () => {
  assert.doesNotThrow(() => assertDisposable(rehearsalDb()));
});

test("accepts 127.0.0.1 and a bracketed IPv6 loopback", () => {
  assert.doesNotThrow(() => assertDisposable(rehearsalDb("127.0.0.1")));
  // IPv6 literals must be bracketed in a URL; bare `::1` is not a parseable authority.
  assert.doesNotThrow(() => assertDisposable(rehearsalDb("[::1]")));
});

test("rejects an unbracketed IPv6 literal rather than guessing", () => {
  assert.throws(() => assertDisposable(rehearsalDb("::1")), /not a usable connection URL/);
});

test("refuses a remote host without an explicit override", () => {
  assert.throws(() => assertDisposable(rehearsalDb("db.production.internal")), /refusing non-local host/);
});

test("refuses the provider host by name", () => {
  assert.throws(
    () => assertDisposable("postgresql://u:p@ep-cool-name.eu-central-1.aws.neon.tech/neondb"),
    /refusing non-local host/,
  );
});

test("refuses a local database whose name is not a rehearsal database", () => {
  assert.throws(() => assertDisposable(rehearsalDb("localhost", "jata_production")), /must start with jata_rehearsal_/);
});

test("refuses a remote host even when the database name looks disposable", () => {
  assert.throws(
    () => assertDisposable(rehearsalDb("db.production.internal", "jata_rehearsal_x")),
    /refusing non-local host/,
  );
});

test("permits a remote host only through the explicit override", () => {
  assert.doesNotThrow(() =>
    assertDisposable(rehearsalDb("db.internal", "jata_rehearsal_x"), { allowRemoteHost: true }),
  );
});

test("still refuses a production database name even with the remote override", () => {
  assert.throws(
    () => assertDisposable(rehearsalDb("db.internal", "jata_production"), { allowRemoteHost: true }),
    /must start with jata_rehearsal_/,
  );
});

test("rejects a string that is not a connection URL", () => {
  assert.throws(() => assertDisposable("not-a-url"), /not a usable connection URL/);
});

test("accepts a loopback source database that is not rehearsal-prefixed", () => {
  // CI migrates its disposable database as `jata_verify` and passes it as the read-only source.
  // Requiring the rehearsal prefix on the SOURCE was over-strict and made the CI step exit 2 before
  // running a single check. Only the databases this script creates carry the prefix.
  assert.doesNotThrow(() =>
    assertDisposable("postgresql://jata:jata@127.0.0.1:5432/jata_verify?schema=public", { requirePrefix: false }),
  );
});

test("the prefix rule still applies to databases this script creates", () => {
  assert.throws(() => assertDisposable(rehearsalDb("localhost", "jata_verify")), /must start with jata_rehearsal_/);
});

test("a non-prefixed source is still refused on a remote host", () => {
  assert.throws(
    () => assertDisposable("postgresql://u:p@db.remote.internal:5432/jata_verify", { requirePrefix: false }),
    /refusing non-local host/,
  );
});

test("never echoes a password in a refusal message", () => {
  let message = "";
  try {
    assertDisposable("postgresql://user:sup3r-s3cret@db.remote.internal:5432/jata_rehearsal_x");
  } catch (error) {
    message = error.message;
  }
  assert.match(message, /refusing non-local host/);
  assert.doesNotMatch(message, /sup3r-s3cret/);
});

// libpq rejects Prisma's `?schema=public` as an invalid URI query parameter and exits before doing any
// work. That made the CI step a no-op in the only environment where it can execute, so the transform
// from a Prisma connection string to something libpq accepts is pinned here.
test("strips Prisma's schema parameter, which libpq rejects", () => {
  const out = withDatabase("postgresql://jata:jata@127.0.0.1:5432/jata_verify?schema=public", "jata_verify");
  assert.doesNotMatch(out, /[?&]schema=/);
});

test("translates schema into libpq's search_path rather than dropping it", () => {
  const out = withDatabase("postgresql://u:p@127.0.0.1:5432/db?schema=tenant_a", "db");
  assert.match(out, /options=/);
  assert.match(decodeURIComponent(out), /search_path=tenant_a/);
});

test("replaces the database component and leaves credentials intact for libpq", () => {
  const out = withDatabase("postgresql://jata:jata@127.0.0.1:5432/jata_verify", "jata_rehearsal_restore_1");
  assert.match(out, /\/jata_rehearsal_restore_1$/);
  assert.match(out, /jata:jata@/);
});

test("encodes the search_path separator as %20, not +", () => {
  // URLSearchParams would emit "-c+search_path=public". PostgreSQL does not treat "+" as a space in
  // this position and refuses the connection with `unrecognized configuration parameter
  // "+search_path"`. That is a real CI failure this test exists to prevent.
  const out = withDatabase("postgresql://u:p@127.0.0.1:5432/db?schema=public", "db");
  assert.doesNotMatch(out, /\+/);
  assert.match(out, /-c%20search_path%3Dpublic/);
});

// PostgreSQL re-prints CHECK expressions through pg_dump/pg_restore, so raw text comparison reported a
// phantom constraint difference on every restore: ((A AND B) AND C) returns as (A AND B AND C).
test("canonicalises parenthesisation of a CHECK constraint", () => {
  const a = 'constraint|X_check|CHECK ((((length("a") >= 1) AND (length("a") <= 255)) AND ((length("b") >= 1))))';
  const b = 'constraint|X_check|CHECK (((length("a") >= 1) AND (length("a") <= 255)) AND ((length("b") >= 1)))';
  assert.equal(canonicalFinding(a), canonicalFinding(b));
});

test("does not canonicalise away a genuine constraint difference", () => {
  const a = 'constraint|X_check|CHECK ((length("a") >= 1))';
  const b = 'constraint|X_check|CHECK ((length("a") >= 2))';
  assert.notEqual(canonicalFinding(a), canonicalFinding(b));
});

test("leaves non-constraint inventory lines untouched", () => {
  assert.equal(canonicalFinding("table|X|ok"), "table|X|ok");
  assert.equal(canonicalFinding('column|X.a|text|null'), 'column|X.a|text|null');
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { assertDisposable } from "../ci/rehearse-backup-restore.mjs";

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

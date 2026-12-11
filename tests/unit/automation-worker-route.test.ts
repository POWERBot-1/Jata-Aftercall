/**
 * Worker cron route — the gate between "the code exists" and "the scheduler is live".
 *
 * These tests are about refusal. In every failure mode below the correct behaviour is that
 * nothing runs: a misconfigured deployment must not start executing customer workflows or
 * spending provider quota because a route happened to be reachable.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const runWorkerPass = vi.fn();

vi.mock("@/lib/automation/worker", () => ({
  runWorkerPass,
  DEFAULT_LEASE_MS: 120_000,
}));

const ENV_KEYS = ["AUTOMATION_WORKER_ENABLED", "AUTOMATION_WORKER_SECRET", "AUTOMATION_WORKER_ID"] as const;
const saved: Record<string, string | undefined> = {};

beforeEach(() => {
  for (const key of ENV_KEYS) saved[key] = process.env[key];
  runWorkerPass.mockReset();
  runWorkerPass.mockResolvedValue({
    owner: "worker_test",
    durationMs: 12,
    sweep: { recovered: 0, deadLettered: 0 },
    events: { claimed: 2, dispatched: 2, failed: 0, deadLettered: 0, skipped: 0, dispatches: [], durationMs: 8 },
    schedules: { tenants: 1, started: 1, results: [] },
  });
});

afterEach(() => {
  for (const key of ENV_KEYS) {
    if (saved[key] === undefined) delete process.env[key];
    else process.env[key] = saved[key];
  }
});

const SECRET = "a".repeat(40);

async function call(headers: Record<string, string> = {}) {
  const { POST } = await import("@/app/api/cron/automation-worker/route");
  const response = await POST(
    new Request("http://localhost/api/cron/automation-worker", { method: "POST", headers }),
  );
  return { status: response.status, body: (await response.json()) as Record<string, unknown> };
}

describe("automation worker route", () => {
  it("is unavailable when the enable flag is absent — despite a valid secret", async () => {
    delete process.env.AUTOMATION_WORKER_ENABLED;
    process.env.AUTOMATION_WORKER_SECRET = SECRET;

    const { status } = await call({ authorization: `Bearer ${SECRET}` });

    expect(status).toBe(503);
    expect(runWorkerPass).not.toHaveBeenCalled();
  });

  it("is unavailable when the enable flag is anything but true", async () => {
    process.env.AUTOMATION_WORKER_ENABLED = "1";
    process.env.AUTOMATION_WORKER_SECRET = SECRET;

    expect((await call({ authorization: `Bearer ${SECRET}` })).status).toBe(503);
    expect(runWorkerPass).not.toHaveBeenCalled();
  });

  it("refuses to run with a short secret rather than accepting a weak one", async () => {
    process.env.AUTOMATION_WORKER_ENABLED = "true";
    process.env.AUTOMATION_WORKER_SECRET = "too-short";

    const { status } = await call({ authorization: "Bearer too-short" });

    expect(status).toBe(503);
    expect(runWorkerPass).not.toHaveBeenCalled();
  });

  it("rejects a wrong bearer token with 401 and runs nothing", async () => {
    process.env.AUTOMATION_WORKER_ENABLED = "true";
    process.env.AUTOMATION_WORKER_SECRET = SECRET;

    expect((await call({ authorization: `Bearer ${"b".repeat(40)}` })).status).toBe(401);
    expect((await call({})).status).toBe(401);
    expect(runWorkerPass).not.toHaveBeenCalled();
  });

  it("runs a pass with the correct secret and reports its counts", async () => {
    process.env.AUTOMATION_WORKER_ENABLED = "true";
    process.env.AUTOMATION_WORKER_SECRET = SECRET;
    process.env.AUTOMATION_WORKER_ID = "worker_staging_1";

    const { status, body } = await call({ authorization: `Bearer ${SECRET}` });

    expect(status).toBe(200);
    expect(runWorkerPass).toHaveBeenCalledTimes(1);
    expect(body.claimed).toBe(2);
    expect(body.schedulesStarted).toBe(1);
    expect(body.owner).toBe("worker_test");
  });

  it("reports a pass failure as a 500 without leaking internals", async () => {
    process.env.AUTOMATION_WORKER_ENABLED = "true";
    process.env.AUTOMATION_WORKER_SECRET = SECRET;
    runWorkerPass.mockRejectedValue(new Error("connection string postgres://secret@host/db"));

    const { status, body } = await call({ authorization: `Bearer ${SECRET}` });

    expect(status).toBe(500);
    expect(JSON.stringify(body)).not.toContain("postgres://");
  });

  it("answers GET with 405 so a cron prober does not silently trigger work", async () => {
    process.env.AUTOMATION_WORKER_ENABLED = "true";
    process.env.AUTOMATION_WORKER_SECRET = SECRET;
    const { GET } = await import("@/app/api/cron/automation-worker/route");

    const response = await GET();

    expect(response.status).toBe(405);
    expect(runWorkerPass).not.toHaveBeenCalled();
  });

  it("marks its responses uncacheable", async () => {
    process.env.AUTOMATION_WORKER_ENABLED = "true";
    process.env.AUTOMATION_WORKER_SECRET = SECRET;
    const { POST } = await import("@/app/api/cron/automation-worker/route");

    const response = await POST(
      new Request("http://localhost/api/cron/automation-worker", {
        method: "POST",
        headers: { authorization: `Bearer ${SECRET}` },
      }),
    );

    expect(response.headers.get("cache-control")).toContain("no-store");
  });
});

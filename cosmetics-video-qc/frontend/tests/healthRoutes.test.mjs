import test, { beforeEach } from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";

register("./support/jsxLoader.mjs", import.meta.url);

process.env.NEXT_PUBLIC_SUPABASE_URL = "http://supabase.test";
process.env.SUPABASE_SERVICE_ROLE_KEY = "service-role-key";
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "anon-key";
process.env.ON_DEMAND_WAKE = "local";
delete process.env.FLY_API_TOKEN;
delete process.env.FLY_APP_NAME;
delete process.env.FLY_WORKER_MACHINE_ID;

const { GET: publicHealth } = await import("../src/app/api/health/route.js");
const { GET: detailHealth } = await import("../src/app/api/health/detail/route.js");

const NOW = Date.now();
const HEARTBEAT = {
  key: "__system_worker_heartbeat",
  updated_at: new Date(NOW - 5_000).toISOString(),
  value: {
    system_status: "SYSTEM ONLINE",
    status: "200 OK",
    timestamp: (NOW - 5_000) / 1000,
    last_poll_at: (NOW - 3_000) / 1000,
    job_hard_timeout_sec: 1800,
    worker_kind: "fly",
    last_job_status: "completed",
    consecutive_degraded_or_failed_jobs: 0,
  },
};

function installPostgrest() {
  globalThis.fetch = async (input) => {
    const url = new URL(String(typeof input === "string" ? input : input.url));
    const table = url.pathname.split("/").pop();
    if (table === "settings") {
      const keyFilter = url.searchParams.get("key");
      if (keyFilter && keyFilter.startsWith("in.(")) {
        return new Response(JSON.stringify([HEARTBEAT]), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      return new Response(JSON.stringify([]), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    return new Response(JSON.stringify([]), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };
}

beforeEach(() => {
  installPostgrest();
  globalThis.__testCurrentUser = { id: "user-1", email: "tester@example.com" };
});

test("R2-5 the public health body contains only the uptime contract", async () => {
  const response = await publicHealth();
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.deepEqual(Object.keys(body).sort(), [
    "deployPaused", "heartbeatFreshness", "reason", "status", "timestamp", "version", "worker",
  ].sort());
  for (const hidden of [
    "workerKind", "lastPollAgeSec", "lastJobStatus", "lastJobFinishedAt",
    "consecutiveDegradedOrFailedJobs", "wakeWarning", "queue", "busy", "displayState",
  ]) {
    assert.equal(body[hidden], undefined, `${hidden} must not be public`);
  }
  assert.match(response.headers.get("cache-control"), /s-maxage=2/);
});

test("R2-5 the detail endpoint rejects anonymous requests", async () => {
  globalThis.__testCurrentUser = null;
  const response = await detailHealth();
  assert.equal(response.status, 401);
  assert.equal((await response.json()).error, "Authentication required");
  assert.equal(response.headers.get("cache-control"), "private, no-store");
});

test("R2-5 a signed-in detail response has the diagnostics and never a public cache", async () => {
  const response = await detailHealth();
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.workerKind, "fly");
  assert.equal(body.lastJobStatus, "completed");
  assert.equal(body.busy, false);
  assert.equal(typeof body.lastPollAgeSec, "number");
  assert.equal(body.consecutiveDegradedOrFailedJobs, 0);
  assert.ok(body.queue);
  assert.equal(body.wakeWarning, null);
  assert.equal(response.headers.get("cache-control"), "private, no-store");
});

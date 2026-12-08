import test, { beforeEach } from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";

register("./support/jsxLoader.mjs", import.meta.url);

process.env.NEXT_PUBLIC_SUPABASE_URL = "http://supabase.test";
process.env.SUPABASE_SERVICE_ROLE_KEY = "service-role-key";
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "anon-key";
process.env.PREDICTION_CHECKPOINT_CRON_SECRET = "test-checkpoint-secret";
delete process.env.FLY_API_TOKEN;
delete process.env.FLY_APP_NAME;
delete process.env.FLY_WORKER_MACHINE_ID;

const { GET, POST } = await import("../src/app/api/cron/prediction-checkpoints/route.js");
const { isPublicPath } = await import("../src/lib/supabaseAuthMiddleware.js");

let dueJobs;
let heartbeatRow;
let cronSettingsRow;
let cronSettingsReadError;
let settingsUpserts;
let linkedRuns;
let existingJobs;
let rpcCalls;

function installMockSupabase() {
  dueJobs = [];
  heartbeatRow = null;
  cronSettingsRow = null;
  cronSettingsReadError = false;
  settingsUpserts = [];
  linkedRuns = [];
  existingJobs = [];
  rpcCalls = [];

  globalThis.fetch = async (input, init = {}) => {
    const url = new URL(String(typeof input === "string" ? input : input.url));
    const path = url.pathname;
    const method = (init.method || "GET").toUpperCase();

    if (path.endsWith("/rpc/sweep_prediction_checkpoint_jobs")) {
      rpcCalls.push({ name: "sweep_prediction_checkpoint_jobs", body: JSON.parse(init.body || "{}") });
      return new Response(JSON.stringify([{ missed_count: 0, expired_retry_count: 0, reclaimed_count: 0, failed_lease_count: 0 }]), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    if (path.endsWith("/rpc/seed_prediction_checkpoint_jobs")) {
      rpcCalls.push({ name: "seed_prediction_checkpoint_jobs", body: JSON.parse(init.body || "{}") });
      return new Response(JSON.stringify([{ jobs_created: 4 }]), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    if (path.endsWith("/prediction_runs")) {
      return new Response(JSON.stringify(linkedRuns), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    if (path.endsWith("/prediction_checkpoint_jobs")) {
      if (url.searchParams.get("prediction_run_id")) {
        return new Response(JSON.stringify(existingJobs), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      return new Response(JSON.stringify(dueJobs), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    if (path.endsWith("/settings")) {
      if (method === "POST") {
        settingsUpserts.push(JSON.parse(init.body || "{}"));
        return new Response(JSON.stringify([]), { status: 200, headers: { "content-type": "application/json" } });
      }
      const keyFilter = url.searchParams.get("key") || "";
      if (keyFilter.includes("__system_prediction_checkpoint_cron")) {
        if (cronSettingsReadError) {
          return new Response(JSON.stringify({ message: "simulated read failure" }), {
            status: 500,
            headers: { "content-type": "application/json" },
          });
        }
        return new Response(JSON.stringify(cronSettingsRow), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      return new Response(JSON.stringify(heartbeatRow), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    return new Response(JSON.stringify([]), { status: 200, headers: { "content-type": "application/json" } });
  };
}

beforeEach(() => {
  installMockSupabase();
});

test("middleware allowlists exact /api/cron/prediction-checkpoints path and not prefixes", () => {
  assert.equal(isPublicPath("/api/cron/prediction-checkpoints"), true);
  assert.equal(isPublicPath("/api/cron/prediction-checkpoints/extra"), false);
  assert.equal(isPublicPath("/api/cron/unknown"), false);
});

test("cron route rejects missing or wrong secret with 401", async () => {
  const noAuth = await GET(new Request("http://localhost/api/cron/prediction-checkpoints"));
  assert.equal(noAuth.status, 401);

  const badAuth = await POST(new Request("http://localhost/api/cron/prediction-checkpoints", {
    method: "POST",
    headers: { authorization: "Bearer wrong-secret" },
  }));
  assert.equal(badAuth.status, 401);
});

test("cron route sweeps, seeds missing jobs, and does not wake when idle", async () => {
  linkedRuns = [
    {
      id: "run-unseeded",
      platform: "instagram",
      published_at: "2026-12-01T10:00:00.000Z",
      link_generation: 1,
    },
  ];
  const res = await POST(new Request("http://localhost/api/cron/prediction-checkpoints", {
    method: "POST",
    headers: { authorization: "Bearer test-checkpoint-secret" },
  }));
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.seededRuns, 1);
  assert.equal(body.claimableCount, 0);
  assert.equal(body.wakeAttempted, false);
  assert.ok(rpcCalls.some((c) => c.name === "sweep_prediction_checkpoint_jobs"));
  assert.ok(rpcCalls.some((c) => c.name === "seed_prediction_checkpoint_jobs"));
});

test("cron route does not wake when claimable job exists but worker heartbeat is fresh", async () => {
  const now = Date.now();
  dueJobs = [
    {
      id: "job-due-1",
      status: "pending",
      attempts: 0,
      due_at: new Date(now - 60_000).toISOString(),
      grace_ends_at: new Date(now + 3600_000).toISOString(),
      late_ends_at: new Date(now + 12 * 3600_000).toISOString(),
      next_attempt_at: null,
    },
  ];
  heartbeatRow = {
    key: "__system_worker_heartbeat",
    updated_at: new Date(now - 10_000).toISOString(),
    value: { timestamp: Math.floor((now - 10_000) / 1000), system_status: "SYSTEM ONLINE", status: "200 OK" },
  };

  const res = await GET(new Request("http://localhost/api/cron/prediction-checkpoints", {
    headers: { authorization: "Bearer test-checkpoint-secret" },
  }));
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.claimableCount, 1);
  assert.equal(body.heartbeatFresh, true);
  assert.equal(body.wakeAttempted, false);
});

test("cron route attempts wake when claimable job exists and heartbeat is stale", async () => {
  const now = Date.now();
  dueJobs = [
    {
      id: "job-due-2",
      status: "pending",
      attempts: 0,
      due_at: new Date(now - 60_000).toISOString(),
      grace_ends_at: new Date(now + 3600_000).toISOString(),
      late_ends_at: new Date(now + 12 * 3600_000).toISOString(),
      next_attempt_at: null,
    },
  ];
  heartbeatRow = {
    key: "__system_worker_heartbeat",
    updated_at: new Date(now - 600_000).toISOString(),
    value: { timestamp: Math.floor((now - 600_000) / 1000) },
  };

  const res = await GET(new Request("http://localhost/api/cron/prediction-checkpoints", {
    headers: { authorization: "Bearer test-checkpoint-secret" },
  }));
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.claimableCount, 1);
  assert.equal(body.heartbeatFresh, false);
  assert.equal(body.wakeAttempted, true);
});

test("cron route treats an expired-lease running job as claimable and wakes worker", async () => {
  const now = Date.now();
  dueJobs = [
    {
      id: "job-expired-lease",
      status: "running",
      attempts: 1,
      catch_up: false,
      locked_until: new Date(now - 60_000).toISOString(),
      due_at: new Date(now - 3600_000).toISOString(),
      grace_ends_at: new Date(now + 3600_000).toISOString(),
      late_ends_at: new Date(now + 12 * 3600_000).toISOString(),
      next_attempt_at: null,
    },
  ];
  heartbeatRow = {
    key: "__system_worker_heartbeat",
    updated_at: new Date(now - 600_000).toISOString(),
    value: { timestamp: Math.floor((now - 600_000) / 1000) },
  };

  const res = await GET(new Request("http://localhost/api/cron/prediction-checkpoints", {
    headers: { authorization: "Bearer test-checkpoint-secret" },
  }));
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.claimableCount, 1);
  assert.equal(body.wakeAttempted, true);
});

test("cron route ignores running job with live lease or ineligible expired lease", async () => {
  const now = Date.now();
  dueJobs = [
    {
      id: "job-live-lease",
      status: "running",
      attempts: 1,
      catch_up: false,
      locked_until: new Date(now + 600_000).toISOString(),
      due_at: new Date(now - 3600_000).toISOString(),
      grace_ends_at: new Date(now + 3600_000).toISOString(),
      late_ends_at: new Date(now + 12 * 3600_000).toISOString(),
      next_attempt_at: null,
    },
    {
      id: "job-expired-catchup",
      status: "running",
      attempts: 1,
      catch_up: true,
      locked_until: new Date(now - 60_000).toISOString(),
      due_at: new Date(now - 3600_000).toISOString(),
      grace_ends_at: new Date(now + 3600_000).toISOString(),
      late_ends_at: new Date(now + 12 * 3600_000).toISOString(),
      next_attempt_at: null,
    },
    {
      id: "job-expired-max-attempts",
      status: "running",
      attempts: 5,
      catch_up: false,
      locked_until: new Date(now - 60_000).toISOString(),
      due_at: new Date(now - 3600_000).toISOString(),
      grace_ends_at: new Date(now + 3600_000).toISOString(),
      late_ends_at: new Date(now + 12 * 3600_000).toISOString(),
      next_attempt_at: null,
    },
    {
      id: "job-expired-past-grace",
      status: "running",
      attempts: 1,
      catch_up: false,
      locked_until: new Date(now - 60_000).toISOString(),
      due_at: new Date(now - 7200_000).toISOString(),
      grace_ends_at: new Date(now - 1000).toISOString(),
      late_ends_at: new Date(now + 12 * 3600_000).toISOString(),
      next_attempt_at: null,
    },
  ];
  heartbeatRow = {
    key: "__system_worker_heartbeat",
    updated_at: new Date(now - 600_000).toISOString(),
    value: { timestamp: Math.floor((now - 600_000) / 1000) },
  };

  const res = await GET(new Request("http://localhost/api/cron/prediction-checkpoints", {
    headers: { authorization: "Bearer test-checkpoint-secret" },
  }));
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.claimableCount, 0);
  assert.equal(body.wakeAttempted, false);
});

test("cron route preserves existing last_cron_run_at and unknown keys, never invents last_cron_run_at, and survives pre-read error", async () => {
  cronSettingsRow = {
    value: {
      last_cron_run_at: "2026-12-08T12:00:00.000Z",
      custom_meta: "preserve-me",
    },
  };
  const res1 = await POST(new Request("http://localhost/api/cron/prediction-checkpoints", {
    method: "POST",
    headers: { authorization: "Bearer test-checkpoint-secret" },
  }));
  assert.equal(res1.status, 200);
  assert.equal(settingsUpserts.length, 1);
  assert.equal(settingsUpserts[0].value.last_cron_run_at, "2026-12-08T12:00:00.000Z");
  assert.equal(settingsUpserts[0].value.custom_meta, "preserve-me");
  assert.ok(settingsUpserts[0].value.last_tick_at);

  installMockSupabase();
  cronSettingsRow = null;
  const res2 = await POST(new Request("http://localhost/api/cron/prediction-checkpoints", {
    method: "POST",
    headers: { authorization: "Bearer test-checkpoint-secret" },
  }));
  assert.equal(res2.status, 200);
  assert.equal(settingsUpserts.length, 1);
  assert.equal(Object.prototype.hasOwnProperty.call(settingsUpserts[0].value, "last_cron_run_at"), false);
  assert.ok(settingsUpserts[0].value.last_tick_at);

  installMockSupabase();
  cronSettingsReadError = true;
  const res3 = await POST(new Request("http://localhost/api/cron/prediction-checkpoints", {
    method: "POST",
    headers: { authorization: "Bearer test-checkpoint-secret" },
  }));
  assert.equal(res3.status, 200);
  assert.equal(settingsUpserts.length, 1);
  assert.ok(settingsUpserts[0].value.last_tick_at);
  assert.equal(settingsUpserts[0].value.last_claimable_count, 0);
});

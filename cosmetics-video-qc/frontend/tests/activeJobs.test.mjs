import test, { beforeEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { register } from "node:module";

register("./support/jsxLoader.mjs", import.meta.url);

process.env.NEXT_PUBLIC_SUPABASE_URL = "http://supabase.test";
process.env.SUPABASE_SERVICE_ROLE_KEY = "service-role-key";
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "anon-key";

const { GET } = await import("../src/app/api/analyze/active/route.js");
const { isPublicPath, evaluateRequest } = await import("../src/lib/supabaseAuthMiddleware.js");
const { mapActiveJobs } = await import("../src/lib/activeJobs.js");

const USER = { id: "user-1", email: "tester@example.com" };
const FILE_UUID = "123e4567-e89b-42d3-a456-426614174000";

function installPostgrest({ rows = [], status = 200, body = null } = {}) {
  const calls = [];
  globalThis.fetch = async (input, init = {}) => {
    const url = typeof input === "string" ? input : input.url;
    const method = (init.method || "GET").toUpperCase();
    calls.push({ url, method });
    return new Response(JSON.stringify(body ?? rows), {
      status,
      headers: { "content-type": "application/json" },
    });
  };
  return calls;
}

function row(overrides = {}) {
  return {
    id: "job-1",
    status: "running",
    current_stage: "visual",
    progress_pct: 45,
    created_at: new Date(Date.now() - 60_000).toISOString(),
    started_at: new Date(Date.now() - 50_000).toISOString(),
    heartbeat_at: new Date(Date.now() - 5_000).toISOString(),
    target_platforms: ["tiktok", "instagram"],
    created_by: USER.id,
    created_by_email: USER.email,
    videos: { filename: `${FILE_UUID}_jade_roller.mp4` },
    ...overrides,
  };
}

beforeEach(() => {
  globalThis.__testCurrentUser = USER;
});

test("queued, running and waiting (reclaim) jobs are returned", async () => {
  installPostgrest({
    rows: [
      row({ id: "queued", status: "queued" }),
      row({ id: "running", status: "running" }),
      // RUN 11 / F-21: begin_reclaim_processing_job writes "waiting" while a dead
      // worker's row is recovered. It is still in flight, so it must be listed.
      row({ id: "waiting", status: "waiting", current_stage: "reclaim_cleanup" }),
      row({ id: "completed", status: "completed" }),
      row({ id: "failed", status: "failed" }),
      row({ id: "cancelled", status: "cancelled" }),
    ],
  });
  const response = await GET();
  assert.equal(response.status, 200);
  const payload = await response.json();
  assert.deepEqual(payload.jobs.map((job) => job.jobId), ["queued", "running", "waiting"]);
});

test("a waiting job is labelled Recovering, not left as a raw status token", async () => {
  installPostgrest({
    rows: [row({ id: "waiting", status: "waiting", current_stage: "reclaim_cleanup" })],
  });
  const payload = await (await GET()).json();
  const job = payload.jobs[0];
  assert.equal(job.status, "waiting");
  assert.equal(job.statusLabel, "Recovering");
});

test("a waiting job is not reported as stalled", async () => {
  // Reclaim is a deliberate recovery step, not a queue that nobody picked up.
  installPostgrest({
    rows: [row({
      id: "waiting",
      status: "waiting",
      created_at: new Date(Date.now() - 10 * 60_000).toISOString(),
    })],
  });
  const payload = await (await GET()).json();
  assert.equal(payload.jobs[0].stalled, false);
});

test("jobs are oldest first and capped at ten", async () => {
  const rows = Array.from({ length: 12 }, (_, index) => row({
    id: `job-${index}`,
    created_at: new Date(Date.now() - (12 - index) * 60_000).toISOString(),
  })).reverse();
  installPostgrest({ rows });
  const payload = await (await GET()).json();
  assert.equal(payload.jobs.length, 10);
  assert.equal(payload.jobs[0].jobId, "job-0");
  assert.equal(payload.jobs[9].jobId, "job-9");
  assert.ok(payload.jobs[0].createdAt < payload.jobs[9].createdAt);
});

test("the UUID prefix is stripped from the display file name", async () => {
  installPostgrest({ rows: [row()] });
  const payload = await (await GET()).json();
  assert.equal(payload.jobs[0].filename, "jade_roller.mp4");
});

test("startedByMe is true only for the creator and false for another user", async () => {
  installPostgrest({
    rows: [
      row({ id: "mine", created_by: USER.id, created_by_email: USER.email }),
      row({ id: "theirs", created_by: "user-2", created_by_email: "b@cosmetics.lk" }),
    ],
  });
  const payload = await (await GET()).json();
  assert.equal(payload.jobs.find((job) => job.jobId === "mine").startedByMe, true);
  assert.equal(payload.jobs.find((job) => job.jobId === "theirs").startedByMe, false);
  assert.equal(payload.jobs.find((job) => job.jobId === "theirs").startedBy, "b@cosmetics.lk");
});

test("email is the fallback when the creator id is missing", () => {
  const mapped = mapActiveJobs([
    row({ created_by: null, created_by_email: USER.email }),
    row({ id: "other", created_by: null, created_by_email: "b@cosmetics.lk" }),
    row({ id: "mismatch", created_by: "user-2", created_by_email: USER.email }),
  ], { userId: USER.id, userEmail: USER.email });
  assert.equal(mapped.find((job) => job.jobId === "job-1").startedByMe, true);
  assert.equal(mapped.find((job) => job.jobId === "other").startedByMe, false);
  // A present-but-different id wins over an email coincidence.
  assert.equal(mapped.find((job) => job.jobId === "mismatch").startedByMe, false);
});

test("stalled is derived from the existing heartbeat and queue thresholds", () => {
  const mapped = mapActiveJobs([
    row({ id: "fresh", heartbeat_at: new Date(Date.now() - 30_000).toISOString() }),
    row({ id: "stale", heartbeat_at: new Date(Date.now() - 180_000).toISOString() }),
    row({
      id: "old-queue",
      status: "queued",
      created_at: new Date(Date.now() - 240_000).toISOString(),
      heartbeat_at: null,
    }),
    row({
      id: "new-queue",
      status: "queued",
      created_at: new Date(Date.now() - 10_000).toISOString(),
      heartbeat_at: null,
    }),
  ], { userId: USER.id, userEmail: USER.email });
  assert.equal(mapped.find((job) => job.jobId === "fresh").stalled, false);
  assert.equal(mapped.find((job) => job.jobId === "stale").stalled, true);
  assert.equal(mapped.find((job) => job.jobId === "old-queue").stalled, true);
  assert.equal(mapped.find((job) => job.jobId === "new-queue").stalled, false);
});

test("the route only reads: no write, RPC, wake or email log", async () => {
  const calls = installPostgrest({ rows: [row()] });
  await GET();
  assert.ok(calls.length > 0);
  for (const call of calls) {
    assert.equal(call.method, "GET");
    assert.doesNotMatch(call.url, /\/rpc\//);
  }
  const source = fs.readFileSync(
    new URL("../src/app/api/analyze/active/route.js", import.meta.url),
    "utf8",
  );
  assert.doesNotMatch(source, /wakeIfStaleQueue|wakeWorker|hasFreshWorkerHeartbeat/);
  assert.doesNotMatch(source, /\.(insert|update|upsert|delete|rpc)\(/);
  assert.doesNotMatch(source, /console\.log/);
});

test("a Supabase failure returns the generic 500 with no raw message", async () => {
  installPostgrest({ status: 500, body: { message: "relation analysis_jobs does not exist" } });
  const originalError = console.error;
  console.error = () => {};
  try {
    const response = await GET();
    assert.equal(response.status, 500);
    const text = await response.text();
    assert.match(text, /Internal server error/);
    assert.doesNotMatch(text, /relation analysis_jobs/);
  } finally {
    console.error = originalError;
  }
});

test("an unauthenticated request gets 401 and never job data", async () => {
  globalThis.__testCurrentUser = null;
  installPostgrest({ rows: [row()] });
  const response = await GET();
  assert.equal(response.status, 401);
  assert.deepEqual(await response.json(), { error: "Authentication required" });
});

test("/api/analyze/active is protected by the default middleware rule", () => {
  assert.equal(isPublicPath("/api/analyze/active"), false);
  assert.deepEqual(evaluateRequest({ pathname: "/api/analyze/active", user: null }), {
    type: "json",
    status: 401,
    body: { error: "Authentication required" },
  });
});

test("the active list is never cached", async () => {
  installPostgrest({ rows: [] });
  const response = await GET();
  assert.equal(
    response.headers.get("cache-control"),
    "no-store, no-cache, must-revalidate, proxy-revalidate",
  );
  assert.equal(response.headers.get("pragma"), "no-cache");
  assert.equal(response.headers.get("expires"), "0");
});

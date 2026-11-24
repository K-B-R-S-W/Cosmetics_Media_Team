import test, { beforeEach } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { register } from "node:module";

register("./support/jsxLoader.mjs", import.meta.url);

process.env.NEXT_PUBLIC_SUPABASE_URL = "http://supabase.test";
process.env.SUPABASE_SERVICE_ROLE_KEY = "service-role-key";
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "anon-key";

// This module tests the duplicate rules, not storage. The upload-verification branch
// (RUN 11 / F-24) calls the real S3 SDK, which never goes through the mocked fetch
// installed below, so a configured-but-unreachable bucket turns every "proceeds" case
// into a 500 — which is exactly what the CI job's dummy S3 env does. Pin storage to
// unconfigured so the outcome does not depend on the ambient environment.
for (const name of [
  "S3_ENDPOINT_URL",
  "S3_ENDPOINT_URL_S3",
  "S3_BUCKET",
  "S3_ACCESS_KEY_ID",
  "S3_SECRET_ACCESS_KEY",
]) {
  delete process.env[name];
}

const { POST } = await import("../src/app/api/analyze/route.js");

const USER = { id: "user-1", email: "tester@example.com" };
const FILE_UUID = "123e4567-e89b-42d3-a456-426614174000";

function installPostgrest({ jobs = [] } = {}) {
  const calls = [];
  globalThis.fetch = async (input, init = {}) => {
    const url = new URL(typeof input === "string" ? input : input.url);
    const method = (init.method || "GET").toUpperCase();
    calls.push({ url, method });
    const body = url.pathname.endsWith("/analysis_jobs") && method === "GET" ? jobs : [];
    return new Response(JSON.stringify(body), {
      status: method === "GET" ? 200 : 201,
      headers: { "content-type": "application/json" },
    });
  };
  return calls;
}

function analyzeRequest(overrides = {}) {
  const videoId = crypto.randomUUID();
  const jobId = crypto.randomUUID();
  return POST(new Request("http://localhost/api/analyze", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      jobId,
      videoId,
      filename: "jade_roller.mp4",
      storagePath: `uploads/${videoId}/jade_roller.mp4`,
      fileSize: 1024,
      platforms: ["tiktok"],
      ...overrides,
    }),
  }));
}

function activeJob(overrides = {}) {
  return {
    id: "existing-job",
    status: "running",
    created_at: new Date().toISOString(),
    created_by_email: "a@cosmetics.lk",
    videos: { filename: "jade_roller.mp4" },
    ...overrides,
  };
}

beforeEach(() => {
  globalThis.__testCurrentUser = USER;
});

test("a same-name running job returns 409 with the job, starter and display name", async () => {
  const calls = installPostgrest({ jobs: [activeJob()] });
  const response = await analyzeRequest();
  assert.equal(response.status, 409);
  assert.deepEqual(await response.json(), {
    error: "duplicate_running",
    jobId: "existing-job",
    startedBy: "a@cosmetics.lk",
    filename: "jade_roller.mp4",
  });
  assert.equal(calls.filter((call) => call.method === "POST").length, 0);
});

test("matching ignores the UUID prefix and letter case", async () => {
  installPostgrest({
    jobs: [activeJob({ videos: { filename: `${FILE_UUID}_JADE_ROLLER.MP4` } })],
  });
  const response = await analyzeRequest({ filename: "jade_roller.mp4" });
  assert.equal(response.status, 409);
  assert.equal((await response.json()).filename, "JADE_ROLLER.MP4");
});

test("allowDuplicate proceeds even when a same-name job is running", async () => {
  const calls = installPostgrest({ jobs: [activeJob()] });
  const response = await analyzeRequest({ allowDuplicate: true });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).success, true);
  const jobInserts = calls.filter(
    (call) => call.method === "POST" && call.url.pathname.endsWith("/analysis_jobs"),
  );
  assert.equal(jobInserts.length, 1);
});

test("a different file name proceeds", async () => {
  installPostgrest({ jobs: [activeJob()] });
  const response = await analyzeRequest({ filename: "other_video.mp4" });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).success, true);
});

test("a completed same-name job never blocks a new run", async () => {
  installPostgrest({ jobs: [activeJob({ status: "completed" })] });
  const response = await analyzeRequest();
  assert.equal(response.status, 200);
  assert.equal((await response.json()).success, true);
});

test("a failed or cancelled same-name job never blocks a new run", async () => {
  for (const status of ["failed", "cancelled"]) {
    installPostgrest({ jobs: [activeJob({ status })] });
    const response = await analyzeRequest();
    assert.equal(response.status, 200, `${status} must not block`);
  }
});

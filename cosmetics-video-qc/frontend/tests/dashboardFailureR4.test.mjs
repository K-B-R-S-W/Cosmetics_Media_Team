import test from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";

register("./support/jsxLoader.mjs", import.meta.url);

process.env.NEXT_PUBLIC_SUPABASE_URL = "http://supabase.test";
process.env.SUPABASE_SERVICE_ROLE_KEY = "service-role-key";

const { GET } = await import("../src/app/api/dashboard/route.js");

test("R4-2 a failing Supabase read is a 503 with the fallback layout", async () => {
  globalThis.fetch = async () => new Response(
    JSON.stringify({ message: "db down: private dashboard table", code: "XX000" }),
    { status: 500, headers: { "content-type": "application/json" } },
  );

  const response = await GET();
  assert.equal(response.status, 503);
  const body = await response.json();
  assert.equal(body.error, "Internal server error");
  assert.equal(typeof body.requestId, "string");
  assert.equal(body.videosAnalyzed, 0);
  assert.equal(body.mustFixRate, "0.0%");
  assert.equal(body.avgQcScore, "--");
  assert.deepEqual(body.presenters, []);
  assert.deepEqual(body.recentReports, []);
  assert.deepEqual(body.leaderboard.rows, []);
  assert.doesNotMatch(JSON.stringify(body), /db down|private dashboard table|XX000/);
});

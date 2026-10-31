import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { constantTimeEqual, isPublicPath, parseBasicAuthorization } from "../src/lib/basicAuth.js";
import { mapStageNameToIndex } from "../src/lib/analyzerStages.js";
import { ADMIN_HEADER, authorizeAdminRequest, consumeAdminAuthAttempt, constantTimeEqual as constantTimeAdminEqual } from "../src/lib/adminAuth.js";

test("basic auth parses only the first colon", () => {
  const token = Buffer.from("admin:p:a:ss").toString("base64");
  assert.deepEqual(parseBasicAuthorization(`Basic ${token}`), { username: "admin", password: "p:a:ss" });
  assert.equal(constantTimeEqual("same", "same"), true);
  assert.equal(constantTimeEqual("same", "different"), false);
});

test("only exact health and framework assets bypass auth", () => {
  assert.equal(isPublicPath("/api/health"), true);
  assert.equal(isPublicPath("/api/health/private"), false);
  assert.equal(isPublicPath("/_next/static/a.js"), true);
});

test("admin authorization uses one header and handles different lengths", () => {
  assert.equal(ADMIN_HEADER, "x-admin-key");
  assert.equal(constantTimeAdminEqual("same", "same"), true);
  assert.equal(constantTimeAdminEqual("short", "much-longer"), false);
  assert.equal(constantTimeAdminEqual("wrong", "other"), false);
});

test("admin authorization is header-only and fails closed", async () => {
  const previous = process.env.ADMIN_OVERRIDE_KEY;
  try {
    delete process.env.ADMIN_OVERRIDE_KEY;
    assert.equal((await authorizeAdminRequest({ headers: new Headers() })).status, 503);
    process.env.ADMIN_OVERRIDE_KEY = "recognizable-fake-admin-key";
    assert.equal((await authorizeAdminRequest({ headers: new Headers() })).status, 403);
    assert.equal((await authorizeAdminRequest({
      headers: new Headers({ "x-admin-key": "recognizable-fake-admin-key" }),
    })).ok, true);
  } finally {
    if (previous === undefined) delete process.env.ADMIN_OVERRIDE_KEY;
    else process.env.ADMIN_OVERRIDE_KEY = previous;
  }
});

test("admin authorization honors the durable server-side rate limit", async () => {
  const previous = process.env.ADMIN_OVERRIDE_KEY;
  process.env.ADMIN_OVERRIDE_KEY = "recognizable-fake-admin-key";
  try {
    const blocked = await authorizeAdminRequest(
      { headers: new Headers({ "x-admin-key": "wrong", "x-forwarded-for": "203.0.113.10" }) },
      { rateLimit: async () => ({ allowed: false, status: 429, retryAfter: 900 }) },
    );
    assert.equal(blocked.status, 429);
    assert.equal(blocked.retryAfter, 900);

    const supabase = { rpc: async () => ({ data: [{ allowed: true, retry_after_seconds: 0 }], error: null }) };
    assert.deepEqual(
      await consumeAdminAuthAttempt(supabase, { fingerprint: "a".repeat(64), success: false }),
      { allowed: true },
    );
  } finally {
    if (previous === undefined) delete process.env.ADMIN_OVERRIDE_KEY;
    else process.env.ADMIN_OVERRIDE_KEY = previous;
  }
});

test("privileged routes share the header-only authorization helper", () => {
  for (const relative of [
    "../src/app/api/settings/keys/route.js",
    "../src/app/api/prediction/unlink-post/route.js",
  ]) {
    const source = fs.readFileSync(new URL(relative, import.meta.url), "utf8");
    assert.match(source, /authorizeAdminRequest\(request/);
    assert.doesNotMatch(source, /body\.admin(?:Key|Password)/);
    assert.doesNotMatch(source, /x-admin-password/);
  }
});

test("unlink UI sends the canonical admin header and the route uses the atomic RPC", () => {
  const panel = fs.readFileSync(new URL("../src/app/components/PostLinkingPanel.jsx", import.meta.url), "utf8");
  const route = fs.readFileSync(new URL("../src/app/api/prediction/unlink-post/route.js", import.meta.url), "utf8");
  assert.match(panel, /"x-admin-key": adminKey\.trim\(\)/);
  assert.match(route, /\.rpc\(\s*"unlink_prediction_post"/);
  assert.doesNotMatch(route, /\.from\("prediction_actuals"\)\s*\.delete/);
});

test("analysis cancellation uses the atomic RPC and exposes a real stop control", () => {
  const analyzer = fs.readFileSync(new URL("../src/app/analyzer/page.jsx", import.meta.url), "utf8");
  const route = fs.readFileSync(new URL("../src/app/api/analyze/[jobId]/cancel/route.js", import.meta.url), "utf8");
  assert.match(analyzer, /Stop Analysis/);
  assert.match(analyzer, /\/api\/analyze\/\$\{activeJobId\}\/cancel/);
  assert.match(analyzer, /response\.status === 409/);
  assert.match(analyzer, /\["completed", "failed", "cancelled"\]/);
  assert.match(route, /\.rpc\("cancel_analysis_job"/);
  assert.doesNotMatch(route, /\.from\("analysis_jobs"\)\s*\.update/);
});

test("analysis status polling bypasses browser and CDN caches", () => {
  const analyzer = fs.readFileSync(new URL("../src/app/analyzer/page.jsx", import.meta.url), "utf8");
  const route = fs.readFileSync(new URL("../src/app/api/analyze/[jobId]/status/route.js", import.meta.url), "utf8");
  assert.match(analyzer, /status\?ts=\$\{Date\.now\(\)\}/);
  assert.match(analyzer, /cache: "no-store"/);
  assert.match(route, /Vercel-CDN-Cache-Control/);
  assert.match(route, /force-no-store/);
  assert.match(route, /revalidate = 0/);
});

test("provider key API never writes the web request into an environment file", () => {
  const route = fs.readFileSync(new URL("../src/app/api/settings/keys/route.js", import.meta.url), "utf8");
  assert.doesNotMatch(route, /writeFileSync/);
  assert.doesNotMatch(route, /updateEnvFile/);
  assert.match(route, /hasSavedOverride/);
  assert.match(route, /source: environmentFallback \? "environment" : "none"/);
});

test("recovery states stay at zero progress", () => {
  for (const stage of ["queued", "waiting", "reclaim_cleanup"]) assert.equal(mapStageNameToIndex(stage), 0);
  assert.equal(mapStageNameToIndex("qc_judge"), 4);
});

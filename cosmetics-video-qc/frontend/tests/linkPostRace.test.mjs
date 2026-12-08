import test, { beforeEach } from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";

register("./support/jsxLoader.mjs", import.meta.url);

process.env.NEXT_PUBLIC_SUPABASE_URL = "http://supabase.test";
process.env.SUPABASE_SERVICE_ROLE_KEY = "service-role-key";
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "anon-key";

const { POST } = await import("../src/app/api/prediction/link-post/route.js");

const RUN = {
  id: "run-1",
  job_id: "job-1",
  platform: "instagram",
  run_type: "automated_post_qc",
  published_post_url: null,
  is_link_locked: false,
  post_linked_at: null,
  published_at: null,
};

let locked;
let rpcCalls;
let rowState;

function installPostgrest() {
  locked = false;
  rpcCalls = [];
  rowState = { published_post_url: null, is_link_locked: false, platform: "instagram" };
  globalThis.fetch = async (input, init = {}) => {
    const url = new URL(String(typeof input === "string" ? input : input.url));
    const method = (init.method || "GET").toUpperCase();
    if (method === "GET") {
      return new Response(JSON.stringify({ ...RUN, ...rowState }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    if (method === "POST" && url.pathname.endsWith("/rpc/link_prediction_post")) {
      const payload = JSON.parse(init.body || "{}");
      rpcCalls.push(payload);
      if (!locked) {
        locked = true;
        return new Response(
          JSON.stringify([
            {
              outcome: "linked",
              prediction_run_id: payload.p_prediction_run_id,
              job_id: RUN.job_id,
              link_generation: 1,
              published_post_url: payload.p_published_post_url,
              published_platform_post_id: payload.p_published_platform_post_id,
              published_at: payload.p_published_at,
              post_linked_at: new Date().toISOString(),
              is_link_locked: true,
              jobs_created: Array.isArray(payload.p_jobs) ? payload.p_jobs.length : 0,
            },
          ]),
          { status: 200, headers: { "content-type": "application/json" } }
        );
      }
      return new Response(
        JSON.stringify([
          {
            outcome: "conflict",
            prediction_run_id: payload.p_prediction_run_id,
            job_id: RUN.job_id,
            link_generation: 1,
            published_post_url: "https://instagram.com/p/abc",
            published_platform_post_id: null,
            published_at: payload.p_published_at,
            post_linked_at: new Date().toISOString(),
            is_link_locked: true,
            jobs_created: 0,
          },
        ]),
        { status: 200, headers: { "content-type": "application/json" } }
      );
    }
    return new Response(JSON.stringify([]), { status: 200, headers: { "content-type": "application/json" } });
  };
}

const VALID_PAST_PUBLISHED_AT = "2026-12-01T10:00:00.000Z";

function linkRequest(body) {
  const payload = Object.prototype.hasOwnProperty.call(body, "publishedAt")
    ? body
    : { publishedAt: VALID_PAST_PUBLISHED_AT, ...body };
  return POST(new Request("http://localhost/api/prediction/link-post", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload),
  }));
}

beforeEach(() => {
  installPostgrest();
});

test("link-post rejects non-http URLs and oversized URLs", async () => {
  for (const publishedPostUrl of ["ftp://example.com/post", "not a url", `https://example.com/${"a".repeat(2050)}`]) {
    const response = await linkRequest({ predictionRunId: "run-1", publishedPostUrl });
    assert.equal(response.status, 400, publishedPostUrl.slice(0, 40));
  }
});

test("link-post rejects URLs whose host does not match the prediction run platform before calling RPC", async () => {
  rowState = { published_post_url: null, is_link_locked: false, platform: "tiktok" };
  const igOnTikTok = await linkRequest({
    predictionRunId: "run-1",
    publishedPostUrl: "https://www.instagram.com/reel/ABC123/",
  });
  assert.equal(igOnTikTok.status, 400);
  const body1 = await igOnTikTok.json();
  assert.match(body1.error, /tiktok/i);
  assert.equal(rpcCalls.length, 0);

  installPostgrest();
  rowState = { published_post_url: null, is_link_locked: false, platform: "instagram" };
  const ttOnIg = await linkRequest({
    predictionRunId: "run-1",
    publishedPostUrl: "https://www.tiktok.com/@brand/video/71234567890",
  });
  assert.equal(ttOnIg.status, 400);
  const body2 = await ttOnIg.json();
  assert.match(body2.error, /instagram/i);
  assert.equal(rpcCalls.length, 0);

  installPostgrest();
  rowState = { published_post_url: null, is_link_locked: false, platform: "instagram" };
  const instagrAm = await linkRequest({
    predictionRunId: "run-1",
    publishedPostUrl: "https://instagr.am/p/ABC123/",
  });
  assert.equal(instagrAm.status, 200);
  assert.equal(rpcCalls.length, 1);
});

test("link-post rejects lookalike hosts, allows subdomains, and fails open on unknown platform", async () => {
  for (const lookalikeUrl of [
    "https://tiktok.com.evil.com/x",
    "https://nottiktok.com/x",
    "https://evil.com/?u=tiktok.com",
  ]) {
    installPostgrest();
    rowState = { published_post_url: null, is_link_locked: false, platform: "tiktok" };
    const res = await linkRequest({
      predictionRunId: "run-1",
      publishedPostUrl: lookalikeUrl,
    });
    assert.equal(res.status, 400, lookalikeUrl);
    assert.equal(rpcCalls.length, 0, lookalikeUrl);
  }

  installPostgrest();
  rowState = { published_post_url: null, is_link_locked: false, platform: "tiktok" };
  const subdomainRes = await linkRequest({
    predictionRunId: "run-1",
    publishedPostUrl: "https://vm.tiktok.com/abc/",
  });
  assert.equal(subdomainRes.status, 200);
  assert.equal(rpcCalls.length, 1);

  installPostgrest();
  rowState = { published_post_url: null, is_link_locked: false, platform: "linkedin" };
  const unknownPlatformRes = await linkRequest({
    predictionRunId: "run-1",
    publishedPostUrl: "https://www.linkedin.com/posts/cosmetics-lk-123",
  });
  assert.equal(unknownPlatformRes.status, 200);
  assert.equal(rpcCalls.length, 1);
});

test("link-post rejects missing, invalid, and future publishedAt before Supabase calls", async () => {
  const futureIso = new Date(Date.now() + 10 * 60 * 1000).toISOString();
  for (const badPublishedAt of [undefined, null, "", "not-a-date", 12345, futureIso]) {
    installPostgrest();
    const res = await linkRequest({
      predictionRunId: "run-1",
      publishedPostUrl: "https://www.instagram.com/reel/ABC123/",
      publishedAt: badPublishedAt,
    });
    assert.equal(res.status, 400, `publishedAt=${JSON.stringify(badPublishedAt)}`);
    assert.equal(rpcCalls.length, 0, `publishedAt=${JSON.stringify(badPublishedAt)}`);
  }

  installPostgrest();
  const okRes = await linkRequest({
    predictionRunId: "run-1",
    publishedPostUrl: "https://www.instagram.com/reel/ABC123/",
    publishedAt: "2026-12-01T08:00:00.000Z",
  });
  assert.equal(okRes.status, 200);
  assert.equal(rpcCalls.length, 1);
});

test("an empty, whitespace-only or null stored URL is still linkable via RPC", async () => {
  for (const stored of ["", "   ", null]) {
    installPostgrest();
    rowState = { published_post_url: stored, is_link_locked: false, platform: "instagram" };
    const response = await linkRequest({
      predictionRunId: "run-1",
      publishedPostUrl: "https://instagram.com/p/new",
    });
    assert.equal(response.status, 200, `stored=${JSON.stringify(stored)}`);
    assert.equal(rpcCalls.length, 1);
    assert.ok(rpcCalls[0].p_published_at);
    assert.equal(rpcCalls[0].p_jobs.length, 4);
    assert.ok(rpcCalls[0].p_jobs.every((j) => j.status === "pending"));
  }
});

test("unsupported platform seeds unsupported checkpoint job specs", async () => {
  rowState = { published_post_url: null, is_link_locked: false, platform: "youtube" };
  const response = await linkRequest({
    predictionRunId: "run-1",
    publishedPostUrl: "https://youtube.com/shorts/abc",
  });
  assert.equal(response.status, 200);
  assert.equal(rpcCalls.length, 1);
  assert.equal(rpcCalls[0].p_jobs.length, 4);
  assert.ok(rpcCalls[0].p_jobs.every((j) => j.status === "unsupported"));
});

test("a null is_link_locked is treated as unlocked", async () => {
  rowState = { published_post_url: null, is_link_locked: null, platform: "instagram" };
  const response = await linkRequest({
    predictionRunId: "run-1",
    publishedPostUrl: "https://instagram.com/p/new",
  });
  assert.equal(response.status, 200);
});

test("locked or already-populated rows still return 409", async () => {
  rowState = { published_post_url: null, is_link_locked: true, platform: "instagram" };
  assert.equal((await linkRequest({
    predictionRunId: "run-1", publishedPostUrl: "https://instagram.com/p/new",
  })).status, 409);

  installPostgrest();
  rowState = { published_post_url: "https://instagram.com/p/old", is_link_locked: false, platform: "instagram" };
  assert.equal((await linkRequest({
    predictionRunId: "run-1", publishedPostUrl: "https://instagram.com/p/new",
  })).status, 409);
});

test("two simultaneous links produce exactly one success and one conflict via link_prediction_post RPC", async () => {
  const [first, second] = await Promise.all([
    linkRequest({ predictionRunId: "run-1", publishedPostUrl: "https://instagram.com/p/abc" }),
    linkRequest({ predictionRunId: "run-1", publishedPostUrl: "https://instagram.com/p/xyz" }),
  ]);
  const statuses = [first.status, second.status].sort((a, b) => a - b);
  assert.deepEqual(statuses, [200, 409]);
  assert.equal(rpcCalls.length, 2, "both requests called link_prediction_post RPC");
  for (const call of rpcCalls) {
    assert.equal(call.p_prediction_run_id, "run-1");
    assert.ok(call.p_published_at);
    assert.equal(call.p_jobs.length, 4);
  }
});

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

test("link-post rejects lookalike hosts, allows valid hosts per platform, and fails closed on unknown platform", async () => {
  const cases = [
    {
      platform: "tiktok",
      accept: ["https://www.tiktok.com/@brand/video/1", "https://vm.tiktok.com/abc/"],
      reject: [
        "https://tiktok.com.evil.com/x",
        "https://nottiktok.com/x",
        "https://evil.com/?u=tiktok.com",
        "https://www.instagram.com/reel/1/",
      ],
    },
    {
      platform: "instagram",
      accept: ["https://www.instagram.com/reel/abc/", "https://instagr.am/p/xyz/"],
      reject: ["https://notinstagram.com/p/1", "https://instagram.com.evil.io/p/1", "https://www.tiktok.com/@b/video/1"],
    },
    {
      platform: "facebook",
      accept: ["https://www.facebook.com/reel/123", "https://fb.watch/abc/", "https://m.fb.com/watch/?v=1"],
      reject: ["https://notfacebook.com/reel/1", "https://facebook.com.evil.io/1", "https://youtu.be/abc"],
    },
    {
      platform: "youtube",
      accept: ["https://www.youtube.com/shorts/dQw4w9WgXcQ", "https://youtu.be/dQw4w9WgXcQ"],
      reject: ["https://notyoutube.com/shorts/1", "https://youtube.com.evil.io/watch?v=1", "https://www.facebook.com/reel/1"],
    },
  ];

  for (const { platform, accept, reject } of cases) {
    for (const url of accept) {
      installPostgrest();
      rowState = { published_post_url: null, is_link_locked: false, platform };
      const res = await linkRequest({ predictionRunId: "run-1", publishedPostUrl: url });
      assert.equal(res.status, 200, `${platform} accept ${url}`);
      assert.equal(rpcCalls.length, 1, `${platform} accept ${url}`);
    }
    for (const url of reject) {
      installPostgrest();
      rowState = { published_post_url: null, is_link_locked: false, platform };
      const res = await linkRequest({ predictionRunId: "run-1", publishedPostUrl: url });
      assert.equal(res.status, 400, `${platform} reject ${url}`);
      assert.equal(rpcCalls.length, 0, `${platform} reject ${url}`);
    }
  }

  for (const unknownPlat of ["linkedin", null, ""]) {
    installPostgrest();
    rowState = { published_post_url: null, is_link_locked: false, platform: unknownPlat };
    const unknownPlatformRes = await linkRequest({
      predictionRunId: "run-1",
      publishedPostUrl: "https://www.linkedin.com/posts/cosmetics-lk-123",
    });
    assert.equal(unknownPlatformRes.status, 400, `unknown platform ${String(unknownPlat)}`);
    assert.equal(rpcCalls.length, 0, `unknown platform ${String(unknownPlat)}`);
  }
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

for (const [platform, url] of [
  ["facebook", "https://www.facebook.com/reel/123456789/"],
  ["youtube", "https://youtube.com/shorts/dQw4w9WgXcQ"],
]) {
  test(`${platform} seeds pending checkpoint job specs`, async () => {
    rowState = { published_post_url: null, is_link_locked: false, platform };
    const response = await linkRequest({ predictionRunId: "run-1", publishedPostUrl: url });
    assert.equal(response.status, 200);
    assert.equal(rpcCalls.length, 1);
    assert.equal(rpcCalls[0].p_jobs.length, 4);
    assert.ok(rpcCalls[0].p_jobs.every((j) => j.status === "pending"));
  });
}

test("a platform we do not track cannot be linked and creates no checkpoint jobs", async () => {
  rowState = { published_post_url: null, is_link_locked: false, platform: "snapchat" };
  const response = await linkRequest({
    predictionRunId: "run-1",
    publishedPostUrl: "https://www.snapchat.com/spotlight/abc",
  });
  assert.equal(response.status, 400);
  assert.equal(rpcCalls.length, 0);
});

for (const [platform, url] of [
  ["facebook", "https://www.facebook.com/cosmetics.lk"],
  ["youtube", "https://www.youtube.com/@cosmetics.lk"],
  ["tiktok", "https://www.tiktok.com/@cosmetics.lk"],
  ["instagram", "https://www.instagram.com/cosmetics.lk/"],
]) {
  test(`a ${platform} profile/page/channel link is refused and creates no checkpoint jobs`, async () => {
    rowState = { published_post_url: null, is_link_locked: false, platform };
    const response = await linkRequest({ predictionRunId: "run-1", publishedPostUrl: url });
    assert.equal(response.status, 400);
    const body = await response.json();
    assert.match(body.error, /one specific/);
    assert.equal(rpcCalls.length, 0);
  });
}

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

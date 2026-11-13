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
  run_type: "automated_post_qc",
  published_post_url: null,
  is_link_locked: false,
  post_linked_at: null,
  published_at: null,
};

let locked;
let patchCalls;
let rowState;

function installPostgrest() {
  locked = false;
  patchCalls = [];
  rowState = { published_post_url: null, is_link_locked: false };
  globalThis.fetch = async (input, init = {}) => {
    const url = new URL(String(typeof input === "string" ? input : input.url));
    const method = (init.method || "GET").toUpperCase();
    if (method === "GET") {
      return new Response(JSON.stringify({ ...RUN, ...rowState }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    if (method === "PATCH") {
      patchCalls.push(url);
      const orFilters = url.searchParams.getAll("or");
      const guardsUrl = orFilters.some((value) =>
        value.includes("published_post_url.is.null") && value.includes("published_post_url.eq."));
      const guardsLock = orFilters.some((value) =>
        value.includes("is_link_locked.is.false") && value.includes("is_link_locked.is.null"));
      if (!locked && guardsLock && guardsUrl) {
        locked = true;
        return new Response(JSON.stringify([{ id: RUN.id }]), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      return new Response(JSON.stringify([]), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    return new Response(JSON.stringify([]), { status: 200, headers: { "content-type": "application/json" } });
  };
}

function linkRequest(body) {
  return POST(new Request("http://localhost/api/prediction/link-post", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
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

test("an empty, whitespace-only or null stored URL is still linkable", async () => {
  for (const stored of ["", "   ", null]) {
    installPostgrest();
    rowState = { published_post_url: stored, is_link_locked: false };
    const response = await linkRequest({
      predictionRunId: "run-1",
      publishedPostUrl: "https://instagram.com/p/new",
    });
    assert.equal(response.status, 200, `stored=${JSON.stringify(stored)}`);
  }
});

test("a null is_link_locked is treated as unlocked", async () => {
  rowState = { published_post_url: null, is_link_locked: null };
  const response = await linkRequest({
    predictionRunId: "run-1",
    publishedPostUrl: "https://instagram.com/p/new",
  });
  assert.equal(response.status, 200);
});

test("locked or already-populated rows still return 409", async () => {
  rowState = { published_post_url: null, is_link_locked: true };
  assert.equal((await linkRequest({
    predictionRunId: "run-1", publishedPostUrl: "https://instagram.com/p/new",
  })).status, 409);

  installPostgrest();
  rowState = { published_post_url: "https://instagram.com/p/old", is_link_locked: false };
  assert.equal((await linkRequest({
    predictionRunId: "run-1", publishedPostUrl: "https://instagram.com/p/new",
  })).status, 409);
});

test("two simultaneous links produce exactly one success and one conflict", async () => {
  const [first, second] = await Promise.all([
    linkRequest({ predictionRunId: "run-1", publishedPostUrl: "https://instagram.com/p/abc" }),
    linkRequest({ predictionRunId: "run-1", publishedPostUrl: "https://instagram.com/p/xyz" }),
  ]);
  const statuses = [first.status, second.status].sort((a, b) => a - b);
  assert.deepEqual(statuses, [200, 409]);
  assert.equal(patchCalls.length, 2, "both requests attempted the guarded update");
  for (const url of patchCalls) {
    const orFilters = url.searchParams.getAll("or").join("&");
    assert.match(orFilters, /published_post_url\.is\.null/);
    assert.match(orFilters, /published_post_url\.eq\./);
    assert.match(orFilters, /is_link_locked\.is\.false/);
    assert.match(orFilters, /is_link_locked\.is\.null/);
  }
});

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

function installPostgrest() {
  locked = false;
  patchCalls = [];
  globalThis.fetch = async (input, init = {}) => {
    const url = new URL(String(typeof input === "string" ? input : input.url));
    const method = (init.method || "GET").toUpperCase();
    if (method === "GET") {
      return new Response(JSON.stringify(RUN), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    if (method === "PATCH") {
      patchCalls.push(url);
      const guardsLock = url.searchParams.get("is_link_locked") === "eq.false";
      const guardsUrl = url.searchParams.get("published_post_url") === "is.null";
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

test("two simultaneous links produce exactly one success and one conflict", async () => {
  const [first, second] = await Promise.all([
    linkRequest({ predictionRunId: "run-1", publishedPostUrl: "https://instagram.com/p/abc" }),
    linkRequest({ predictionRunId: "run-1", publishedPostUrl: "https://instagram.com/p/xyz" }),
  ]);
  const statuses = [first.status, second.status].sort((a, b) => a - b);
  assert.deepEqual(statuses, [200, 409]);
  assert.equal(patchCalls.length, 2, "both requests attempted the guarded update");
  for (const url of patchCalls) {
    assert.equal(url.searchParams.get("is_link_locked"), "eq.false");
    assert.equal(url.searchParams.get("published_post_url"), "is.null");
  }
});

test("a lost race returns 409 instead of overwriting the winner", async () => {
  installPostgrest();
  locked = true;
  const response = await linkRequest({
    predictionRunId: "run-1",
    publishedPostUrl: "https://instagram.com/p/late",
  });
  assert.equal(response.status, 409);
});

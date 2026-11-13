import test from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";

import { chunkValues, mapChunksInOrder } from "../src/lib/supabaseChunk.js";

register("./support/jsxLoader.mjs", import.meta.url);

process.env.NEXT_PUBLIC_SUPABASE_URL = "http://supabase.test";
process.env.SUPABASE_SERVICE_ROLE_KEY = "service-role-key";
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "anon-key";
process.env.ON_DEMAND_WAKE = "off";

const { GET } = await import("../src/app/api/competitors/route.js");

const CHUNK = 100;
const TOTAL = 1500;

function uuidFor(index) {
  const hex = index.toString(16).padStart(12, "0");
  return `00000000-0000-4000-8000-${hex}`;
}

function sortRow(index) {
  return {
    id: uuidFor(index),
    platform: "instagram",
    competitor_name: "brand",
    posted_at: new Date(Date.UTC(2026, 0, 1) - index * 60_000).toISOString(),
    post_date: null,
    content_type: null,
    likes: 10,
    views: 1000,
    comments: 1,
    shares: 1,
  };
}

function fullRow(index) {
  return {
    ...sortRow(index),
    post_url: `https://example.com/p/${index}`,
    media_type: null,
    media_urls: [],
    preview_cache_key: null,
    preview_cache_url: null,
    duration_seconds: null,
    saves: 0,
    caption: null,
    hashtags: [],
    product_category: null,
    thumbnail_url: null,
  };
}

function json(payload, init = {}) {
  return new Response(JSON.stringify(payload), {
    status: init.status || 200,
    headers: { "content-type": "application/json", ...(init.headers || {}) },
  });
}

test("chunkValues splits at 100 and mapChunksInOrder preserves order", async () => {
  assert.deepEqual(chunkValues([1, 2, 3], 2), [[1, 2], [3]]);
  const values = Array.from({ length: 1000 }, (_, index) => uuidFor(index));
  const seen = [];
  const results = await mapChunksInOrder(values, async (chunk) => {
    seen.push(chunk.length);
    return chunk[0];
  }, { size: CHUNK, concurrency: 3 });
  assert.equal(results.length, 10);
  assert.deepEqual(seen, Array.from({ length: 10 }, () => 100));
  assert.equal(results[0], values[0]);
  assert.equal(results[9], values[900]);
});

test("the competitors route never builds a PostgREST URL over 8 KB", async () => {
  const sortRows = Array.from({ length: TOTAL }, (_, index) => sortRow(index));
  const byId = new Map(sortRows.map((row, index) => [row.id, fullRow(index)]));
  const requests = [];
  const idQueries = [];

  globalThis.fetch = async (input, init = {}) => {
    const url = new URL(String(typeof input === "string" ? input : input.url));
    requests.push(url);
    const table = url.pathname.split("/").pop();
    const method = (init.method || "GET").toUpperCase();

    if (table === "settings") return json([]);
    if (table === "competitors") return json([]);
    if (table === "scraper_runs") return json([]);
    if (table === "competitor_posts") {
      const idFilter = url.searchParams.get("id");
      if (idFilter && idFilter.startsWith("in.(")) {
        idQueries.push(idFilter);
        const ids = idFilter.slice(4, -1).split(",").filter(Boolean);
        return json(ids.map((id) => byId.get(id)).filter(Boolean));
      }
      if (method === "HEAD") return json([]);
      const offset = Number(url.searchParams.get("offset") || 0);
      const limit = Number(url.searchParams.get("limit") || 1000);
      return json(sortRows.slice(offset, offset + limit));
    }
    return json([]);
  };

  const response = await GET(new Request("http://localhost/api/competitors?limit=all&platform=all"));
  assert.equal(response.status, 200);

  for (const url of requests) {
    assert.ok(url.toString().length < 8 * 1024, `URL over 8 KB (${url.toString().length}): ${url.pathname}`);
  }
  assert.equal(idQueries.length, 10, "1000 page ids arrive in ten requests of 100");
  for (const filter of idQueries) {
    assert.ok(filter.slice(4, -1).split(",").length <= 100);
  }

  const payload = await response.json();
  assert.equal(payload.posts.length, 1000);
  assert.equal(payload.posts[0].id, sortRows[0].id, "page order is preserved");
  assert.equal(payload.posts[999].id, sortRows[999].id);
});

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

function parseOrders(url) {
  return url.searchParams.getAll("order").flatMap((entry) => entry.split(",")).filter(Boolean).map((entry) => {
    const [column, direction = "asc", nulls] = entry.split(".");
    return {
      column,
      ascending: direction !== "desc",
      nullsFirst: nulls === "nullsfirst",
    };
  });
}

function compareValues(left, right, { ascending, nullsFirst }) {
  const leftNull = left === null || left === undefined || left === "";
  const rightNull = right === null || right === undefined || right === "";
  if (leftNull || rightNull) {
    if (leftNull && rightNull) return 0;
    if (leftNull) return nullsFirst ? -1 : 1;
    return nullsFirst ? 1 : -1;
  }
  const l = typeof left === "number" ? left : String(left);
  const r = typeof right === "number" ? right : String(right);
  if (l === r) return 0;
  const less = l < r;
  return ascending ? (less ? -1 : 1) : (less ? 1 : -1);
}

function applyQuery(url, rows) {
  let out = [...rows];
  const platform = url.searchParams.get("platform");
  if (platform?.startsWith("eq.")) out = out.filter((row) => row.platform === platform.slice(3));
  const contentType = url.searchParams.get("content_type");
  if (contentType?.startsWith("eq.")) out = out.filter((row) => row.content_type === contentType.slice(3));
  for (const column of ["posted_at", "post_date"]) {
    const value = url.searchParams.get(column);
    if (value === "is.null") out = out.filter((row) => row[column] === null || row[column] === undefined);
    if (value === "not.is.null") out = out.filter((row) => row[column] !== null && row[column] !== undefined);
  }
  const orders = parseOrders(url);
  if (orders.length) {
    out.sort((a, b) => {
      for (const order of orders) {
        const result = compareValues(a[order.column], b[order.column], order);
        if (result) return result;
      }
      return 0;
    });
  }
  const offset = Number(url.searchParams.get("offset") || 0);
  const limit = Number(url.searchParams.get("limit") || 1000);
  return out.slice(offset, offset + limit);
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
      if (method === "HEAD") {
        return json([], { headers: { "content-range": `0-${TOTAL - 1}/${TOTAL}` } });
      }
      return json(applyQuery(url, sortRows));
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
  assert.match(response.headers.get("server-timing") || "", /page;dur=/);
  assert.match(response.headers.get("server-timing") || "", /rows;dur=/);
});

import test from "node:test";
import assert from "node:assert/strict";

import { SNAPSHOT_ID_CHUNK, pagedSnapshotChunk } from "../src/lib/adSnapshots.js";

/** A fake PostgREST builder that serves `rows` in `.range()` pages like the real API. */
function fakeSupabase(rows, { failOnPage = null } = {}) {
  const calls = [];
  return {
    calls,
    from() {
      const query = {
        select: () => query,
        in: () => query,
        order: () => query,
        range: async (from, to) => {
          calls.push([from, to]);
          if (failOnPage !== null && calls.length - 1 === failOnPage) {
            return { data: null, error: { message: "boom" } };
          }
          return { data: rows.slice(from, to + 1), error: null };
        },
      };
      return query;
    },
  };
}

const makeRows = (count) => Array.from({ length: count }, (_, index) => ({
  ad_id: `ad-${index % 25}`, capture_id: `cap-${index}`, captured_at: "2026-11-05T00:00:00Z",
}));

test("a chunk with more rows than one page is read across pages, nothing truncated", async () => {
  const supabase = fakeSupabase(makeRows(2300));
  const { data, error } = await pagedSnapshotChunk(supabase, ["ad-1"], 1000);
  assert.equal(error, null);
  assert.equal(data.length, 2300);
  assert.deepEqual(supabase.calls, [[0, 999], [1000, 1999], [2000, 2999]]);
});

test("a short first page needs one request only", async () => {
  const supabase = fakeSupabase(makeRows(10));
  const { data } = await pagedSnapshotChunk(supabase, ["ad-1"], 1000);
  assert.equal(data.length, 10);
  assert.equal(supabase.calls.length, 1);
});

test("an error on any page returns the error and no partial data", async () => {
  const supabase = fakeSupabase(makeRows(2300), { failOnPage: 1 });
  const { data, error } = await pagedSnapshotChunk(supabase, ["ad-1"], 1000);
  assert.deepEqual(data, []);
  assert.equal(error.message, "boom");
});

test("ad ids are queried in small chunks", () => {
  assert.ok(SNAPSHOT_ID_CHUNK <= 25);
});

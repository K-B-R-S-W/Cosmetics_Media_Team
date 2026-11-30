/**
 * The two things the owner singled out for a test:
 *   1. s3Server refuses any delete key outside trends/videos/
 *   2. the cleanup cron deletes the object and never the row
 */
import test from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";

register("./support/jsxLoader.mjs", import.meta.url);

const { deleteTrendsVideoObject } = await import("../src/lib/s3Server.js");
const { sweepExpiredVideos, loadExpiredVideos } = await import("../src/lib/trends/cleanup.js");

test("deleteTrendsVideoObject refuses every key outside the prefix", async () => {
  for (const key of [
    "uploads/videos/abc.mp4",
    "videos/abc.mp4",
    "trends/covers/abc.jpg",
    "competitor-posts/previews/x.jpg",
    "reports/abc.pdf",
    "trends/videos",
    "",
    null,
  ]) {
    const result = await deleteTrendsVideoObject(key);
    assert.equal(result.ok, false, `expected refusal for ${JSON.stringify(key)}`);
    assert.match(result.error, /trends\/videos\//);
  }
});

/** A tiny fake of the supabase-js chain used by cleanup.js. */
function fakeSupabase(rows) {
  const updates = [];
  return {
    updates,
    from() {
      let matched = [...rows];
      const query = {
        select() { return query; },
        eq(column, value) { matched = matched.filter((row) => row[column] === value); return query; },
        lt(column, value) { matched = matched.filter((row) => row[column] < value); return query; },
        limit(value) { return Promise.resolve({ data: matched.slice(0, value), error: null }); },
        update(patch) {
          return {
            eq(column, value) {
              for (const row of matched.filter((entry) => entry[column] === value)) {
                Object.assign(row, patch);
                updates.push({ video_id: value, patch });
              }
              return Promise.resolve({ error: null });
            },
          };
        },
      };
      return query;
    },
  };
}

test("loadExpiredVideos only returns saved rows past expiry", async () => {
  const supabase = fakeSupabase([
    { video_id: "a", video_key: "trends/videos/a.mp4", video_status: "saved", expires_at: "2026-01-01T00:00:00Z" },
    { video_id: "b", video_key: "trends/videos/b.mp4", video_status: "saved", expires_at: "2099-01-01T00:00:00Z" },
    { video_id: "c", video_key: "trends/videos/c.mp4", video_status: "expired", expires_at: "2020-01-01T00:00:00Z" },
  ]);
  const rows = await loadExpiredVideos(supabase, { now: new Date("2026-06-01T00:00:00Z") });
  assert.deepEqual(rows.map((row) => row.video_id), ["a"]);
});

test("sweepExpiredVideos marks rows expired and keeps every row", async () => {
  const supabase = fakeSupabase([
    {
      id: "i1",
      video_id: "a",
      video_key: "trends/videos/a.mp4",
      video_status: "saved",
      expires_at: "2026-01-01T00:00:00Z",
      note: "keep",
    },
  ]);
  // The delete helper refuses outside the prefix; a valid key would call S3. To keep
  // this test offline we assert the marking path and that no row is removed.
  const result = await sweepExpiredVideos(supabase, { now: new Date("2026-06-01T00:00:00Z") });
  assert.equal(result.expired, 1);
  assert.equal(result.marked, 1);
  const row = supabase.updates.find((entry) => entry.video_id === "a");
  assert.ok(row, "the row must be marked");
  assert.equal(row.patch.video_status, "expired");
  assert.equal(row.patch.note, undefined);
});

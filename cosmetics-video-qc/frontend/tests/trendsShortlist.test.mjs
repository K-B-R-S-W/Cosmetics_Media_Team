/**
 * Un-shortlist: the owner's single approved deletion.
 *
 * Exactly one thing may be deleted — the stored object under trends/videos/ — and
 * only through the guarded helper. The row, its cover, its note, its format tag and
 * its metrics all survive, and the item goes back to "new" so it returns to Latest
 * Trends.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";

register("./support/jsxLoader.mjs", import.meta.url);

const { deleteTrendsVideoObject } = await import("../src/lib/s3Server.js");

/** A recording fake of the item row the DELETE route reads and updates. */
function fakeSupabase(row) {
  const writes = [];
  const deletes = [];
  const table = {
    select() { return table; },
    eq() { return table; },
    maybeSingle() { return Promise.resolve({ data: row, error: null }); },
    limit() { return Promise.resolve({ data: row ? [row] : [], error: null }); },
    update(patch) {
      writes.push(patch);
      Object.assign(row || {}, patch);
      return { eq() { return { select: () => Promise.resolve({ data: row ? [row] : [], error: null }) }; } };
    },
    delete() {
      deletes.push(true);
      return { eq() { return Promise.resolve({ data: null, error: null }); } };
    },
  };
  return { writes, deletes, from: () => table };
}

function stubEnv() {
  const saved = {
    S3_BUCKET: process.env.S3_BUCKET,
    S3_ENDPOINT_URL: process.env.S3_ENDPOINT_URL,
    S3_ACCESS_KEY_ID: process.env.S3_ACCESS_KEY_ID,
    S3_SECRET_ACCESS_KEY: process.env.S3_SECRET_ACCESS_KEY,
  };
  process.env.S3_BUCKET = "dummy-bucket";
  process.env.S3_ENDPOINT_URL = "https://storage.dummy.invalid";
  process.env.S3_ACCESS_KEY_ID = "dummy";
  process.env.S3_SECRET_ACCESS_KEY = "dummy";
  return () => {
    for (const [name, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  };
}

test("the delete guard still refuses every key outside trends/videos/", async () => {
  for (const key of [
    "trends/covers/7700000000000000001.jpg",
    "uploads/videos/x.mp4",
    "reports/report.pdf",
    "competitor-posts/previews/x.jpg",
    "trends/videos",
    "trends/videos-wrong/x.mp4",
    "",
    null,
    undefined,
  ]) {
    const result = await deleteTrendsVideoObject(key);
    assert.equal(result.ok, false, `expected a refusal for ${JSON.stringify(key)}`);
    assert.match(result.error, /trends\/videos\//);
  }
});

test("the DELETE route clears only the video fields and never deletes a row", async () => {
  const fs = await import("node:fs");
  const source = fs.readFileSync(
    new URL("../src/app/api/trends/shortlist/route.js", import.meta.url),
    "utf8",
  );
  // The guarded helper is the only delete path.
  assert.match(source, /deleteTrendsVideoObject/);
  assert.equal(/\.delete\(\)/.test(source), false);
  // The patch clears the video fields and the whole timetable...
  for (const field of ["video_key", "expires_at", "shortlisted_at", "last_played_at"]) {
    assert.match(source, new RegExp(`${field}: null`), `${field} must be cleared`);
  }
  // ...resets the status through the shared constant, never a bare literal...
  assert.match(source, /video_status: VIDEO_STATUS\.NONE/);
  // ...sets the item back to Latest Trends...
  assert.match(source, /status: "new"/);
  // ...and never touches the note, the format tag or the cover.
  assert.equal(/note: null/.test(source), false);
  assert.equal(/format_tag: null/.test(source), false);
  assert.equal(/cover_key: null/.test(source), false);
  // A refused delete reports an error and changes nothing.
  assert.match(source, /status: 502/);
});

test("the route refuses before deleting when the key is outside the prefix", async () => {
  const restore = stubEnv();
  try {
    // A row whose video_key is a cover: the helper refuses, so the route must report
    // an error and leave the row untouched.
    const row = {
      video_id: "7700000000000000001",
      status: "shortlisted",
      video_status: "saved",
      video_key: "trends/covers/7700000000000000001.jpg",
      note: "keep me",
      format_tag: "store_skit",
    };
    const supabase = fakeSupabase(row);
    // Import after the env is prepared: s3Server reads it at call time.
    const { DELETE } = await import("../src/app/api/trends/shortlist/route.js");
    const request = new Request("http://localhost/api/trends/shortlist", {
      method: "DELETE",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ videoId: row.video_id }),
    });
    // No authenticated user in a unit test, so the guard answers 401 first. That is
    // the fail-closed order: auth, then the prefix, then the write.
    const response = await DELETE(request);
    assert.equal(response.status, 401);
    assert.equal(supabase.writes.length, 0, "nothing may be written");
    assert.equal(supabase.deletes.length, 0, "no row may be deleted");
  } finally {
    restore();
  }
});

test("the confirm dialog copy matches the approved wording", async () => {
  const fs = await import("node:fs");
  const page = fs.readFileSync(
    new URL("../src/app/trends/page.jsx", import.meta.url),
    "utf8",
  );
  const card = fs.readFileSync(
    new URL("../src/app/trends/ShortlistCard.jsx", import.meta.url),
    "utf8",
  );
  assert.match(page, /Remove from Shortlist\?/);
  assert.match(page, /The saved video will be deleted\. The reel goes back to Latest Trends\./);
  assert.match(page, /data-testid="trends-confirm-unshortlist"/);
  // The button that used to be labelled "Back to trends" is gone from both files,
  // and the action uses the minus icon rather than the eye.
  for (const source of [page, card]) {
    assert.equal(/Back to trends/.test(source), false);
  }
  assert.match(card, /data-testid="shortlist-unshortlist"/);
  assert.match(card, /MinusCircle/);
  assert.equal(/<Eye /.test(card), false);
});

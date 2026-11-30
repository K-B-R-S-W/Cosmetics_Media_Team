/**
 * The covers contract.
 *
 * The production bug this pins: `trend_items` stores only `cover_key`, the route
 * returned rows untouched, and the page read `item.cover_url` — so every real card
 * was a blank box. Only the mock harness supplied a URL, which is why the mocked
 * Playwright run never saw it.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";

register("./support/jsxLoader.mjs", import.meta.url);

const { withCoverUrls, withCoverUrl, COVER_URL_TTL_SECONDS } = await import(
  "../src/lib/trends/covers.js"
);

const item = (overrides = {}) => ({
  id: "i1",
  video_id: "7700000000000000001",
  cover_key: "trends/covers/7700000000000000001.jpg",
  caption: "caption",
  ...overrides,
});

test("an item with a cover_key gets a presigned cover_url", async () => {
  const calls = [];
  const [row] = await withCoverUrls([item()], {
    presign: async (key, ttl) => {
      calls.push({ key, ttl });
      return `https://storage.example/${key}?sig=abc`;
    },
  });
  assert.equal(row.cover_url, "https://storage.example/trends/covers/7700000000000000001.jpg?sig=abc");
  assert.equal(calls.length, 1);
  assert.equal(calls[0].key, "trends/covers/7700000000000000001.jpg");
  // A short-lived link, replaced on the next read.
  assert.equal(calls[0].ttl, COVER_URL_TTL_SECONDS);
  assert.equal(COVER_URL_TTL_SECONDS, 3600);
});

test("the raw key fields never reach the client", async () => {
  const [row] = await withCoverUrls(
    [
      item({
        video_key: "trends/videos/7700000000000000001.mp4",
        video_url: "https://api.apify.com/v2/key-value-stores/x/records/y",
        bucket: "our-bucket",
      }),
    ],
    { presign: async (key) => `https://storage.example/${key}?sig=abc` },
  );
  // The presigned URL necessarily carries the key in its path; what must never be
  // returned is the key as a field the client could re-use, or the bucket name.
  assert.equal("cover_key" in row, false);
  assert.equal("video_key" in row, false);
  assert.equal("video_url" in row, false);
  assert.equal("bucket" in row, false);
  assert.equal(JSON.stringify(row).includes("our-bucket"), false);
  assert.equal(JSON.stringify(row).includes("apify.com"), false);
  assert.match(row.cover_url, /^https:\/\/storage\.example\//);
});

test("an item without a cover_key is returned with cover_url null, not skipped", async () => {
  const rows = await withCoverUrls(
    [item({ cover_key: null }), item({ video_id: "b", cover_key: undefined })],
    { presign: async () => { throw new Error("should not be called"); } },
  );
  assert.equal(rows.length, 2);
  assert.equal(rows[0].cover_url, null);
  assert.equal(rows[1].cover_url, null);
});

test("a failing presign yields null for that card and never fails the list", async () => {
  const warnings = [];
  const originalWarn = console.warn;
  console.warn = (message) => warnings.push(String(message));
  try {
    const rows = await withCoverUrls(
      [item({ video_id: "ok" }), item({ video_id: "bad", cover_key: "trends/covers/bad.jpg" })],
      {
        presign: async (key) => {
          if (key.includes("bad")) throw new Error("storage is not configured");
          return "https://storage.example/ok.jpg";
        },
      },
    );
    assert.equal(rows[0].cover_url, "https://storage.example/ok.jpg");
    assert.equal(rows[1].cover_url, null);
    // Exactly one warning for the request, never one per card.
    assert.equal(warnings.length, 1);
    assert.match(warnings[0], /presigned/);
  } finally {
    console.warn = originalWarn;
  }
});

test("a presign that resolves to something other than a string is null", async () => {
  const [row] = await withCoverUrls([item()], { presign: async () => undefined });
  assert.equal(row.cover_url, null);
});

test("no presign function at all is not a crash", async () => {
  const [row] = await withCoverUrls([item()]);
  assert.equal(row.cover_url, null);
});

test("withCoverUrl decorates a single row and tolerates null", async () => {
  const row = await withCoverUrl(item(), { presign: async (key) => `https://x/${key}` });
  assert.match(row.cover_url, /trends\/covers/);
  assert.equal(await withCoverUrl(null, {}), null);
});

test("one presign per item, in a single pass", async () => {
  let calls = 0;
  const rows = Array.from({ length: 7 }, (_, index) => item({
    video_id: `v${index}`,
    cover_key: `trends/covers/v${index}.jpg`,
  }));
  await withCoverUrls(rows, {
    presign: async (key) => { calls += 1; return `https://x/${key}`; },
  });
  assert.equal(calls, 7);
});

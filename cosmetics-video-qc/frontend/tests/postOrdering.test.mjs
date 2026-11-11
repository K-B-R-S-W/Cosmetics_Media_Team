import test from "node:test";
import assert from "node:assert/strict";

import {
  MAX_PAGE_SIZE,
  effectivePostTime,
  filterByContentType,
  normalizeLimit,
  paginatePosts,
  sortPosts,
} from "../src/lib/postOrdering.js";

const post = (id, date, extra = {}) => ({ id, date, ...extra });

test("P19 newest first uses posted_at, then post_date, and puts no-date rows last", () => {
  const rows = [
    post("a", "2026-10-01"),
    post("b", "2026-11-02"),
    post("c", null, { post_date: "2026-10-15" }),
    post("d", "not-a-date"),
  ];
  assert.deepEqual(sortPosts(rows, "newest").map((row) => row.id), ["b", "c", "a", "d"]);
});

test("P19 posted_at wins over post_date", () => {
  assert.equal(
    effectivePostTime({ posted_at: "2026-11-01T10:00:00Z", post_date: "2026-01-01" }),
    Date.parse("2026-11-01T10:00:00Z"),
  );
});

test("P19 oldest first still puts no-date rows last", () => {
  const rows = [post("a", "2026-10-01"), post("b", "2026-11-02"), post("c", null)];
  assert.deepEqual(sortPosts(rows, "oldest").map((row) => row.id), ["a", "b", "c"]);
});

test("P19 likes, views and engagement sort desc with nulls last", () => {
  const rows = [
    post("a", "2026-10-01", { likes: 10, views: 1000, comments: 5 }),
    post("b", "2026-10-02", { likes: null, views: null, comments: null }),
    post("c", "2026-10-03", { likes: 30, views: 2000, comments: 10 }),
  ];
  assert.deepEqual(sortPosts(rows, "likes").map((row) => row.id), ["c", "a", "b"]);
  assert.deepEqual(sortPosts(rows, "views").map((row) => row.id), ["c", "a", "b"]);
  // a: 15/1000 = 1.5%, c: 40/2000 = 2%, b: unknown
  assert.deepEqual(sortPosts(rows, "engagement").map((row) => row.id), ["c", "a", "b"]);
});

test("P19 equal dates break on id, so paging cannot repeat or skip", () => {
  const rows = [
    post("c", "2026-11-01"),
    post("a", "2026-11-01"),
    post("b", "2026-11-01"),
    post("d", "2026-10-01"),
  ];
  const first = sortPosts(rows, "newest");
  assert.deepEqual(first.map((row) => row.id), ["a", "b", "c", "d"]);
  const page1 = paginatePosts(first, { offset: 0, limit: 2 });
  const page2 = paginatePosts(first, { offset: 2, limit: 2 });
  assert.deepEqual([...page1.rows, ...page2.rows].map((row) => row.id), ["a", "b", "c", "d"]);
  assert.equal(new Set([...page1.rows, ...page2.rows].map((row) => row.id)).size, 4);
});

test("P19 the page limit is clamped and All means the 1000-row hard cap", () => {
  assert.equal(MAX_PAGE_SIZE, 1000);
  assert.equal(normalizeLimit("all"), 1000);
  assert.equal(normalizeLimit("9999"), 1000);
  assert.equal(normalizeLimit("250"), 250);
  assert.equal(normalizeLimit("0"), 50);
});

test("P19 unclassified is a NULL content_type, never 'other'", () => {
  const rows = [
    { id: "a", content_type: null },
    { id: "b", content_type: "other" },
    { id: "c", content_type: "Product" },
    { id: "d", content_type: "" },
  ];
  assert.deepEqual(filterByContentType(rows, "unclassified").map((row) => row.id), ["a", "d"]);
  assert.deepEqual(filterByContentType(rows, "other").map((row) => row.id), ["b"]);
  assert.deepEqual(filterByContentType(rows, "product").map((row) => row.id), ["c"]);
  assert.equal(filterByContentType(rows, "all").length, 4);
});

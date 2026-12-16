/** Grid list logic: sort order, filters, hidden rows, shortlist view. */
import test from "node:test";
import assert from "node:assert/strict";

import {
  buildLatestView,
  buildShortlistView,
  filterItems,
  sortItems,
  visibleItems,
} from "../src/lib/trends/list.js";

const items = [
  { video_id: "a", views: 10000, outlier: 2, share_rate: 0.1, language: "en", status: "new" },
  { video_id: "b", views: 50000, outlier: 5, share_rate: 0.02, language: "si", status: "new" },
  { video_id: "c", views: 50000, outlier: 5, share_rate: 0.3, language: "en", status: "hidden" },
  { video_id: "d", views: 500, outlier: 9, share_rate: 0.4, language: "en", status: "shortlisted" },
  { video_id: "a", views: 10000, outlier: 2, share_rate: 0.1, language: "en", status: "new" },
];

test("sortItems is descending with a views tiebreak", () => {
  assert.deepEqual(sortItems(items, "outlier").map((i) => i.video_id), ["d", "b", "c", "a", "a"]);
  assert.deepEqual(sortItems(items, "share_rate").map((i) => i.video_id), ["d", "c", "a", "a", "b"]);
  // Unknown sort falls back to outlier, never an empty order.
  assert.equal(sortItems(items, "bogus").length, items.length);
});

test("filterItems honours language and the view floor", () => {
  assert.deepEqual(filterItems(items, { language: "si" }).map((i) => i.video_id), ["b"]);
  assert.deepEqual(
    filterItems(items, { minViews: 10000 }).map((i) => i.video_id),
    ["a", "b", "c", "a"],
  );
  assert.equal(filterItems(items, { language: "all", minViews: 0 }).length, 5);
});

test("visibleItems drops hidden rows and duplicates but never the shortlist", () => {
  const visible = visibleItems(items);
  assert.deepEqual(visible.map((i) => i.video_id), ["a", "b", "d"]);
  assert.deepEqual(visibleItems(items, { includeHidden: true }).map((i) => i.video_id), ["a", "b", "c", "d"]);
});

test("buildLatestView composes the three steps", () => {
  const view = buildLatestView(items, { language: "en", minViews: 1000, sort: "outlier" });
  assert.deepEqual(view.map((i) => i.video_id), ["a"]);
});

test("buildShortlistView is only the shortlisted rows", () => {
  const view = buildShortlistView(items, { sort: "views" });
  assert.deepEqual(view.map((i) => i.video_id), ["d"]);
});


test("filterItems honours an age limit and drops undated rows", () => {
  const now = Date.parse("2026-11-30T12:00:00Z");
  const rows = [
    { video_id: "a", views: 10000, language: "en", posted_at: "2026-11-29T12:00:00Z" }, // 1d
    { video_id: "b", views: 10000, language: "en", posted_at: "2026-11-20T12:00:00Z" }, // 10d
    { video_id: "c", views: 10000, language: "en", posted_at: "2026-11-10T12:00:00Z" }, // 20d
    { video_id: "d", views: 10000, language: "en", posted_at: null },                   // unknown
  ];
  assert.deepEqual(
    filterItems(rows, { maxAgeDays: 7, now }).map((i) => i.video_id),
    ["a"],
  );
  assert.deepEqual(
    filterItems(rows, { maxAgeDays: 14, now }).map((i) => i.video_id),
    ["a", "b"],
  );
  assert.deepEqual(
    filterItems(rows, { maxAgeDays: 30, now }).map((i) => i.video_id),
    ["a", "b", "c"],
  );
  // No age limit keeps an undated row; a limit excludes it rather than guessing.
  assert.equal(filterItems(rows, { maxAgeDays: 0, now }).length, 4);
  assert.equal(filterItems(rows, { maxAgeDays: 30, now }).some((i) => i.video_id === "d"), false);
});

test("buildLatestView applies the age filter it is given", () => {
  const now = Date.parse("2026-11-30T12:00:00Z");
  const rows = [
    { video_id: "a", views: 100, outlier: 1, language: "en", status: "new", posted_at: "2026-11-29T00:00:00Z" },
    { video_id: "b", views: 100, outlier: 2, language: "en", status: "new", posted_at: "2026-11-01T00:00:00Z" },
  ];
  assert.deepEqual(
    buildLatestView(rows, { language: "all", minViews: 0, maxAgeDays: 7, sort: "outlier", now })
      .map((i) => i.video_id),
    ["a"],
  );
});

test("an age limit keeps a Facebook reel with no date and still hides other undated reels", () => {
  const now = Date.parse("2026-12-17T00:00:00Z");
  const rows = [
    { video_id: "facebook:1", platform: "facebook", posted_at: null },
    { video_id: "facebook:2", platform: "facebook", posted_at: "2025-01-01T00:00:00Z" },
    { video_id: "instagram:3", platform: "instagram", posted_at: null },
  ];
  assert.deepEqual(filterItems(rows, { maxAgeDays: 30, now }).map((i) => i.video_id), ["facebook:1"]);
});

import test from "node:test";
import assert from "node:assert/strict";

import { growthMetric, isNonVideo } from "../src/lib/growthMetric.js";

// RUN 2 / W7. Mirrors backend/competitors/post_identity.py:counts_for_growth.

test("video keeps its views", () => {
  assert.equal(growthMetric({ media_type: "reel", views: 5000, likes: 100, comments: 10 }), 5000);
  assert.equal(growthMetric({ media_type: "video", views: 42 }), 42);
});

test("photo, carousel and post count likes plus comments", () => {
  assert.equal(growthMetric({ media_type: "photo", views: null, likes: 100, comments: 10 }), 110);
  assert.equal(growthMetric({ media_type: "carousel", views: null, likes: 5 }), 5);
  assert.equal(growthMetric({ media_type: "post", likes: null, comments: 7 }), 7);
});

test("nothing known stays null, never zero", () => {
  assert.equal(growthMetric({ media_type: "photo", likes: null, comments: null }), null);
  assert.equal(growthMetric({ media_type: "reel", views: null }), null);
  assert.equal(growthMetric({}), null);
  assert.equal(growthMetric(null), null);
});

test("negative and junk counts are treated as unknown", () => {
  assert.equal(growthMetric({ media_type: "photo", likes: -3, comments: 4 }), 4);
  assert.equal(growthMetric({ media_type: "reel", views: "abc" }), null);
});

test("media type detection is case-insensitive", () => {
  assert.equal(isNonVideo("PHOTO"), true);
  assert.equal(isNonVideo("Carousel"), true);
  assert.equal(isNonVideo("reel"), false);
  assert.equal(isNonVideo(null), false);
});

test("the leaderboard uses the shared metric", async () => {
  const fs = await import("node:fs");
  const path = await import("node:path");
  const { fileURLToPath } = await import("node:url");
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const source = fs.readFileSync(path.join(root, "src", "lib", "leaderboard.js"), "utf8");
  assert.match(source, /from "\.\/growthMetric\.js"/);
  assert.match(source, /growthMetric\(post\)/);
});

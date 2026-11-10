import test from "node:test";
import assert from "node:assert/strict";

import {
  CHECKPOINTS,
  comparableWindow,
  formatDelta,
  formatPercent,
  growthFor,
  knownNumber,
  orderSnapshots,
  postGrowth,
  snapshotAtCheckpoint,
  snapshotRange,
  topMovers,
} from "../src/lib/postGrowth.js";

const at = (iso, counts) => ({ captured_at: iso, ...counts });
const FIRST = "2026-10-01T00:00:00Z";
const plus = (hours) => new Date(new Date(FIRST).getTime() + hours * 3600 * 1000).toISOString();

test("P13 the 100 -> 1,000,000 case: absolute, percent, per day", () => {
  const history = [at(FIRST, { likes: 100 }), at(plus(24 * 10), { likes: 1_000_000 })];
  const growth = growthFor("likes", history);
  assert.equal(growth.from, 100);
  assert.equal(growth.to, 1_000_000);
  assert.equal(growth.absolute, 999_900);
  assert.equal(growth.percent, 9999);
  assert.equal(Math.round(growth.days), 10);
  assert.equal(growth.perDay, 99_990);
  assert.equal(growth.needsTwoSnapshots, false);
});

test("P13 one snapshot needs a second one before anything is claimed", () => {
  const growth = growthFor("likes", [at(FIRST, { likes: 100 })]);
  assert.equal(growth.needsTwoSnapshots, true);
  assert.equal(growth.absolute, null);
  assert.equal(growth.percent, null);
  assert.equal(growth.perDay, null);
  assert.equal(formatDelta(growth.absolute), "--");
});

test("P13 an empty history is honest, not zero", () => {
  const result = postGrowth([]);
  assert.equal(result.count, 0);
  assert.equal(result.needsTwoSnapshots, true);
  assert.equal(result.metrics.every((entry) => entry.absolute === null), true);
});

test("P13 NULL is never counted as 0", () => {
  const history = [at(FIRST, { likes: null }), at(plus(48), { likes: 500 })];
  const growth = growthFor("likes", history);
  assert.equal(growth.from, null);
  assert.equal(growth.absolute, null);
  assert.equal(growth.percent, null);
  assert.equal(knownNumber(null), null);
  assert.equal(knownNumber(undefined), null);
  assert.equal(knownNumber(""), null);
  assert.equal(knownNumber(0), 0);
});

test("P13 a zero start keeps the absolute change and leaves the percentage unknown", () => {
  const growth = growthFor("likes", [at(FIRST, { likes: 0 }), at(plus(24), { likes: 40 })]);
  assert.equal(growth.absolute, 40);
  assert.equal(growth.percent, null);
  assert.equal(formatPercent(growth.percent), "--");
});

test("P13 negative growth is shown honestly", () => {
  const growth = growthFor("comments", [at(FIRST, { comments: 120 }), at(plus(24), { comments: 90 })]);
  assert.equal(growth.absolute, -30);
  assert.equal(growth.percent, -0.25);
  assert.equal(formatDelta(-30), "-30");
  assert.equal(formatPercent(-0.25), "-25%");
});

test("P13 no elapsed time means no per-day rate, never Infinity", () => {
  // One second apart, so both readings exist and the elapsed time is ~0.
  const nearly = new Date(new Date(FIRST).getTime() + 1000).toISOString();
  const growth = growthFor("likes", [at(FIRST, { likes: 1 }), at(nearly, { likes: 10 })]);
  assert.equal(growth.absolute, 9);
  assert.ok(growth.perDay === null || Number.isFinite(growth.perDay));
  // Exactly the same instant is one capture, not two.
  assert.equal(growthFor("likes", [at(FIRST, { likes: 1 }), at(FIRST, { likes: 10 })]).needsTwoSnapshots, true);
});

test("P13 the 24h checkpoint picks the nearest snapshot inside +-6h", () => {
  const history = [
    at(FIRST, { likes: 100 }),
    at(plus(20), { likes: 600 }),   // 4h early: inside
    at(plus(40), { likes: 900 }),   // 16h late: outside
  ];
  const point = snapshotAtCheckpoint(history, "24h", "likes");
  assert.equal(point.status, "captured");
  assert.equal(point.value, 600);
});

test("P13 the 24h checkpoint says 'not captured' when nothing is close", () => {
  const history = [at(FIRST, { likes: 100 }), at(plus(80), { likes: 900 })];
  assert.equal(snapshotAtCheckpoint(history, "24h", "likes").status, "not captured");
});

test("P13 the 72h, 7d and 30d checkpoints use their own tolerances", () => {
  assert.equal(CHECKPOINTS.find((entry) => entry.key === "72h").tolerance, 12 * 3600 * 1000);
  assert.equal(CHECKPOINTS.find((entry) => entry.key === "7d").tolerance, 24 * 3600 * 1000);
  assert.equal(CHECKPOINTS.find((entry) => entry.key === "30d").tolerance, 3 * 24 * 3600 * 1000);
  const history = [
    at(FIRST, { likes: 100 }),
    at(plus(24 * 6), { likes: 700 }),    // 144h: within 7d (168h) +- 24h
    at(plus(24 * 29), { likes: 5000 }),  // 696h: within 30d (720h) +- 72h
  ];
  assert.equal(snapshotAtCheckpoint(history, "7d", "likes").value, 700);
  assert.equal(snapshotAtCheckpoint(history, "30d", "likes").value, 5000);
  assert.equal(snapshotAtCheckpoint(history, "72h", "likes").status, "not captured");
});

test("P13 a checkpoint snapshot without that metric is unknown, not 0", () => {
  const history = [at(FIRST, { likes: 100 }), at(plus(24), { views: 4000 })];
  const point = snapshotAtCheckpoint(history, "24h", "likes");
  assert.equal(point.value, null);
  assert.equal(point.status, "unknown");
});

test("P13 snapshots are ordered oldest first and same-instant duplicates collapse", () => {
  const ordered = orderSnapshots([
    at(plus(48), { likes: 3 }),
    at(FIRST, { likes: 1 }),
    at(FIRST, { likes: 2 }),
    { captured_at: "not a date", likes: 99 },
  ]);
  assert.equal(ordered.length, 2);
  assert.equal(ordered[0].likes, 2);
  assert.equal(ordered[1].likes, 3);
  assert.equal(snapshotRange([]).needsTwoSnapshots, true);
});

test("P13 the summary follows the metric that actually moved most", () => {
  const history = [
    at(FIRST, { views: 1000, likes: 10 }),
    at(plus(24), { views: 1100, likes: 900 }),
  ];
  const result = postGrowth(history);
  assert.equal(result.summary.metric, "likes");
  assert.equal(result.summary.absolute, 890);
});

test("P13 formatters group thousands and never print a bare minus", () => {
  assert.equal(formatDelta(999_900), "+999,900");
  assert.equal(formatPercent(99.99), "+9,999%");
  assert.equal(formatPercent(null), "--");
  assert.equal(formatDelta(null), "--");
});

test("P13 top movers rank by the change inside the window and keep sparkline points", () => {
  const posts = [
    { postId: "a", competitor: "Janet", snapshots: [at(FIRST, { likes: 100 }), at(plus(24 * 3), { likes: 400 })] },
    { postId: "b", competitor: "kiki", snapshots: [at(FIRST, { likes: 50 }), at(plus(24 * 3), { likes: 1_000_000 })] },
    { postId: "c", competitor: "single", snapshots: [at(FIRST, { likes: 10 })] },
    { postId: "d", competitor: "unknown", snapshots: [at(FIRST, { likes: null }), at(plus(24), { likes: 5 })] },
  ];
  const movers = topMovers(posts, { metric: "likes", windowDays: 7 });
  assert.deepEqual(movers.map((entry) => entry.postId), ["b", "a"]);
  assert.equal(movers[0].absolute, 999_950);
  assert.deepEqual(movers[0].sparkline, [50, 1_000_000]);
});

test("P13 top movers for 30 days measure from the snapshot nearest that window", () => {
  const posts = [{
    postId: "a",
    snapshots: [
      at(FIRST, { likes: 10 }),
      at(plus(24 * 10), { likes: 500 }),
      at(plus(24 * 31), { likes: 900 }),
    ],
  }];
  const week = topMovers(posts, { metric: "likes", windowDays: 7 });
  const month = topMovers(posts, { metric: "likes", windowDays: 30 });
  assert.equal(week[0].from, 500);
  assert.equal(month[0].from, 10);
});

// ------------------------------------------------------------- P15 re-baseline ---

const snap = (iso, views, source_actor, precision = "exact") => ({
  captured_at: iso,
  views,
  source_actor,
  precision: { views: precision },
});

test("P15 a rounded baseline from another actor is a boundary, not growth", () => {
  const history = [
    snap("2026-10-01T00:00:00Z", 9300, null, "compact_rounded"),
    snap("2026-11-01T00:00:00Z", 9597, "chronometrica/facebook-metrics-scraper"),
  ];
  const growth = growthFor("views", history);
  assert.equal(growth.rebaselinedOn, "2026-10-01T00:00:00Z");
  assert.equal(growth.absolute, null, "no growth is claimed across the boundary");
  assert.equal(growth.needsTwoSnapshots, true, "the post needs its second comparable capture");
  assert.equal(growth.approx, false);
});

test("P15 after a second comparable capture growth starts at the re-baseline", () => {
  const history = [
    snap("2026-10-01T00:00:00Z", 9300, null, "compact_rounded"),
    snap("2026-11-01T00:00:00Z", 9597, "chronometrica/facebook-metrics-scraper"),
    snap("2026-11-10T00:00:00Z", 12000, "chronometrica/facebook-metrics-scraper"),
  ];
  const growth = growthFor("views", history);
  assert.equal(growth.from, 9597);
  assert.equal(growth.to, 12000);
  assert.equal(growth.absolute, 2403);
  assert.equal(growth.rebaselinedOn, "2026-10-01T00:00:00Z");
  assert.equal(growth.approx, false);
});

test("P15 a whole run of one actor is compared normally", () => {
  const actor = "patient_discovery/instagram-reel-analytics-by-url";
  const history = [snap("2026-11-01T00:00:00Z", 1000, actor), snap("2026-11-05T00:00:00Z", 1500, actor)];
  const growth = growthFor("views", history);
  assert.equal(growth.absolute, 500);
  assert.equal(growth.rebaselinedOn, null);
  assert.equal(growth.needsTwoSnapshots, false);
});

test("P15 approx is true when the compared later reading is rounded", () => {
  // Same actor, but the later reading is a displayed value: flagged, not silently trusted.
  const history = [snap("2026-11-01T00:00:00Z", 1000, "a"), snap("2026-11-02T00:00:00Z", 1200, "a", "compact_rounded")];
  assert.equal(growthFor("views", history).approx, true);
  const window = comparableWindow(history, "views");
  assert.ok(window.latest.precision.views === "compact_rounded");
});

test("P15 a baseline-only post still says it needs a second capture", () => {
  const history = [snap("2026-11-01T00:00:00Z", 9300, null, "compact_rounded")];
  const growth = growthFor("views", history);
  assert.equal(growth.needsTwoSnapshots, true);
  assert.equal(growth.absolute, null);
});
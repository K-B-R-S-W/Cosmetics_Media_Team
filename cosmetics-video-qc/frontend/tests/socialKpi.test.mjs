import test from "node:test";
import assert from "node:assert/strict";

import {
  boostCandidates,
  buildSocialKpi,
  cadenceFor,
  detectDrop,
  forecastVsActual,
  importedByAccount,
  kpiColumnValues,
  monthEndSeries,
  monthEndWithChange,
  mergeMonthOptions,
  monthLabel,
  monthOf,
  monthRange,
  ownAccountsFromCompetitors,
  previousMonth,
  rowMetric,
} from "../src/lib/socialKpi.js";

const snap = (capturedAt, followers, platform = "instagram", competitor_name = "Cosmetics.lk") => ({
  competitor_name, platform, captured_at: capturedAt, followers,
});

test("P14 month helpers", () => {
  assert.equal(monthOf("2026-11-09T10:00:00Z"), "2026-11");
  assert.equal(previousMonth("2026-01"), "2025-12");
  assert.equal(previousMonth("2026-11"), "2026-10");
  assert.equal(monthLabel("2026-11"), "November 2026");
  assert.deepEqual(monthRange("2026-10", "2026-12"), ["2026-10", "2026-11", "2026-12"]);
});

test("P14 month options keep newer months after an older month is selected", () => {
  assert.deepEqual(
    mergeMonthOptions(["2026-09", "2026-10", "2026-11"], ["2026-06", "2026-07", "2026-08"]),
    ["2026-06", "2026-07", "2026-08", "2026-09", "2026-10", "2026-11"],
  );
  assert.deepEqual(mergeMonthOptions(null, ["bad", "2026-10", "2026-10"], undefined), ["2026-10"]);
});

test("P14 the month-end reading is the LAST snapshot inside the month", () => {
  const series = monthEndSeries([
    snap("2026-10-02T00:00:00Z", 900),
    snap("2026-10-30T00:00:00Z", 1200),
    snap("2026-11-05T00:00:00Z", 1300),
    snap("2026-11-28T00:00:00Z", 1500),
  ]);
  assert.deepEqual(series.map((entry) => [entry.month, entry.value]), [["2026-10", 1200], ["2026-11", 1500]]);
});

test("P14 a NULL follower count never wins over a known one", () => {
  const series = monthEndSeries([
    snap("2026-11-20T00:00:00Z", 1400),
    snap("2026-11-30T00:00:00Z", null),
  ]);
  assert.equal(series[0].value, 1400);
});

test("P14 the change is measured against the previous month", () => {
  const rows = monthEndWithChange([
    snap("2026-09-29T00:00:00Z", 1000),
    snap("2026-10-30T00:00:00Z", 1200),
    snap("2026-11-29T00:00:00Z", 1500),
  ]);
  assert.deepEqual(rows.map((row) => row.change), [null, 200, 300]);
  assert.equal(rows[2].percent, 0.25);
  // The first month has nothing to compare with: no invented change.
  assert.equal(rows[0].previous, null);
});

test("P14 forecast vs actual needs both sides and never invents one", () => {
  const both = forecastVsActual({ account: "A", platform: "facebook", month: "2026-11", actual: 1200, target: 1000 });
  assert.equal(both.gap, 200);
  assert.equal(both.achieved, 1.2);
  const noTarget = forecastVsActual({ account: "A", platform: "facebook", month: "2026-11", actual: 1200, target: null });
  assert.equal(noTarget.gap, null);
  assert.equal(noTarget.achieved, null);
  const noActual = forecastVsActual({ account: "A", platform: "facebook", month: "2026-11", actual: null, target: 1000 });
  assert.equal(noActual.gap, null);
});

test("P14 cadence counts the month, not the whole history", () => {
  const posts = [
    { competitor_name: "A", platform: "instagram", posted_at: "2026-11-02T00:00:00Z", media_type: "reel" },
    { competitor_name: "A", platform: "instagram", posted_at: "2026-11-09T00:00:00Z", media_type: "carousel" },
    { competitor_name: "A", platform: "instagram", posted_at: "2026-11-16T00:00:00Z", media_type: "image" },
    { competitor_name: "A", platform: "instagram", posted_at: "2026-10-20T00:00:00Z", media_type: "reel" },
  ];
  const cadence = cadenceFor(posts, { month: "2026-11" });
  assert.equal(cadence.posts, 3);
  assert.equal(cadence.mix.reel, 1);
  assert.equal(cadence.mix.carousel, 1);
  assert.equal(cadence.mix.photo, 1);
  assert.equal(cadence.targetPerWeek, 5);
  assert.equal(cadence.minimumPerWeek, 4);
  // 3 posts over ~4.3 weeks is under the 4/week floor.
  assert.equal(cadence.onTarget, false);
});

test("P14 the boost candidates are the month's strongest posts", () => {
  const posts = [
    { id: "a", competitor_name: "A", platform: "tiktok", posted_at: "2026-11-02T00:00:00Z", likes: 10, comments: 1, shares: 0, views: 1000 },
    { id: "b", competitor_name: "A", platform: "tiktok", posted_at: "2026-11-10T00:00:00Z", likes: 900, comments: 20, shares: 5, views: 5000 },
    { id: "c", competitor_name: "A", platform: "tiktok", posted_at: "2026-10-10T00:00:00Z", likes: 9999, comments: 99, shares: 99, views: 9000 },
  ];
  const ranked = boostCandidates(posts, { month: "2026-11", limit: 5 });
  assert.deepEqual(ranked.map((row) => row.postId), ["b", "a"]);
  assert.equal(ranked[0].interactions, 925);
  assert.equal(ranked[0].perView, 925 / 5000);
  // No views is not a reason to drop a post: it is still a candidate.
  const noViews = boostCandidates([{ id: "d", competitor_name: "A", platform: "tiktok", posted_at: "2026-11-03T00:00:00Z", likes: 5, comments: null, shares: null, views: null }], { month: "2026-11" });
  assert.equal(noViews.length, 1);
  assert.equal(noViews[0].perView, null);
});

test("P14 imported rows group per account and platform, newest first", () => {
  const groups = importedByAccount([
    { account: "A", platform: "facebook", metric: "reach", period_start: "2026-10-01", value: 1 },
    { account: "A", platform: "facebook", metric: "reach", period_start: "2026-11-01", value: 2 },
  ]);
  assert.equal(groups.length, 1);
  assert.deepEqual(groups[0].metrics.get("reach").map((row) => row.value), [2, 1]);
});

test("P14 the view model joins scraped, imported and targets per account+platform", () => {
  const accounts = [{ name: "Cosmetics.lk", isOwn: true }, { name: "Janet", isOwn: false }];
  const snapshots = [
    snap("2026-10-30T00:00:00Z", 1000),
    snap("2026-11-28T00:00:00Z", 1400),
    { ...snap("2026-11-28T00:00:00Z", 5000, "tiktok", "Janet") },
  ];
  const posts = [
    { competitor_name: "Cosmetics.lk", platform: "instagram", posted_at: "2026-11-03T00:00:00Z", likes: 100, media_type: "reel" },
  ];
  const imported = [{ account: "Cosmetics.lk", platform: "instagram", metric: "reach", period_start: "2026-11-01", value: 42000 }];
  const targets = [{ account: "Cosmetics.lk", platform: "instagram", metric: "followers", month: "2026-12-01", target: 1500 }];

  const rows = buildSocialKpi({ accounts, snapshots, posts, imported, targets, month: "2026-11" });
  const ig = rows.find((row) => row.account === "Cosmetics.lk" && row.platform === "instagram");
  assert.equal(ig.isOwn, true);
  assert.equal(ig.monthEndValue, 1400);
  assert.equal(ig.change, 400);
  assert.equal(ig.label, "Scraped (public)");
  assert.equal(ig.imported[0].metrics.get("reach")[0].value, 42000);
  assert.equal(ig.cadence.posts, 1);
  // The target row is for December, so November's actual has no target.
  assert.equal(ig.target.target, null);

  const dec = buildSocialKpi({ accounts, snapshots, posts, imported, targets, month: "2026-12" });
  assert.equal(dec.find((row) => row.account === "Cosmetics.lk" && row.platform === "instagram").target.target, 1500);

  // Janet is on TikTok only, so no empty Instagram/Facebook/YouTube rows are emitted.
  const janet = rows.filter((row) => row.account === "Janet");
  assert.deepEqual(janet.map((row) => row.platform), ["tiktok"]);
});

test("P17 the KPI accounts are our own brands only, deduplicated by name", () => {
  const rows = [
    { id: "1", name: "Cosmetics.lk", is_own: true },
    { id: "2", name: "Cosmetics.lk", is_own: true }, // same brand, second platform row
    { id: "3", name: "cosmetics.lk", is_own: true }, // case-only duplicate
    { id: "4", name: "angel beauty", is_own: true },
    { id: "5", name: "angel beauty", is_own: true },
    { id: "6", name: "angel beauty", is_own: true },
    { id: "7", name: "Janet", is_own: false },
    { id: "8", name: "Janet", is_own: false },
    { id: "9", name: "  ", is_own: true },
  ];
  const accounts = ownAccountsFromCompetitors(rows);
  assert.deepEqual(accounts, [
    { name: "Cosmetics.lk", isOwn: true },
    { name: "angel beauty", isOwn: true },
  ]);
  assert.deepEqual(ownAccountsFromCompetitors([]), []);
  assert.deepEqual(ownAccountsFromCompetitors(null), []);
});

test("P17 buildSocialKpi renders one set of rows per deduplicated brand", () => {
  const accounts = ownAccountsFromCompetitors([
    { name: "angel beauty", is_own: true },
    { name: "angel beauty", is_own: true },
    { name: "angel beauty", is_own: true },
  ]);
  const rows = buildSocialKpi({
    accounts,
    snapshots: [
      { competitor_name: "angel beauty", platform: "instagram", captured_at: "2026-11-01T00:00:00Z", followers: 1000 },
      { competitor_name: "angel beauty", platform: "tiktok", captured_at: "2026-11-01T00:00:00Z", followers: 500 },
    ],
    month: "2026-11",
  });
  assert.equal(rows.filter((row) => row.account === "angel beauty").length, 2, "one row per platform, not per competitor row");
});


test("V4 YouTube subscribers come from the followers snapshot column", () => {
  const rows = buildSocialKpi({
    accounts: [{ name: "Spa Ceylon", isOwn: false }],
    snapshots: [
      {
        competitor_name: "Spa Ceylon",
        platform: "youtube",
        captured_at: "2026-11-12T23:43:12Z",
        followers: 661000,
      },
    ],
    month: "2026-11",
  });
  const youtube = rows.find((row) => row.platform === "youtube");
  assert.equal(youtube.metric, "subscribers");
  assert.equal(youtube.monthEndValue, 661000);
  assert.deepEqual(kpiColumnValues(youtube), { followers: null, subscribers: 661000 });
});


test("V4 followers and subscribers are separate columns from the same month-end value", () => {
  const instagram = kpiColumnValues({ platform: "instagram", metric: "followers", monthEndValue: 1400 });
  assert.deepEqual(instagram, { followers: 1400, subscribers: null });
  const tiktok = kpiColumnValues({ platform: "tiktok", metric: "followers", monthEndValue: 900 });
  assert.deepEqual(tiktok, { followers: 900, subscribers: null });
  const facebook = kpiColumnValues({ platform: "facebook", metric: "followers", monthEndValue: 20482 });
  assert.deepEqual(facebook, { followers: 20482, subscribers: null });
  const youtube = kpiColumnValues({ platform: "youtube", metric: "subscribers", monthEndValue: 51000 });
  assert.deepEqual(youtube, { followers: null, subscribers: 51000 });
  assert.equal(rowMetric({ platform: "instagram", metric: "followers" }), "followers");
  assert.equal(rowMetric({ platform: "youtube", metric: "followers" }), "subscribers");
});

test("V4 a row without a reading keeps both columns empty, never zero", () => {
  assert.deepEqual(kpiColumnValues({ platform: "facebook", monthEndValue: null }), {
    followers: null,
    subscribers: null,
  });
});

test("V5 H4 last refreshed comes from the newest known snapshot", () => {
  const rows = buildSocialKpi({
    accounts: [{ name: "Spa Ceylon", isOwn: true }],
    snapshots: [
      { competitor_name: "Spa Ceylon", platform: "facebook", captured_at: "2026-10-31T03:00:00Z", followers: 100 },
      { competitor_name: "Spa Ceylon", platform: "facebook", captured_at: "2026-11-12T03:00:00Z", followers: 120 },
    ],
    month: "2026-11",
    currentMonth: "2026-11",
  });
  const row = rows.find((item) => item.platform === "facebook");
  assert.equal(row.lastSnapshotAt, "2026-11-12T03:00:00Z");
  assert.equal(row.hasSnapshotThisMonth, true);
  assert.equal(row.monthEndValue, 120);
});

test("V5 H4 a month with no snapshot is marked stale without losing the last date", () => {
  const rows = buildSocialKpi({
    accounts: [{ name: "Spa Ceylon", isOwn: true }],
    snapshots: [
      { competitor_name: "Spa Ceylon", platform: "facebook", captured_at: "2026-10-31T03:00:00Z", followers: 100 },
    ],
    month: "2026-11",
    currentMonth: "2026-11",
  });
  const row = rows.find((item) => item.platform === "facebook");
  assert.equal(row.lastSnapshotAt, "2026-10-31T03:00:00Z");
  assert.equal(row.hasSnapshotThisMonth, false);
});

test("V5 H4 a newer NULL snapshot does not move the last refreshed date", () => {
  const rows = buildSocialKpi({
    accounts: [{ name: "Spa Ceylon", isOwn: true }],
    snapshots: [
      { competitor_name: "Spa Ceylon", platform: "facebook", captured_at: "2026-11-12T03:00:00Z", followers: 120 },
      { competitor_name: "Spa Ceylon", platform: "facebook", captured_at: "2026-11-13T03:00:00Z", followers: null },
    ],
    month: "2026-11",
    currentMonth: "2026-11",
  });
  const row = rows.find((item) => item.platform === "facebook");
  assert.equal(row.lastSnapshotAt, "2026-11-12T03:00:00Z");
  assert.equal(row.monthEndValue, 120);
});


test("cadence: a month in progress is measured over the days that have passed", () => {
  const posts = Array.from({ length: 6 }, (_, index) => ({ posted_at: `2026-12-0${index + 1}T10:00:00Z`, media_type: "reel" }));
  const mid = cadenceFor(posts, { month: "2026-12", now: Date.parse("2026-12-14T00:00:00Z") });
  assert.equal(mid.daysCovered, 14);
  assert.equal(mid.perWeek, 3);
  // Very early in the month the window never shrinks below one week.
  const early = cadenceFor(posts.slice(0, 1), { month: "2026-12", now: Date.parse("2026-12-02T00:00:00Z") });
  assert.equal(early.daysCovered, 7);
  assert.equal(early.perWeek, 1);
  // A finished month keeps the 30-day basis.
  const done = cadenceFor(posts, { month: "2026-12", now: Date.parse("2027-01-15T00:00:00Z") });
  assert.equal(done.daysCovered, 30);
});

test("detectDrop flags a net decrease with severity, week change and sparkline", () => {
  const day = (n) => `2026-12-${String(n).padStart(2, "0")}T01:30:00Z`;
  const rows = [snap(day(1), 1000, "youtube"), snap(day(5), 1010, "youtube"), snap(day(8), 1020, "youtube"), snap(day(9), 1000, "youtube")];
  const result = detectDrop(rows, { now: Date.parse(day(9)) });
  assert.equal(result.dropped, true);
  assert.equal(result.change, -20);
  assert.equal(result.severity, "significant"); // -1.96%
  assert.equal(result.weekChange, 0); // vs the 1 Dec reading (1000)
  assert.equal(result.weekDropped, false);
  assert.equal(result.stale, false);
  assert.deepEqual(result.spark, [1000, 1010, 1020, 1000]);
});

test("detectDrop: tiny dip is minor, growth is none, no reading is never a drop", () => {
  const minor = detectDrop([snap("2026-12-01T00:00:00Z", 100000, "youtube"), snap("2026-12-02T00:00:00Z", 99990, "youtube")], { now: Date.parse("2026-12-02T01:00:00Z") });
  assert.equal(minor.severity, "minor");
  const up = detectDrop([snap("2026-12-01T00:00:00Z", 10, "youtube"), snap("2026-12-02T00:00:00Z", 12, "youtube")], { now: Date.parse("2026-12-02T01:00:00Z") });
  assert.equal(up.dropped, false);
  assert.equal(up.severity, "none");
  const none = detectDrop([snap("2026-12-01T00:00:00Z", null, "youtube")]);
  assert.equal(none.dropped, false);
  assert.equal(none.latest, null);
  assert.equal(none.stale, true);
  const single = detectDrop([snap("2026-12-01T00:00:00Z", 50, "youtube")], { now: Date.parse("2026-12-10T00:00:00Z") });
  assert.equal(single.change, null);
  assert.equal(single.stale, true);
});

test("buildSocialKpi attaches the drop signal to YouTube rows only", () => {
  const rows = buildSocialKpi({
    accounts: [{ name: "Cosmetics.lk", isOwn: true }],
    snapshots: [
      snap("2026-12-01T00:00:00Z", 500, "youtube"), snap("2026-12-02T00:00:00Z", 480, "youtube"),
      snap("2026-12-01T00:00:00Z", 900, "instagram"), snap("2026-12-02T00:00:00Z", 880, "instagram"),
    ],
    month: "2026-12", currentMonth: "2026-12", now: Date.parse("2026-12-02T02:00:00Z"),
  });
  assert.equal(rows.find((row) => row.platform === "youtube").drop.dropped, true);
  assert.equal(rows.find((row) => row.platform === "instagram").drop, null);
});

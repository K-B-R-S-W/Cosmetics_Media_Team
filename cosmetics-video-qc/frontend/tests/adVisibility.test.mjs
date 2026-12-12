import test from "node:test";
import assert from "node:assert/strict";

import {
  applyPerSourceLimit,
  latestCaptureBySource,
  perSourceCountLabel,
  perSourceCounts,
  platformRank,
  sourceKey,
} from "../src/lib/adVisibility.js";

const ad = (id, platform, source, competitor = "Janet") => ({ id, platform, source, competitor_name: competitor });
const snap = (adId, captureId, capturedAt, perCompetitor = 3) => ({
  ad_id: adId,
  capture_id: captureId,
  captured_at: capturedAt,
  ads_per_competitor: perCompetitor,
});

test("a NEWER TikTok capture never hides the Meta ads (P9 STEP 1)", () => {
  const rows = [
    ad("m1", "meta", "meta_ad_library"),
    ad("m2", "meta", "meta_ad_library"),
    ad("t1", "tiktok", "tiktok_creative_center"),
  ];
  const snapshots = [
    snap("m1", "cap-meta", "2026-11-04T17:55:00Z"),
    snap("m2", "cap-meta", "2026-11-04T17:55:00Z"),
    snap("t1", "cap-tiktok", "2026-11-05T19:43:00Z"),
  ];
  const { visible, excluded } = latestCaptureBySource(rows, snapshots);
  assert.deepEqual(visible.map((row) => row.id).sort(), ["m1", "m2", "t1"]);
  assert.equal(excluded.length, 0);
});

test("a NEWER Google capture never hides the Meta ads either", () => {
  const rows = [
    ad("m1", "meta", "meta_ad_library"),
    ad("g1", "google", "google_ads_transparency"),
  ];
  const snapshots = [
    snap("m1", "cap-meta", "2026-11-05T00:50:00Z"),
    snap("g1", "cap-google", "2026-11-09T20:00:00Z"),
  ];
  const { visible } = latestCaptureBySource(rows, snapshots);
  assert.equal(visible.length, 2);
});

test("a source with two captures shows only its newest ads", () => {
  const rows = [
    ad("m1", "meta", "meta_ad_library"),
    ad("m2", "meta", "meta_ad_library"),
    ad("m3", "meta", "meta_ad_library"),
  ];
  const snapshots = [
    snap("m1", "cap-old", "2026-11-04T10:00:00Z"),
    snap("m2", "cap-new", "2026-11-05T10:00:00Z"),
    snap("m3", "cap-new", "2026-11-05T10:00:00Z"),
  ];
  const { visible, excluded, captureByAd } = latestCaptureBySource(rows, snapshots);
  assert.deepEqual(visible.map((row) => row.id).sort(), ["m2", "m3"]);
  assert.deepEqual(excluded.map((row) => row.id), ["m1"]);
  assert.equal(captureByAd.get("m2").captureId, "cap-new");
});

const returned = (id, captureId, platform = "meta", source = "meta_ad_library") => ({
  ...ad(id, platform, source),
  last_returned_capture_id: captureId,
});

test("a still-running ad outside the newest N stays visible (returned, no snapshot)", () => {
  const rows = [
    returned("m1", "cap-new"), // newest N, has a snapshot
    returned("m2", "cap-new"), // returned by the same capture but cut by N: no snapshot
  ];
  const snapshots = [snap("m1", "cap-new", "2026-11-05T10:00:00Z", 1)];
  const { visible, excluded, captureByAd } = latestCaptureBySource(rows, snapshots);
  assert.deepEqual(visible.map((row) => row.id).sort(), ["m1", "m2"]);
  assert.equal(excluded.length, 0);
  assert.equal(captureByAd.get("m2").captureId, "cap-new");
});

test("an ad the newest capture no longer returned goes to Historical, labelled not_returned", () => {
  const rows = [returned("m1", "cap-old"), returned("m2", "cap-new")];
  const snapshots = [
    snap("m1", "cap-old", "2026-11-04T10:00:00Z", 1),
    snap("m2", "cap-new", "2026-11-05T10:00:00Z", 1),
  ];
  const { visible, excluded, historicalReason } = latestCaptureBySource(rows, snapshots);
  assert.deepEqual(visible.map((row) => row.id), ["m2"]);
  assert.deepEqual(excluded.map((row) => row.id), ["m1"]);
  assert.equal(historicalReason.get("m1"), "not_returned");
});

test("a row stored before the marker existed is labelled older_scan, never lost", () => {
  const rows = [ad("m1", "meta", "meta_ad_library"), returned("m2", "cap-new")];
  const snapshots = [
    snap("m1", "cap-old", "2026-11-04T10:00:00Z", 1),
    snap("m2", "cap-new", "2026-11-05T10:00:00Z", 1),
  ];
  const { visible, excluded, historicalReason } = latestCaptureBySource(rows, snapshots);
  assert.deepEqual(visible.map((row) => row.id), ["m2"]);
  assert.deepEqual(excluded.map((row) => row.id), ["m1"]);
  assert.equal(historicalReason.get("m1"), "older_scan");
});

test("Google keeps its date rule while Meta uses the returned rule (pinned)", () => {
  const rows = [
    ad("g1", "google", "google_ads_transparency"),
    returned("m1", "cap-old"),
    returned("m2", "cap-new"),
  ];
  const snapshots = [
    snap("m1", "cap-old", "2026-11-04T10:00:00Z", 1),
    snap("m2", "cap-new", "2026-11-05T10:00:00Z", 1),
  ];
  const { visible, excluded } = latestCaptureBySource(rows, snapshots);
  assert.ok(visible.some((row) => row.id === "g1"), "Google is never held back by a capture");
  assert.deepEqual(excluded.map((row) => row.id), ["m1"]);
});

test("TikTok top ads and TikTok Spark keep separate latest captures", () => {
  const rows = [
    ad("c1", "tiktok", "tiktok_creative_center"),
    ad("s1", "tiktok", "tiktok_spark"),
  ];
  const snapshots = [
    snap("c1", "cap-center", "2026-11-05T10:00:00Z"),
    snap("s1", "cap-spark", "2026-11-05T12:00:00Z"),
  ];
  const { visible } = latestCaptureBySource(rows, snapshots);
  assert.equal(visible.length, 2);
  assert.equal(sourceKey(rows[0]), "tiktok:tiktok_creative_center");
});

test("a source with no snapshot rows keeps ALL its ads", () => {
  const rows = [
    ad("m1", "meta", "meta_ad_library"),
    ad("g1", "google", "google_ads_transparency"),
    ad("g2", "google", "google_ads_transparency"),
  ];
  const snapshots = [snap("m1", "cap-meta", "2026-11-05T10:00:00Z")];
  const { visible, excluded } = latestCaptureBySource(rows, snapshots);
  assert.deepEqual(visible.map((row) => row.id).sort(), ["g1", "g2", "m1"]);
  assert.equal(excluded.length, 0);
});

test("a competitor with no snapshots at all keeps every ad", () => {
  const rows = [ad("x1", "meta", "meta_ad_library", "Blushme"), ad("x2", "meta", "meta_ad_library", "Blushme")];
  const { visible } = latestCaptureBySource(rows, []);
  assert.equal(visible.length, 2);
});

const manyAds = (count, platform, source, competitor = "Spa Ceylon") =>
  Array.from({ length: count }, (_, index) => ({
    ...ad(`${platform}-${index}`, platform, source, competitor),
    last_seen_at: `2026-11-0${(index % 9) + 1}T00:00:00Z`,
    captured_at: "2026-11-05T00:00:00Z",
  }));

test("the limit applies per source, so one busy source never cuts another off", () => {
  const rows = [...manyAds(320, "meta", "meta_ad_library"), ...manyAds(5, "tiktok", "tiktok_creative_center")];
  const { rows: kept, dropped } = applyPerSourceLimit(rows, 300);
  const meta = kept.filter((row) => row.platform === "meta");
  const tiktok = kept.filter((row) => row.platform === "tiktok");
  assert.equal(meta.length, 300);
  assert.equal(tiktok.length, 5);
  assert.equal(dropped, 20);
});

test("the limit is per competitor too: two competitors each keep their own 300", () => {
  const rows = [
    ...manyAds(310, "meta", "meta_ad_library", "Janet"),
    ...manyAds(310, "meta", "meta_ad_library", "Spa Ceylon"),
  ];
  const { rows: kept } = applyPerSourceLimit(rows, 300);
  assert.equal(kept.length, 600);
});

test("per-source counts keep the fixed Meta, TikTok, Google order", () => {
  const ads = [
    ad("g1", "google", "google_ads_transparency"),
    ad("t1", "tiktok", "tiktok_creative_center"),
    ad("m1", "meta", "meta_ad_library"),
    ad("m2", "meta", "meta_ad_library"),
  ];
  assert.deepEqual(perSourceCounts(ads), [
    { platform: "meta", count: 2 },
    { platform: "tiktok", count: 1 },
    { platform: "google", count: 1 },
  ]);
  assert.equal(perSourceCountLabel(ads), "Meta 2 · TikTok 1 · Google 1");
  assert.ok(platformRank("meta") < platformRank("tiktok"));
  assert.ok(platformRank("tiktok") < platformRank("google"));
});

test("the limit keeps the newest rows inside a source", () => {
  const rows = [
    { ...ad("old", "meta", "meta_ad_library"), last_seen_at: "2026-10-01T00:00:00Z" },
    { ...ad("new", "meta", "meta_ad_library"), last_seen_at: "2026-11-01T00:00:00Z" },
  ];
  const { rows: kept } = applyPerSourceLimit(rows, 1);
  assert.deepEqual(kept.map((row) => row.id), ["new"]);
});

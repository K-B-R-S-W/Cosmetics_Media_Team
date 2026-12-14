/** Multi-platform Trends: parity with the backend, list filters, seeds, categories. */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  DEFAULT_PLATFORM,
  DEFAULT_REGION,
  LOW_RELEVANCE_THRESHOLD,
  PLATFORMS,
  REGIONS,
  SCANNABLE_PLATFORMS,
  SEED_KINDS_BY_PLATFORM,
  TREND_WEIGHT_RECENCY,
  TREND_WEIGHT_REACH,
  TREND_WEIGHT_SIZE,
  TREND_WEIGHT_VELOCITY,
  VIDEO_ID_SEPARATOR,
  DEFAULT_COST_PER_RESULT_USD,
  FACEBOOK_WINDOW_DAYS,
  MIN_ENGAGEMENT,
  PLATFORM_COST_PER_RESULT_USD,
  PLATFORM_RESULTS_CAP,
  PLATFORM_RESULTS_PER_SEED,
  TREND_ENGAGEMENT_FULL,
  platformCostPerResult,
  platformResultsPerSeed,
} from "../src/lib/trends/constants.js";
import {
  buildLatestView,
  buildShortlistView,
  countByPlatform,
  filterItems,
  isLowRelevance,
  platformOf,
} from "../src/lib/trends/list.js";
import {
  displaySeedLabel,
  isSingleWordTerm,
  kindsForPlatform,
  normalizeRegion,
  seedPlatform,
  validateSeed,
} from "../src/lib/trends/seeds.js";
import {
  keywordsToText,
  normalizeKeywords,
  slugifyCategory,
  validateCategoryInput,
} from "../src/lib/trends/categories.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PY = fs.readFileSync(path.join(ROOT, "..", "backend", "trends", "constants.py"), "utf8");

function pyNumber(name) {
  const match = PY.match(new RegExp(`^${name}\\s*=\\s*([0-9_]+(?:\\.[0-9]+)?)`, "m"));
  assert.ok(match, `backend constant ${name} not found`);
  return Number(match[1].replaceAll("_", ""));
}

function pyString(name) {
  const match = PY.match(new RegExp(`^${name}\\s*=\\s*"([^"]*)"`, "m"));
  assert.ok(match, `backend constant ${name} not found`);
  return match[1];
}

function pyTuple(name) {
  const match = PY.match(new RegExp(`^${name}\\s*=\\s*\\(([^)]*)\\)`, "m"));
  assert.ok(match, `backend tuple ${name} not found`);
  return [...match[1].matchAll(/"([^"]+)"/g)].map((m) => m[1]);
}

test("platforms, regions and score constants match the backend", () => {
  assert.deepEqual(PLATFORMS, pyTuple("PLATFORMS"));
  assert.deepEqual(SCANNABLE_PLATFORMS, pyTuple("SCANNABLE_PLATFORMS"));
  assert.deepEqual(REGIONS, pyTuple("REGIONS"));
  assert.equal(DEFAULT_PLATFORM, pyString("DEFAULT_PLATFORM"));
  assert.equal(DEFAULT_REGION, pyString("DEFAULT_REGION"));
  assert.equal(VIDEO_ID_SEPARATOR, pyString("VIDEO_ID_SEPARATOR"));
  assert.equal(LOW_RELEVANCE_THRESHOLD, pyNumber("LOW_RELEVANCE_THRESHOLD"));
  assert.equal(TREND_WEIGHT_VELOCITY, pyNumber("TREND_WEIGHT_VELOCITY"));
  assert.equal(TREND_WEIGHT_SIZE, pyNumber("TREND_WEIGHT_SIZE"));
  assert.equal(TREND_WEIGHT_RECENCY, pyNumber("TREND_WEIGHT_RECENCY"));
  assert.equal(TREND_WEIGHT_REACH, pyNumber("TREND_WEIGHT_REACH"));
  const total = TREND_WEIGHT_VELOCITY + TREND_WEIGHT_SIZE + TREND_WEIGHT_RECENCY + TREND_WEIGHT_REACH;
  assert.ok(Math.abs(total - 1) < 1e-9, "weights must sum to 1");
});

test("seed kinds per platform match the backend", () => {
  assert.deepEqual(SEED_KINDS_BY_PLATFORM.tiktok, [pyString("SEED_KIND_TIKTOK_SEARCH")]);
  assert.deepEqual(SEED_KINDS_BY_PLATFORM.youtube, [
    pyString("SEED_KIND_YOUTUBE_SEARCH"),
    pyString("SEED_KIND_YOUTUBE_CHART"),
  ]);
});

const NOW = Date.parse("2026-12-14T12:00:00Z");
const day = (n) => new Date(NOW - n * 86_400_000).toISOString();

const ROWS = [
  { video_id: "1", views: 9000, posted_at: day(1), trend_score: 0.4, category: "skincare", relevance_score: 1, region_tag: "global" },
  { video_id: "youtube:a", views: 20000, posted_at: day(2), trend_score: 0.7, category: "skits", relevance_score: 0.5, region_tag: "lk" },
  { video_id: "2", views: 7000, posted_at: day(3), trend_score: 0.1, category: null, relevance_score: 0.1 },
  { video_id: "3", views: 8000, posted_at: day(4), platform: "youtube", velocity_views: 5000, trend_score: 0.2 },
];

test("platformOf reads the column, then the id prefix, then defaults to TikTok", () => {
  assert.equal(platformOf({ platform: "youtube", video_id: "x" }), "youtube");
  assert.equal(platformOf({ video_id: "youtube:abc" }), "youtube");
  assert.equal(platformOf({ video_id: "7700000000000000001" }), "tiktok");
  assert.equal(platformOf({ platform: "nonsense", video_id: "5" }), "tiktok");
  assert.equal(platformOf({}), "tiktok");
});

test("countByPlatform counts every platform, zero included", () => {
  assert.deepEqual(countByPlatform(ROWS), { tiktok: 2, youtube: 2, instagram: 0, facebook: 0 });
});

test("filters: platform, category (including Not categorised), region", () => {
  const ids = (rows) => rows.map((r) => r.video_id);
  assert.deepEqual(ids(filterItems(ROWS, { platform: "youtube", now: NOW })), ["youtube:a", "3"]);
  assert.deepEqual(ids(filterItems(ROWS, { category: "skincare", now: NOW })), ["1"]);
  assert.deepEqual(ids(filterItems(ROWS, { category: "none", now: NOW })), ["2", "3"]);
  assert.deepEqual(ids(filterItems(ROWS, { region: "lk", now: NOW })), ["youtube:a"]);
  assert.deepEqual(ids(filterItems(ROWS, { region: "global", now: NOW })), ["1", "2", "3"]);
  assert.equal(filterItems(ROWS, { region: "both", now: NOW }).length, 4);
});

test("low relevance is flagged only for a real low score, and can be hidden", () => {
  assert.equal(isLowRelevance({ relevance_score: 0.1 }), true);
  assert.equal(isLowRelevance({ relevance_score: 0.25 }), false);
  assert.equal(isLowRelevance({ relevance_score: null }), false);
  assert.equal(isLowRelevance({}), false);
  const shown = filterItems(ROWS, { showLowRelevance: false, now: NOW }).map((r) => r.video_id);
  assert.ok(!shown.includes("2"));
  assert.ok(shown.includes("3"), "an unscored row is never hidden as low relevance");
});

test("buildLatestView sorts by trend score, and Rising puts unknown velocity last", () => {
  const byScore = buildLatestView(ROWS, { sort: "trend_score", now: NOW }).map((r) => r.video_id);
  assert.deepEqual(byScore, ["youtube:a", "1", "3", "2"]);
  const rising = buildLatestView(ROWS, { sort: "velocity_views", now: NOW }).map((r) => r.video_id);
  assert.equal(rising[0], "3");
});

test("the shortlist can be filtered by platform", () => {
  const rows = [
    { video_id: "1", status: "shortlisted" },
    { video_id: "youtube:a", status: "shortlisted" },
    { video_id: "2", status: "new" },
  ];
  assert.equal(buildShortlistView(rows, {}).length, 2);
  assert.deepEqual(
    buildShortlistView(rows, { platform: "youtube" }).map((r) => r.video_id),
    ["youtube:a"],
  );
});

test("seeds belong to a platform by column or by kind", () => {
  assert.equal(seedPlatform({ platform: "youtube", kind: "youtube_search" }), "youtube");
  assert.equal(seedPlatform({ kind: "youtube_chart" }), "youtube");
  assert.equal(seedPlatform({ kind: "search" }), "tiktok");
  assert.deepEqual(kindsForPlatform("youtube"), ["youtube_search", "youtube_chart"]);
  assert.ok(kindsForPlatform("tiktok").includes("hashtag"));
  assert.equal(normalizeRegion("LK"), "lk");
  assert.equal(normalizeRegion("mars"), "global");
});

test("seed validation is per platform and a chart needs a known category", () => {
  assert.equal(validateSeed({ term: "x", kind: "search", platform: "youtube" }).ok, false);
  assert.equal(validateSeed({ term: "skincare skit", kind: "youtube_search", platform: "youtube" }).ok, true);
  assert.equal(validateSeed({ term: "999", kind: "youtube_chart", platform: "youtube" }).ok, false);
  assert.equal(validateSeed({ term: "26", kind: "youtube_chart", platform: "youtube" }).ok, true);
  assert.equal(displaySeedLabel({ kind: "youtube_chart", term: "26" }), "Most popular: Howto & Style");
  assert.equal(displaySeedLabel({ kind: "search", term: "skincare" }), "skincare");
});

test("category helpers normalise keywords and build a stable slug", () => {
  assert.deepEqual(normalizeKeywords(" #Skincare, serum\nSERUM ,, "), ["skincare", "serum"]);
  assert.equal(keywordsToText(["a", "b"]), "a, b");
  assert.equal(slugifyCategory("Skincare Skits!"), "skincare-skits");
  assert.equal(slugifyCategory("???"), "");
});

test("category validation explains what is wrong", () => {
  assert.equal(validateCategoryInput({ label: "", include: "a" }).ok, false);
  assert.equal(validateCategoryInput({ label: "Hauls", include: "" }).ok, false);
  assert.equal(validateCategoryInput({ label: "Hauls", include: "x".repeat(50) }).ok, false);
  const ok = validateCategoryInput({ label: " Hauls ", include: "haul, sephora", exclude: "ad" });
  assert.deepEqual(ok, {
    ok: true,
    label: "Hauls",
    includeKeywords: ["haul", "sephora"],
    excludeKeywords: ["ad"],
  });
});

// ------------------------------------------------------- Instagram + Facebook ---
test("Instagram/Facebook numbers match the Python constants", () => {
  assert.equal(PLATFORM_COST_PER_RESULT_USD.instagram, pyNumber("INSTAGRAM_COST_PER_RESULT_USD"));
  assert.equal(PLATFORM_COST_PER_RESULT_USD.facebook, pyNumber("FACEBOOK_COST_PER_RESULT_USD"));
  assert.equal(PLATFORM_RESULTS_PER_SEED.instagram, pyNumber("INSTAGRAM_RESULTS_PER_SEED"));
  assert.equal(PLATFORM_RESULTS_PER_SEED.facebook, pyNumber("FACEBOOK_RESULTS_PER_SEED"));
  assert.equal(PLATFORM_RESULTS_PER_SEED.tiktok, pyNumber("TIKTOK_RESULTS_PER_SEED"));
  assert.equal(PLATFORM_RESULTS_CAP.tiktok, pyNumber("TIKTOK_RESULTS_CAP"));
  assert.equal(PLATFORM_RESULTS_CAP.instagram, pyNumber("INSTAGRAM_RESULTS_CAP"));
  assert.equal(FACEBOOK_WINDOW_DAYS, pyNumber("FACEBOOK_WINDOW_DAYS"));
  assert.equal(MIN_ENGAGEMENT, pyNumber("MIN_ENGAGEMENT"));
  assert.equal(TREND_ENGAGEMENT_FULL, pyNumber("TREND_ENGAGEMENT_FULL"));
});

test("estimates: YouTube free, Apify platforms priced, TikTok on the default", () => {
  assert.equal(platformCostPerResult("youtube"), 0);
  assert.equal(platformCostPerResult("facebook"), 0.006);
  assert.equal(platformCostPerResult("tiktok"), DEFAULT_COST_PER_RESULT_USD);
  assert.equal(platformResultsPerSeed("facebook"), 10);
  assert.equal(platformResultsPerSeed("tiktok"), 20);
  // a TikTok scan at its cap stays under the $1 spend cap
  assert.ok(PLATFORM_RESULTS_CAP.tiktok * DEFAULT_COST_PER_RESULT_USD < 1);
});

test("every platform has its own source kind and platform detection", () => {
  assert.deepEqual(kindsForPlatform("instagram"), ["instagram_search"]);
  assert.deepEqual(kindsForPlatform("facebook"), ["facebook_search"]);
  assert.equal(seedPlatform({ kind: "instagram_search" }), "instagram");
  assert.equal(seedPlatform({ kind: "facebook_search", platform: "facebook" }), "facebook");
  assert.equal(seedPlatform({ kind: "search" }), "tiktok");
});

test("an Instagram source must be a single word", () => {
  assert.equal(isSingleWordTerm("skincare"), true);
  assert.equal(isSingleWordTerm("skincare routine"), false);
  assert.equal(validateSeed({ term: "#GRWM", kind: "instagram_search", platform: "instagram" }).term, "grwm");
  assert.equal(validateSeed({ term: "skincare routine", kind: "instagram_search", platform: "instagram" }).ok, false);
  assert.equal(validateSeed({ term: "skincare skit", kind: "facebook_search", platform: "facebook" }).ok, true);
  // a kind from another platform is refused
  assert.equal(validateSeed({ term: "skincare", kind: "facebook_search", platform: "instagram" }).ok, false);
});

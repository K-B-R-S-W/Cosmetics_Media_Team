/** Latest Music: parity with the backend, view builders, copy label, staleness, routes. */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  MUSIC_REGIONS,
  MUSIC_STALE_HOURS,
  SHORTLIST_KIND_MUSIC,
  SHORTLIST_KIND_REELS,
  TRENDS_TAB_LATEST,
  TRENDS_TAB_MUSIC,
  TRENDS_TAB_SHORTLIST,
} from "../src/lib/trends/constants.js";
import { TRENDS_MUSIC_RUN_TYPE, TRENDS_MUSIC_SCOPE_KEY } from "../src/lib/trends/queue.js";
import {
  buildMusicShortlist,
  buildMusicView,
  isMusicStale,
  lastRefreshedAt,
  musicCounts,
  musicEmbedUrl,
  rankIn,
  refreshedText,
  songLabel,
} from "../src/lib/trends/music.js";

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PY = fs.readFileSync(path.join(ROOT, "..", "..", "backend", "trends", "constants.py"), "utf8");
const read = (...parts) => fs.readFileSync(path.join(ROOT, "..", ...parts), "utf8");

const NOW = new Date("2026-12-14T12:00:00Z");
const song = (id, extra = {}) => ({
  video_id: id, song: `S ${id}`, artist: `A ${id}`, regions: [], rank_lk: null, rank_us: null,
  reel_count: 0, status: "new", last_seen_at: "2026-12-14T10:00:00Z", view_count: 100, ...extra,
});

test("the numbers and names match the Python constants", () => {
  assert.equal(PY.match(/^MUSIC_STALE_HOURS = (\d+)/m)[1], String(MUSIC_STALE_HOURS));
  assert.equal(PY.match(/^MUSIC_RUN_TYPE = "([a-z_]+)"/m)[1], TRENDS_MUSIC_RUN_TYPE);
  assert.equal(
    PY.match(/^MUSIC_SCOPE_KEY = f"\{MUSIC_RUN_TYPE\}:([a-z:]+)"/m)[1],
    TRENDS_MUSIC_SCOPE_KEY.replace(`${TRENDS_MUSIC_RUN_TYPE}:`, ""),
  );
  const regions = PY.match(/^MUSIC_REGIONS = \{([^}]*)\}/m)[1];
  assert.deepEqual([...regions.matchAll(/"([a-z]+)":/g)].map((m) => m[1]), MUSIC_REGIONS.map((r) => r.id));
});

test("tab and sub-tab ids", () => {
  assert.deepEqual([TRENDS_TAB_LATEST, TRENDS_TAB_MUSIC, TRENDS_TAB_SHORTLIST], ["latest", "music", "shortlist"]);
  assert.deepEqual([SHORTLIST_KIND_REELS, SHORTLIST_KIND_MUSIC], ["reels", "music"]);
});

test("songLabel is Song - Artist and falls back sensibly", () => {
  assert.equal(songLabel({ song: "Suzuki", artist: "Fuerza Regida" }), "Suzuki - Fuerza Regida");
  assert.equal(songLabel({ song: "Suzuki", artist: "" }), "Suzuki");
  assert.equal(songLabel({ song: "", artist: "", title_raw: "Raw title" }), "Raw title");
});

test("the chart view is one region, best rank first", () => {
  const rows = [
    song("c", { regions: ["lk"], rank_lk: 3 }),
    song("a", { regions: ["lk", "us"], rank_lk: 1, rank_us: 5 }),
    song("u", { regions: ["us"], rank_us: 1 }),
    song("n"),
  ];
  assert.deepEqual(buildMusicView(rows, { source: "chart", region: "lk" }).map((r) => r.video_id), ["a", "c"]);
  assert.deepEqual(buildMusicView(rows, { source: "chart", region: "us" }).map((r) => r.video_id), ["u", "a"]);
  assert.equal(rankIn(rows[0], "us"), null);
});

test("the reels view is songs used by scanned reels, most used first", () => {
  const rows = [song("a", { reel_count: 2 }), song("b", { reel_count: 7 }), song("c")];
  assert.deepEqual(buildMusicView(rows, { source: "reels" }).map((r) => r.video_id), ["b", "a"]);
});

test("the shortlist is the shortlisted songs, newest first, and counts add up", () => {
  const rows = [
    song("old", { status: "shortlisted", shortlisted_at: "2026-12-01T00:00:00Z" }),
    song("new", { status: "shortlisted", shortlisted_at: "2026-12-10T00:00:00Z" }),
    song("x", { regions: ["lk"], rank_lk: 1, reel_count: 3 }),
  ];
  assert.deepEqual(buildMusicShortlist(rows).map((r) => r.video_id), ["new", "old"]);
  assert.deepEqual(musicCounts(rows), { chartLk: 1, chartUs: 0, reels: 1, shortlisted: 2 });
});

test("music is stale when empty or older than the stale window", () => {
  assert.equal(isMusicStale([], NOW), true);
  assert.equal(isMusicStale([song("a", { last_seen_at: "2026-12-14T08:00:00Z" })], NOW), false);
  assert.equal(isMusicStale([song("a", { last_seen_at: "2026-12-13T20:00:00Z" })], NOW), true);
  assert.equal(lastRefreshedAt([song("a"), song("b", { last_seen_at: "2026-12-14T11:00:00Z" })]), "2026-12-14T11:00:00.000Z");
});

test("refreshedText and the embed url", () => {
  assert.equal(refreshedText(null, NOW), "Not refreshed yet");
  assert.equal(refreshedText("2026-12-14T11:59:00Z", NOW), "Updated just now");
  assert.equal(refreshedText("2026-12-14T09:00:00Z", NOW), "Updated 3 h ago");
  assert.match(musicEmbedUrl("abc_123-X"), /^https:\/\/www\.youtube\.com\/embed\/abc_123-X\?/);
  // a path trick is stripped to the id characters, never passed through
  assert.match(musicEmbedUrl("../evil"), /\/embed\/evil\?/);
  assert.doesNotMatch(musicEmbedUrl("../evil"), /\.\./);
  assert.equal(musicEmbedUrl(""), null);
});

test("the music routes never delete a row or touch storage", () => {
  for (const file of [
    "src/app/api/trends/music/route.js",
    "src/app/api/trends/music/shortlist/route.js",
    "src/app/api/trends/music/refresh/route.js",
    "src/lib/trends/musicDb.js",
  ]) {
    const source = read(file);
    assert.doesNotMatch(source, /\.delete\(|s3Server|deleteTrendsVideoObject|download/i, file);
  }
});

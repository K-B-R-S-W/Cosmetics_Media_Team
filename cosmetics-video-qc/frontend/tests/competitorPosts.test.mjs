import test from "node:test";
import assert from "node:assert/strict";

import {
  brandForName,
  buildBrandAlias,
  daysSince,
  formatCount,
  formatHashtags,
  formatLastSync,
  formatPostDate,
  isStaleSync,
  knownCount,
  mapPostForDisplay,
  scanSummaryLine,
  scheduleText,
  summariseScanResults,
} from "../src/lib/competitorPosts.js";

test("P6 counts: negative and missing are unknown, real zero stays zero", () => {
  assert.equal(knownCount(-1), null);
  assert.equal(knownCount(null), null);
  assert.equal(knownCount(undefined), null);
  assert.equal(knownCount(""), null);
  assert.equal(knownCount(0), 0);
  assert.equal(knownCount("42"), 42);
  assert.equal(formatCount(-1), null);
  assert.equal(formatCount(null), null);
  assert.equal(formatCount(0), "0");
  assert.equal(formatCount(1200), "1.2K");
  assert.equal(formatCount(1200000), "1.2M");
});

test("P6 dates: en-GB card date and full timestamp in Sri Lanka time", () => {
  assert.equal(formatPostDate("2026-10-04T18:29:32+00:00"), "4 Oct 2026");
  assert.equal(formatPostDate("2026-10-04"), "4 Oct 2026");
  assert.equal(formatPostDate(null), "Date unknown");
  assert.equal(formatPostDate("not-a-date"), "Date unknown");
  assert.match(formatLastSync("2026-11-05T14:19:12Z"), /5 Nov 2026, 19:49 \(Sri Lanka time\)/);
  assert.equal(formatLastSync(null), "Not run yet");
});

test("P6 hashtags always read with a hash and spaces", () => {
  assert.equal(formatHashtags(["skincare", "microneedling", "prp"]), "#skincare #microneedling #prp");
  assert.equal(formatHashtags('["skincare", "prp"]'), "#skincare #prp");
  assert.equal(formatHashtags("skincare microneedling prp"), "#skincare #microneedling #prp");
  assert.equal(formatHashtags("#skincare,#prp"), "#skincare #prp");
  assert.equal(formatHashtags([]), "");
});

test("P6 schedule text is the real weekly schedule, never Nightly", () => {
  assert.equal(scheduleText("sunday", 3), "Scheduled weekly: Sundays 03:00");
  assert.equal(scheduleText("0", 3), "Scheduled weekly: Sundays 03:00");
  assert.equal(scheduleText("monday", "2"), "Scheduled weekly: Mondays 02:00");
  assert.doesNotMatch(scheduleText("sunday", 3), /nightly/i);
});

test("P6 read-time mapping groups an old handle row under the brand", () => {
  const alias = buildBrandAlias([
    { name: "Hi Beauty", platform: "instagram", handle: "https://www.instagram.com/hibeauty.lk", profile_url: "https://www.instagram.com/hibeauty.lk" },
    { name: "Blushme", platform: "tiktok", handle: "https://www.tiktok.com/@blushme.lk", profile_url: "https://www.tiktok.com/@blushme.lk" },
  ]);
  assert.equal(brandForName("hibeauty.lk", alias), "Hi Beauty");
  assert.equal(brandForName("https://www.instagram.com/hibeauty.lk/", alias), "Hi Beauty");
  assert.equal(brandForName("blushme.lk", alias), "Blushme");
  assert.equal(brandForName("hi beauty", alias), "Hi Beauty");
  assert.equal(brandForName("Unknown Brand", alias), "Unknown Brand");
});

test("P6 display mapping keeps a real zero and hides an unknown count", () => {
  const post = mapPostForDisplay({
    competitor: "hibeauty.lk",
    views: -1,
    likes: 0,
    comments: null,
    date: "2026-10-04T18:29:32+00:00",
    hashtags: ["skincare", "prp"],
  }, buildBrandAlias([{ name: "Hi Beauty", handle: "hibeauty.lk" }]));
  assert.equal(post.competitor, "Hi Beauty");
  assert.equal(post.views, null);
  assert.equal(post.likes, 0);
  assert.equal(post.comments, null);
  assert.equal(post.dateLabel, "4 Oct 2026");
  assert.equal(post.hashtagsLabel, "#skincare #prp");
});

test("P6 stale sync is measured in whole days", () => {
  const now = new Date("2026-11-09T03:00:00Z");
  assert.equal(daysSince("2026-11-05T03:00:00Z", now), 4);
  assert.equal(isStaleSync("2026-11-05T03:00:00Z", now), false);
  assert.equal(isStaleSync("2026-10-30T03:00:00Z", now), true);
});

test("P6 scan results summarise posts added and errors per platform", () => {
  const results = [
    { platform: "instagram", posts_added: 10, posts_skipped: 0, error: null },
    { platform: "facebook", posts_added: 0, posts_skipped: 0, error: "provider timeout" },
  ];
  const summary = summariseScanResults(results);
  assert.equal(summary.instagram.added, 10);
  assert.equal(summary.facebook.errors[0], "provider timeout");
  assert.match(scanSummaryLine(results), /Instagram \+10/);
  assert.match(scanSummaryLine(results), /Facebook \+0 \(1 error\)/);
});

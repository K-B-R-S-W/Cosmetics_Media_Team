/** Presentation helpers: counts, reach, share rate, initials, tone map. */
import test from "node:test";
import assert from "node:assert/strict";

import {
  REACH_TITLE,
  formatCount,
  formatDay,
  formatReach,
  formatShareRate,
  initialsFor,
  postedAgo,
  reachTone,
  videoStatusDetail,
  videoStatusTone,
  normalizeNote,
} from "../src/lib/trends/format.js";

test("formatCount uses K/M/B and keeps small numbers exact", () => {
  assert.equal(formatCount(0), "0");
  assert.equal(formatCount(950), "950");
  assert.equal(formatCount(586779), "586.8K");
  assert.equal(formatCount(1200000), "1.2M");
  assert.equal(formatCount(2_500_000_000), "2.5B");
  assert.equal(formatCount(null), "0");
  assert.equal(formatCount("n/a"), "0");
});

test("formatReach groups thousands and keeps a tenth below 10", () => {
  assert.equal(formatReach(4694), "4,694×");
  assert.equal(formatReach(120000), "120,000×");
  assert.equal(formatReach(9.94), "9.9×");
  assert.equal(formatReach(1), "1×");
  // Nothing is rendered for a missing, zero or non-numeric value: never
  // "Infinity×" or "NaN×" when a creator has no follower count.
  assert.equal(formatReach(0), null);
  assert.equal(formatReach(null), null);
  assert.equal(formatReach(undefined), null);
  assert.equal(formatReach("n/a"), null);
});

test("reachTone marks a sub-1 multiple muted, never red", () => {
  assert.equal(reachTone(694), "strong");
  assert.equal(reachTone(10), "strong");
  assert.equal(reachTone(9.9), "normal");
  assert.equal(reachTone(1), "normal");
  assert.equal(reachTone(0.1), "muted");
  assert.equal(reachTone(0), "none");
  assert.equal(reachTone(null), "none");
});

test("the reach tooltip explains the ratio in plain words", () => {
  assert.match(REACH_TITLE, /views/i);
  assert.match(REACH_TITLE, /followers/i);
});

test("formatShareRate is a percentage", () => {
  assert.equal(formatShareRate(0.034), "3.4%");
  assert.equal(formatShareRate(0.25), "25%");
  assert.equal(formatShareRate(0), "0%");
  // An unknown rate is null so the chip can be omitted entirely.
  assert.equal(formatShareRate(null), null);
  assert.equal(formatShareRate(undefined), null);
});

test("initialsFor never renders an empty circle", () => {
  assert.equal(initialsFor("Kate S TTS"), "KS");
  assert.equal(initialsFor("@katestts0"), "KA");
  assert.equal(initialsFor("brensuno"), "BR");
  assert.equal(initialsFor(""), "?");
  assert.equal(initialsFor(null), "?");
  assert.equal(initialsFor("   "), "?");
});

test("postedAgo is relative and tolerant of bad input", () => {
  const now = Date.parse("2026-11-30T12:00:00Z");
  assert.equal(postedAgo("2026-11-30T11:00:00Z", now), "1h ago");
  assert.equal(postedAgo("2026-11-27T12:00:00Z", now), "3d ago");
  assert.equal(postedAgo(null, now), "—");
  assert.equal(postedAgo("not a date", now), "—");
});

test("every video status has a tone, an icon and a label", () => {
  for (const status of ["none", "saving", "saved", "failed", "expired", "unknown"]) {
    const tone = videoStatusTone(status);
    assert.ok(tone.tone, `${status} tone`);
    assert.ok(tone.icon, `${status} icon`);
    assert.ok(tone.label, `${status} label`);
  }
  // An unknown status is neutral, never blank.
  assert.equal(videoStatusTone("weird").tone, "neutral");
  assert.equal(videoStatusTone("saved").label, "Video saved");
  assert.equal(videoStatusTone("failed").label, "Video failed");
  assert.equal(videoStatusTone("expired").label, "Video expired");
});

test("formatDay is DD/MM/YYYY", () => {
  assert.equal(formatDay("2026-12-30T06:22:10Z"), "30/12/2026");
  assert.equal(formatDay(null), null);
  assert.equal(formatDay("nope"), null);
});

test("videoStatusDetail adds the day count and the exact date for a saved copy", () => {
  const now = Date.parse("2026-11-30T00:00:00Z");
  const detail = videoStatusDetail(
    { video_status: "saved", expires_at: "2026-12-30T00:00:00Z" },
    now,
  );
  assert.equal(detail.label, "Video saved · expires in 30 days");
  assert.equal(detail.title, "Expires 30/12/2026");
  assert.equal(detail.tone, "pass");

  // A fresh 30-day window keeps reading "30 days" for the whole first day rather
  // than dropping to 29 the moment a few milliseconds pass (the production bug).
  const justShortlisted = videoStatusDetail(
    { video_status: "saved", expires_at: "2026-12-30T00:00:00Z" },
    Date.parse("2026-11-30T00:00:00.500Z"),
  );
  assert.equal(justShortlisted.label, "Video saved · expires in 30 days");

  // Half a day later it is still 30 days rounded, not 29.
  const laterThatDay = videoStatusDetail(
    { video_status: "saved", expires_at: "2026-12-30T00:00:00Z" },
    Date.parse("2026-11-30T11:00:00Z"),
  );
  assert.equal(laterThatDay.label, "Video saved · expires in 30 days");

  // The last day says "expires today" rather than "expires in 0 days".
  const lastDay = videoStatusDetail(
    { video_status: "saved", expires_at: "2026-11-30T02:00:00Z" },
    now,
  );
  assert.equal(lastDay.label, "Video saved · expires today");

  // A single day is singular.
  const oneDay = videoStatusDetail(
    { video_status: "saved", expires_at: "2026-12-01T00:00:00Z" },
    now,
  );
  assert.equal(oneDay.label, "Video saved · expires in 1 day");

  // The other statuses keep their plain label and have no date title.
  for (const status of ["saving", "failed", "expired", "none"]) {
    const other = videoStatusDetail({ video_status: status, expires_at: "2026-12-30T00:00:00Z" }, now);
    assert.equal(other.title, null, status);
  }
  assert.equal(videoStatusDetail({ video_status: "saving" }, now).label, "Saving video...");
  assert.equal(videoStatusDetail({ video_status: "failed" }, now).label, "Video failed");
});

test("normalizeNote collapses whitespace and caps the length", () => {
  assert.equal(normalizeNote("  two   spaces "), "two spaces");
  assert.equal(normalizeNote(null), "");
  assert.equal(normalizeNote("x".repeat(400)).length, 280);
});

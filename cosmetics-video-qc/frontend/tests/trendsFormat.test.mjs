/** Presentation helpers: counts, outlier, share rate, initials, tone map. */
import test from "node:test";
import assert from "node:assert/strict";

import {
  formatCount,
  formatOutlier,
  formatShareRate,
  initialsFor,
  postedAgo,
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

test("formatOutlier adds an x and drops for unknown values", () => {
  assert.equal(formatOutlier(59.7), "59.7x");
  assert.equal(formatOutlier(120), "120x");
  assert.equal(formatOutlier(0), null);
  assert.equal(formatOutlier(null), null);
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
  assert.equal(videoStatusTone("expired").label, "Video expired");
});

test("normalizeNote collapses whitespace and caps the length", () => {
  assert.equal(normalizeNote("  two   spaces "), "two spaces");
  assert.equal(normalizeNote(null), "");
  assert.equal(normalizeNote("x".repeat(400)).length, 280);
});

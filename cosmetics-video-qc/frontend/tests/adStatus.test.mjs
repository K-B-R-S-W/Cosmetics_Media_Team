import test from "node:test";
import assert from "node:assert/strict";

import {
  ACTIVE_GRACE_DAYS,
  addDays,
  effectiveAdStatus,
  googleLastShownLabel,
  referenceDateFor,
  sriLankaDateKey,
  statusSortDate,
  toDateKey,
} from "../src/lib/adStatus.js";

const REF = "2026-11-09";
const google = (lastShown, extra = {}) => ({ platform: "google", source: "google_ads_transparency", last_shown: lastShown, is_active: true, ...extra });
const meta = (extra = {}) => ({ platform: "meta", source: "meta_ad_library", ...extra });
const tiktok = (extra = {}) => ({ platform: "tiktok", source: "tiktok_creative_center", ...extra });

test("P11 grace is one day", () => {
  assert.equal(ACTIVE_GRACE_DAYS, 1);
  assert.equal(addDays(REF, -1), "2026-11-08");
  assert.equal(addDays("2026-03-01", -1), "2026-02-28");
});

test("P11 Google: last shown on the reference date is active", () => {
  assert.equal(effectiveAdStatus(google("2026-11-09"), REF).isActive, true);
});

test("P11 Google: last shown yesterday is still active (grace day)", () => {
  const status = effectiveAdStatus(google("2026-11-08"), REF);
  assert.equal(status.isActive, true);
  assert.equal(status.basis.includes("within 1 day"), true);
});

test("P11 Google: last shown 22 Sep 2026 is historical", () => {
  const status = effectiveAdStatus(google("2026-09-22"), REF);
  assert.equal(status.isActive, false);
  assert.equal(status.lastShownDate, "2026-09-22");
  assert.equal(status.basis.includes("2026-09-22"), true);
});

test("P11 Google: no last-shown date at all is historical, and says why", () => {
  const status = effectiveAdStatus(google(null), REF);
  assert.equal(status.isActive, false);
  assert.equal(status.basis, "no last-shown date");
  assert.equal(status.lastShownDate, null);
});

test("P11 Google: end_date is used when last_shown is missing", () => {
  assert.equal(effectiveAdStatus(google(null, { end_date: "2026-11-01" }), REF).isActive, false);
  assert.equal(effectiveAdStatus(google(null, { end_date: "2026-11-09" }), REF).isActive, true);
});

test("P11 Meta: a past end date ends the ad even when stored is_active is true", () => {
  const status = effectiveAdStatus(meta({ is_active: true, end_date: "2026-10-01" }), REF);
  assert.equal(status.isActive, false);
  assert.equal(status.lastShownDate, "2026-10-01");
});

test("P11 Meta: stored false stays inactive", () => {
  assert.equal(effectiveAdStatus(meta({ is_active: false }), REF).isActive, false);
});

test("P11 Meta: null is_active with no end date stays active and says so", () => {
  const status = effectiveAdStatus(meta({ is_active: null }), REF);
  assert.equal(status.isActive, true);
  assert.equal(status.basis, "no end date reported");
});

test("P11 Meta: an end date inside the grace window is active", () => {
  assert.equal(effectiveAdStatus(meta({ end_date: "2026-11-08" }), REF).isActive, true);
});

test("P11 TikTok keeps the stored value: no invented end date", () => {
  const active = effectiveAdStatus(tiktok({ is_active: true }), REF);
  assert.equal(active.isActive, true);
  assert.equal(active.basis, "TikTok does not report an end date");
  assert.equal(active.lastShownDate, null);
  assert.equal(effectiveAdStatus(tiktok({ is_active: false }), REF).isActive, false);
});

test("P11 timezone: a UTC timestamp one day behind Colombo uses the Colombo date", () => {
  // 2026-11-08T20:00Z is already 2026-11-09 01:30 in Asia/Colombo.
  assert.equal(sriLankaDateKey("2026-11-08T20:00:00Z"), "2026-11-09");
  assert.equal(toDateKey("2026-11-08T20:00:00Z"), "2026-11-09");
  // A capture at that instant can keep an ad whose last shown is the same Colombo date.
  assert.equal(effectiveAdStatus(google("2026-11-09"), "2026-11-08T20:00:00Z").isActive, true);
});

test("P11 the reference falls back to last_seen_at, then to today", () => {
  assert.equal(referenceDateFor({ last_seen_at: "2026-11-05T00:00:00Z" }, { capturedAt: "2026-11-01T00:00:00Z" }), "2026-11-01");
  assert.equal(referenceDateFor({ last_seen_at: "2026-11-05T00:00:00Z" }, null), "2026-11-05");
  assert.equal(referenceDateFor({}, null), sriLankaDateKey(new Date()));
});

test("P11 the historical sort date prefers last shown, then end, then first shown", () => {
  assert.equal(statusSortDate({ last_shown: "2026-09-22", end_date: "2026-10-01" }), "2026-09-22");
  assert.equal(statusSortDate({ end_date: "2026-10-01", first_shown: "2026-08-01" }), "2026-10-01");
  assert.equal(statusSortDate({ first_shown: "2026-08-01" }), "2026-08-01");
});

test("P11 the Google badge says today when the date is the reference", () => {
  assert.equal(googleLastShownLabel("2026-11-09", REF), "Shown today");
  assert.equal(googleLastShownLabel("2026-09-22", REF), "Last shown 22 Sep 2026");
  assert.equal(googleLastShownLabel(null, REF), "Last shown date unknown");
});

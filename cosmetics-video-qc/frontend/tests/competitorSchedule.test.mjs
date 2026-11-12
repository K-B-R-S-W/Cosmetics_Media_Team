import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  DEFAULT_SCHEDULE_VALUE,
  buildDueRun,
  isCronAuthorized,
  normalizeScheduleValue,
  scheduleStatus,
  scheduleValueAfterRun,
  scheduleValueAfterSave,
  sriLankaDateKey,
  sriLankaParts,
} from "../src/lib/competitorSchedule.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const NOW = Date.parse("2026-11-15T03:00:00Z");       // Sunday 08:30 Sri Lanka
const NEXT_SUNDAY = Date.parse("2026-11-22T03:00:00Z");
const TUESDAY = Date.parse("2026-11-17T03:00:00Z");
const LAST_SUNDAY = Date.parse("2026-11-08T03:00:00Z");

function saved(overrides = {}) {
  return {
    enabled: true,
    weekday: 0,
    scan_organic: true,
    scan_ads: false,
    days: 7,
    last_enqueued_at: null,
    last_ads_enqueued_at: null,
    ...overrides,
  };
}

test("no saved schedule means manual only and never enqueues", () => {
  assert.equal(normalizeScheduleValue(null).enabled, false);
  assert.equal(scheduleStatus(null).text, "Manual only");
  assert.equal(buildDueRun(null, NOW), null);
});

test("enabled=false never enqueues", () => {
  assert.equal(buildDueRun(saved({ enabled: false }), NOW), null);
});

test("the old weekday/hour environment variables cannot enable a missing row", () => {
  const previousWeekday = process.env.COMPETITOR_SCHEDULE_WEEKDAY;
  const previousHour = process.env.COMPETITOR_SCHEDULE_HOUR;
  process.env.COMPETITOR_SCHEDULE_WEEKDAY = "0";
  process.env.COMPETITOR_SCHEDULE_HOUR = "3";
  try {
    assert.equal(buildDueRun(null, NOW), null);
    assert.equal(normalizeScheduleValue(null).enabled, false);
  } finally {
    if (previousWeekday === undefined) delete process.env.COMPETITOR_SCHEDULE_WEEKDAY;
    else process.env.COMPETITOR_SCHEDULE_WEEKDAY = previousWeekday;
    if (previousHour === undefined) delete process.env.COMPETITOR_SCHEDULE_HOUR;
    else process.env.COMPETITOR_SCHEDULE_HOUR = previousHour;
  }
});

test("saving on a non-weekday does not fire at the next daily check", () => {
  const value = scheduleValueAfterSave({ enabled: true, weekday: 0, now: TUESDAY });
  assert.equal(buildDueRun(value, TUESDAY), null); // still Tuesday
  const due = buildDueRun(value, NEXT_SUNDAY);
  assert.equal(due.runType, "competitor_posts");
});

test("saving on the weekday does not fire the same day", () => {
  const value = scheduleValueAfterSave({ enabled: true, weekday: 0, now: NOW });
  assert.equal(buildDueRun(value, NOW), null);
  assert.equal(buildDueRun(value, NEXT_SUNDAY).runType, "competitor_posts");
});

test("the next real slot enqueues exactly once", () => {
  const value = saved({ last_enqueued_at: new Date(LAST_SUNDAY).toISOString() });
  const due = buildDueRun(value, NOW);
  assert.equal(due.runType, "competitor_posts");
  assert.equal(due.includePosts, true);
  const after = scheduleValueAfterRun(value, due, NOW);
  assert.equal(buildDueRun(after, NOW), null);
  assert.equal(buildDueRun(after, NEXT_SUNDAY).runType, "competitor_posts");
});

test("ads only runs ads and marks only the ads slot", () => {
  const value = saved({ scan_organic: false, scan_ads: true });
  const due = buildDueRun(value, NOW);
  assert.equal(due.runType, "competitor_ads");
  assert.equal(due.includePosts, false);
  assert.equal(due.markOrganic, false);
  assert.equal(due.markAds, true);
  const after = scheduleValueAfterRun(value, due, NOW);
  assert.equal(after.last_enqueued_at, null);
  assert.equal(after.last_ads_enqueued_at, new Date(NOW).toISOString());
});

test("organic and ads due together share one ads run", () => {
  const value = saved({ scan_organic: true, scan_ads: true });
  const due = buildDueRun(value, NOW);
  assert.equal(due.runType, "competitor_ads");
  assert.equal(due.includePosts, true);
  assert.equal(due.markOrganic, true);
  assert.equal(due.markAds, true);
  const after = scheduleValueAfterRun(value, due, NOW);
  assert.equal(after.last_enqueued_at, new Date(NOW).toISOString());
  assert.equal(after.last_ads_enqueued_at, new Date(NOW).toISOString());
});

test("ads due after organic already ran does not rescan posts", () => {
  const value = saved({
    scan_organic: true,
    scan_ads: true,
    last_enqueued_at: new Date(NOW).toISOString(),
    last_ads_enqueued_at: null,
  });
  const due = buildDueRun(value, NOW);
  assert.equal(due.runType, "competitor_ads");
  assert.equal(due.includePosts, false);
  assert.equal(due.markOrganic, false);
  assert.equal(due.markAds, true);
});

test("the status copy names the next weekday and last queue time", () => {
  const value = saved({ last_enqueued_at: new Date(NOW).toISOString() });
  const status = scheduleStatus(value);
  assert.equal(status.text, "Next scan: Sunday, early morning (Sri Lanka time)");
  assert.match(status.lastQueuedText, /^Last queued: .*Sri Lanka time\)$/);
  assert.equal(scheduleStatus({ ...value, enabled: false }).text, "Manual only");
  assert.equal(scheduleStatus({ ...value, enabled: false }).lastQueuedText, null);
});

test("Sri Lanka time is a fixed +05:30, including around midnight", () => {
  assert.deepEqual(sriLankaParts(Date.parse("2026-11-15T18:29:00Z")), {
    dateKey: "2026-11-15", weekday: 0, hour: 23, minute: 59,
  });
  assert.equal(sriLankaDateKey("2026-11-15T18:30:00Z"), "2026-11-16");
  assert.equal(sriLankaParts(Date.parse("2026-11-15T18:30:00Z")).weekday, 1);
});

test("the cron header check is exact and fails closed", () => {
  assert.equal(isCronAuthorized("Bearer secret-value", "secret-value"), true);
  assert.equal(isCronAuthorized("Bearer wrong", "secret-value"), false);
  assert.equal(isCronAuthorized("secret-value", "secret-value"), false);
  assert.equal(isCronAuthorized("Bearer ", ""), false);
  assert.equal(isCronAuthorized(null, "secret-value"), false);
});

test("the defaults match the product contract", () => {
  assert.equal(DEFAULT_SCHEDULE_VALUE.enabled, false);
  assert.equal(DEFAULT_SCHEDULE_VALUE.scan_organic, true);
  assert.equal(DEFAULT_SCHEDULE_VALUE.scan_ads, false);
  assert.equal(DEFAULT_SCHEDULE_VALUE.days, 7);
});

test("the competitors API reads the settings row, not backend/.env", () => {
  const route = fs.readFileSync(
    path.join(HERE, "..", "src", "app", "api", "competitors", "route.js"),
    "utf8",
  );
  assert.match(route, /readCompetitorSchedule/);
  assert.doesNotMatch(route, /realSchedule|COMPETITOR_SCHEDULE_WEEKDAY|COMPETITOR_SCHEDULE_HOUR/);
});

test("the schedule route stamps both slots when enabling", () => {
  const route = fs.readFileSync(
    path.join(HERE, "..", "src", "app", "api", "competitors", "schedule", "route.js"),
    "utf8",
  );
  assert.match(route, /scheduleValueAfterSave/);
  assert.match(route, /writeCompetitorSchedule/);
  assert.doesNotMatch(route, /COMPETITOR_SCHEDULE_WEEKDAY|COMPETITOR_SCHEDULE_HOUR/);
});

test("vercel.json has exactly one daily competitor cron", () => {
  const config = JSON.parse(fs.readFileSync(path.join(HERE, "..", "vercel.json"), "utf8"));
  assert.equal(config.crons.length, 1);
  assert.equal(config.crons[0].path, "/api/cron/competitor-scan");
  assert.equal(config.crons[0].schedule, "0 20 * * *");
});

test("the cron route and the backend tick have no weekday/hour env fallback", () => {
  const route = fs.readFileSync(
    path.join(HERE, "..", "src", "app", "api", "cron", "competitor-scan", "route.js"),
    "utf8",
  );
  assert.match(route, /CRON_SECRET/);
  assert.match(route, /isCronAuthorized/);
  assert.match(route, /\.in\("status", \["queued", "running"\]\)/);
  assert.doesNotMatch(route, /COMPETITOR_SCHEDULE_WEEKDAY|COMPETITOR_SCHEDULE_HOUR/);
  const tick = fs.readFileSync(
    path.join(HERE, "..", "..", "backend", "competitors", "schedule_tick.py"),
    "utf8",
  );
  assert.doesNotMatch(tick, /COMPETITOR_SCHEDULE_WEEKDAY|COMPETITOR_SCHEDULE_HOUR/);
  assert.doesNotMatch(tick, /_schedule_from_env/);
});

/**
 * RUN 11 / F-17, F-18, F-19: configuration tells the truth.
 *
 * F-17: variables the code really reads must be in the example files, with their
 *       real defaults; variables nothing reads must not be advertised.
 * F-18: one scheduler hour, and the UI names the REAL local time (the Vercel cron
 *       "0 20 * * *" UTC fires at 01:30 Sri Lanka, not "early morning").
 * F-19: the on-demand flag is ON_DEMAND_WORKER (server-only), with the old
 *       NEXT_PUBLIC_ form kept as a documented fallback.
 */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const read = (relative) => fs.readFileSync(new URL(`../${relative}`, import.meta.url), "utf8");

const BACKEND_ENV = read("../backend/.env.example");
const FRONTEND_ENV = read(".env.example");

// ---------------------------------------------------------------------------
// F-17
// ---------------------------------------------------------------------------
test("backend/.env.example documents GEMINI_VIDEO_FPS with no default", () => {
  assert.match(BACKEND_ENV, /^GEMINI_VIDEO_FPS=$/m);
});

test("backend/.env.example documents the competitor check hard timeout", () => {
  assert.match(BACKEND_ENV, /^WORKER_COMPETITOR_CHECK_HARD_TIMEOUT_SEC=3600$/m);
});

test("frontend/.env.example documents the wake lock and the daily budget", () => {
  assert.match(FRONTEND_ENV, /^WORKER_WAKE_LOCK_FILE=$/m);
  assert.match(FRONTEND_ENV, /^DAILY_BUDGET_USD=5$/m);
});

test("f-17: the code defaults match what the example claims", async () => {
  const { onDemandWorkerActive } = await import("../src/lib/onDemandWorker.js");
  // DAILY_BUDGET_USD default 5 is asserted by costSummary.test.mjs; here we pin that
  // the documented 5 is the one lib/costSummary.js uses.
  const { DEFAULT_DAILY_BUDGET_USD } = await import("../src/lib/costSummary.js");
  assert.equal(DEFAULT_DAILY_BUDGET_USD, 5);
  assert.equal(typeof onDemandWorkerActive, "function");
});

// ---------------------------------------------------------------------------
// F-18
// ---------------------------------------------------------------------------
test("the schedule copy names the real local time once, from one constant", async () => {
  const schedule = await import("../src/lib/competitorSchedule.js");
  assert.equal(schedule.CRON_UTC_EXPRESSION, "0 20 * * *");
  assert.equal(schedule.CRON_LOCAL_TIME_LABEL, "01:30");
  const status = schedule.scheduleStatus({ enabled: true, weekday: 0 });
  assert.match(status.text, /01:30/);
  assert.match(status.text, /Sri Lanka/);
  assert.doesNotMatch(status.text, /early morning/);
});

test("the vercel cron expression and the code constant agree", async () => {
  const schedule = await import("../src/lib/competitorSchedule.js");
  const vercel = JSON.parse(read("vercel.json"));
  const entry = vercel.crons.find((row) => row.path === "/api/cron/competitor-scan");
  assert.ok(entry, "the competitor cron must exist");
  assert.equal(entry.schedule, schedule.CRON_UTC_EXPRESSION);
});

test("the backend scheduler default and the example agree", () => {
  const scheduler = read("../backend/competitors/scheduler.py");
  // RUN 15 / F2-11: the read goes through env_int(), so a blank value falls back to
  // the documented default instead of raising at import. Both forms are accepted here
  // so the parity assertion survives the helper change.
  const codeDefault = scheduler.match(
    /COMPETITOR_SCHEDULE_HOUR\s*=\s*(?:env_int\("COMPETITOR_SCHEDULE_HOUR",\s*(\d+)|int\(os\.getenv\("COMPETITOR_SCHEDULE_HOUR",\s*"(\d+)"\)\))/,
  );
  assert.ok(codeDefault, "scheduler.py must declare a default hour");
  const documented = BACKEND_ENV.match(/^COMPETITOR_SCHEDULE_HOUR=(\d+)$/m);
  assert.ok(documented, "the example must document the hour");
  assert.equal(documented[1], codeDefault[1] || codeDefault[2], "example and code must agree");
});

// ---------------------------------------------------------------------------
// F-19
// ---------------------------------------------------------------------------
test("ON_DEMAND_WORKER wins over the legacy NEXT_PUBLIC_ name", async () => {
  const { legacyOnDemandFlag } = await import("../src/lib/onDemandWorker.js");
  assert.equal(legacyOnDemandFlag({ ON_DEMAND_WORKER: "on", NEXT_PUBLIC_ON_DEMAND_WORKER: "off" }), "on");
  assert.equal(legacyOnDemandFlag({ ON_DEMAND_WORKER: "off", NEXT_PUBLIC_ON_DEMAND_WORKER: "on" }), "off");
});

test("the legacy name still works when the new one is unset", async () => {
  const { legacyOnDemandFlag } = await import("../src/lib/onDemandWorker.js");
  assert.equal(legacyOnDemandFlag({ NEXT_PUBLIC_ON_DEMAND_WORKER: "on" }), "on");
  assert.equal(legacyOnDemandFlag({}), undefined);
});

test("the provider switch still prefers ON_DEMAND_WAKE over both flags", async () => {
  const { onDemandWakeProvider } = await import("../src/lib/onDemandWorker.js");
  assert.equal(onDemandWakeProvider({ ON_DEMAND_WAKE: "fly", ON_DEMAND_WORKER: "on" }), "fly");
  assert.equal(onDemandWakeProvider({ ON_DEMAND_WAKE: "", ON_DEMAND_WORKER: "on" }), "local");
  assert.equal(onDemandWakeProvider({ ON_DEMAND_WAKE: "", NEXT_PUBLIC_ON_DEMAND_WORKER: "on" }), "local");
  assert.equal(onDemandWakeProvider({}), "off");
});

test("frontend/.env.example documents both names", () => {
  assert.match(FRONTEND_ENV, /^ON_DEMAND_WORKER=off$/m);
  assert.match(FRONTEND_ENV, /^NEXT_PUBLIC_ON_DEMAND_WORKER=off$/m);
});

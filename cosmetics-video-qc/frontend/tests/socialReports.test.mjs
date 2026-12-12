import test from "node:test";
import assert from "node:assert/strict";

import {
  colomboDayOf,
  colomboMonthOf,
  cronReportMonth,
  isRequestableMonth,
  isValidReportMonth,
  lastFullMonth,
  previousReportMonth,
  reportMonthLabel,
  reportMonthOptions,
  socialReportDownloadName,
  toReportView,
} from "../src/lib/socialReports.js";
import { enqueueMonthlyReport } from "../src/lib/socialReportCron.js";

const at = (iso) => Date.parse(iso);

test("month validation accepts only YYYY-MM", () => {
  for (const ok of ["2026-01", "2026-12", "1999-06"]) assert.equal(isValidReportMonth(ok), true, ok);
  for (const bad of ["2026-13", "2026-00", "26-11", "2026-1", "2026-11-01", "", null, undefined, 202611]) {
    assert.equal(isValidReportMonth(bad), false, String(bad));
  }
});

test("labels and previous month cross the year boundary", () => {
  assert.equal(reportMonthLabel("2026-11"), "November 2026");
  assert.equal(reportMonthLabel("nope"), "--");
  assert.equal(previousReportMonth("2026-01"), "2025-12");
  assert.equal(previousReportMonth("2026-12"), "2026-11");
  assert.equal(previousReportMonth("x"), null);
});

test("the month follows Sri Lanka time, not UTC", () => {
  // 30 Nov 20:00 UTC is already 1 Dec in Sri Lanka (UTC+5:30).
  assert.equal(colomboMonthOf(at("2026-11-30T20:00:00Z")), "2026-12");
  assert.equal(colomboMonthOf(at("2026-11-30T17:00:00Z")), "2026-11");
  assert.equal(colomboDayOf(at("2026-11-30T20:00:00Z")), 1);
});

test("the default report month is the last full month", () => {
  assert.equal(lastFullMonth(at("2026-12-12T10:00:00Z")), "2026-11");
  assert.equal(lastFullMonth(at("2027-01-01T00:00:00Z")), "2026-12");
});

test("the picker lists the current month first, newest to oldest, 12 long", () => {
  const options = reportMonthOptions(at("2026-12-12T10:00:00Z"));
  assert.equal(options.length, 12);
  assert.equal(options[0], "2026-12");
  assert.equal(options[11], "2026-01");
  assert.deepEqual([...options].sort().reverse(), options);
});

test("a future month cannot be requested", () => {
  const now = at("2026-12-12T10:00:00Z");
  assert.equal(isRequestableMonth("2026-12", now), true);
  assert.equal(isRequestableMonth("2026-11", now), true);
  assert.equal(isRequestableMonth("2027-01", now), false);
  assert.equal(isRequestableMonth("garbage", now), false);
});

test("download name is derived from the month only", () => {
  assert.equal(socialReportDownloadName("2026-11"), "social-report-2026-11.pdf");
  assert.equal(socialReportDownloadName("../../etc"), "social-report.pdf");
});

test("the browser view never carries the storage key", () => {
  const view = toReportView({ id: "1", month: "2026-11", status: "completed", pdf_key: "social-reports/1.pdf", created_at: "x" });
  assert.equal(view.hasPdf, true);
  assert.equal("pdf_key" in view, false);
  assert.equal(JSON.stringify(view).includes("social-reports/"), false);
  const failed = toReportView({ id: "2", month: "2026-11", status: "failed", error_message: "boom", created_at: "x" });
  assert.equal(failed.error, "boom");
  assert.equal(failed.hasPdf, false);
  assert.equal(toReportView({ id: "3", month: "2026-11", status: "queued", pdf_key: "k", created_at: "x" }).hasPdf, false);
});

test("the cron only builds on the 1st, and only for the month that just ended", () => {
  // 1 Dec 01:30 Colombo = 30 Nov 20:00 UTC -> builds November.
  assert.equal(cronReportMonth(at("2026-11-30T20:00:00Z")), "2026-11");
  // 12 Dec: nothing.
  assert.equal(cronReportMonth(at("2026-12-12T20:00:00Z")), null);
  // 1 Jan -> December of the previous year.
  assert.equal(cronReportMonth(at("2026-12-31T20:00:00Z")), "2026-12");
});

function fakeSupabase({ existing = [], tableError = null, insertError = null } = {}) {
  const calls = { inserts: [] };
  return {
    calls,
    from() {
      const query = {
        select() { return query; },
        eq() { return query; },
        in() { return query; },
        limit() { return Promise.resolve({ data: existing, error: tableError }); },
        insert(row) { calls.inserts.push(row); return Promise.resolve({ error: insertError }); },
      };
      return query;
    },
  };
}

test("the monthly enqueue does nothing off the 1st", async () => {
  const supabase = fakeSupabase();
  const result = await enqueueMonthlyReport({ supabase, now: at("2026-12-12T20:00:00Z") });
  assert.equal(result.enqueued, false);
  assert.equal(supabase.calls.inserts.length, 0);
});

test("the monthly enqueue queues last month once and wakes the worker", async () => {
  const supabase = fakeSupabase();
  let woke = 0;
  const result = await enqueueMonthlyReport({ supabase, now: at("2026-11-30T20:00:00Z"), wake: async () => { woke += 1; return { started: true }; } });
  assert.equal(result.enqueued, true);
  assert.equal(result.month, "2026-11");
  assert.equal(supabase.calls.inserts.length, 1);
  assert.equal(supabase.calls.inserts[0].requested_by, "cron");
  assert.equal(woke, 1);
});

test("the monthly enqueue skips a month that already has a report and never throws", async () => {
  const already = await enqueueMonthlyReport({ supabase: fakeSupabase({ existing: [{ id: "x", status: "completed" }] }), now: at("2026-11-30T20:00:00Z") });
  assert.equal(already.enqueued, false);
  assert.match(already.reason, /already completed/);
  const missing = await enqueueMonthlyReport({ supabase: fakeSupabase({ tableError: { message: "no table" } }), now: at("2026-11-30T20:00:00Z") });
  assert.equal(missing.enqueued, false);
  const broken = await enqueueMonthlyReport({ supabase: { from() { throw new Error("boom"); } }, now: at("2026-11-30T20:00:00Z") });
  assert.equal(broken.enqueued, false);
});

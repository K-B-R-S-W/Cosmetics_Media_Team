import test from "node:test";
import assert from "node:assert/strict";

import { dailyBudgetUsd, summarizeCosts, DEFAULT_DAILY_BUDGET_USD } from "../src/lib/costSummary.js";

const NOW = new Date(2026, 10, 3, 12, 0); // 2026-11-03 12:00 local

const USAGE = [
  { job_id: "job-a", estimated_cost_usd: 0.0357, timestamp: new Date(2026, 10, 3, 9, 0).toISOString(), model: "gemini-4-argon" },
  { job_id: "job-a", estimated_cost_usd: 0.0143, timestamp: new Date(2026, 10, 3, 9, 5).toISOString(), model: "gemini-3.1-pro-preview" },
  { job_id: "job-b", estimated_cost_usd: 0.2, timestamp: new Date(2026, 10, 1, 9, 0).toISOString(), model: "gemini-3.1-pro-preview" },
  { job_id: "job-c", estimated_cost_usd: 9.5, timestamp: new Date(2026, 9, 20, 9, 0).toISOString(), model: "gemini-3.1-pro-preview" },
];

const JOBS = [
  { id: "job-a", video_id: "video-a" },
  { id: "job-b", video_id: "video-b" },
  { id: "job-c", video_id: "video-c" },
];

const VIDEOS = [
  { id: "video-a", filename: "blur heavy.mp4" },
  { id: "video-b", filename: "jade_roller.mp4" },
  { id: "video-c", filename: "old.mp4" },
];

test("dailyBudgetUsd reads DAILY_BUDGET_USD and falls back to the P2.1 default", () => {
  assert.equal(dailyBudgetUsd({ DAILY_BUDGET_USD: "2.5" }), 2.5);
  assert.equal(dailyBudgetUsd({ DAILY_BUDGET_USD: "" }), DEFAULT_DAILY_BUDGET_USD);
  assert.equal(dailyBudgetUsd({ DAILY_BUDGET_USD: "abc" }), DEFAULT_DAILY_BUDGET_USD);
  assert.equal(dailyBudgetUsd({}), DEFAULT_DAILY_BUDGET_USD);
});

test("summarizeCosts totals today, this month, and per video", () => {
  const summary = summarizeCosts({
    usageRows: USAGE,
    jobRows: JOBS,
    videoRows: VIDEOS,
    dailyBudgetUsd: 5,
    now: NOW,
  });

  // job-a: 0.0357 + 0.0143 today
  assert.equal(summary.todayTotalUsd, 0.05);
  // this month: job-a + job-b (job-c is October and must not count)
  assert.equal(summary.monthTotalUsd, 0.25);
  assert.equal(summary.dailyBudgetUsd, 5);
  assert.equal(summary.budgetReached, false);
  assert.equal(summary.today, "2026-11-03");
  assert.equal(summary.month, "2026-11");

  // perVideo covers every usage row it is given (the route only loads this month),
  // sorted by cost so the most expensive video is first.
  const first = summary.perVideo[0];
  assert.equal(first.jobId, "job-c");
  assert.equal(first.filename, "old.mp4");
  assert.equal(first.costUsd, 9.5);

  const second = summary.perVideo[1];
  assert.equal(second.jobId, "job-b");
  assert.equal(second.filename, "jade_roller.mp4");
  assert.equal(second.costUsd, 0.2);

  const third = summary.perVideo[2];
  assert.equal(third.jobId, "job-a");
  assert.equal(third.videoId, "video-a");
  assert.equal(third.filename, "blur heavy.mp4");
  assert.equal(third.costUsd, 0.05);
  assert.equal(third.calls, 2);
  assert.deepEqual(third.models, ["gemini-3.1-pro-preview", "gemini-4-argon"]);
});

test("summarizeCosts reports the budget-reached state at the P2.1 block", () => {
  const summary = summarizeCosts({
    usageRows: [
      { job_id: "job-a", estimated_cost_usd: 5, timestamp: new Date(2026, 10, 3, 9, 0).toISOString() },
    ],
    jobRows: JOBS,
    videoRows: VIDEOS,
    dailyBudgetUsd: 5,
    now: NOW,
  });
  assert.equal(summary.todayTotalUsd, 5);
  assert.equal(summary.budgetReached, true);
  assert.equal(summary.remainingUsd, 0);
});

test("summarizeCosts handles an empty ledger without inventing numbers", () => {
  const summary = summarizeCosts({ usageRows: [], jobRows: [], videoRows: [], now: NOW });
  assert.equal(summary.todayTotalUsd, 0);
  assert.equal(summary.monthTotalUsd, 0);
  assert.equal(summary.budgetReached, false);
  assert.deepEqual(summary.perVideo, []);
  assert.equal(summary.dailyBudgetUsd, DEFAULT_DAILY_BUDGET_USD);
});

test("a usage row with no job is listed as unattributed", () => {
  const summary = summarizeCosts({
    usageRows: [{ job_id: null, estimated_cost_usd: 0.01, timestamp: new Date(2026, 10, 3, 8, 0).toISOString() }],
    now: NOW,
  });
  assert.equal(summary.perVideo[0].jobId, "unattributed");
  assert.equal(summary.perVideo[0].filename, "unattributed");
  assert.equal(summary.todayTotalUsd, 0.01);
});

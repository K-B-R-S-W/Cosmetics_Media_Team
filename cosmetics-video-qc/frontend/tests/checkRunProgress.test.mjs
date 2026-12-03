import assert from "node:assert/strict";
import test from "node:test";

import {
  CHECK_CAPTURE_CEILING,
  CHECK_DONE_PERCENT,
  attachReportsToCheckRuns,
  checkButtonState,
  checkRunOutcomeModel,
  checkRunProgressModel,
  checkRunProgressPercent,
  extractCheckStepLines,
  formatCheckDetailsAsText,
  formatReportFromLabel,
  isRecentCheckRun,
} from "../src/lib/checkRunProgress.js";
import { checkRunBlocksCooldown, checkRunStatusMessage, checkStatusLabel } from "../src/lib/competitorCheck.js";
import { stopCheckRunHandler } from "../src/lib/checkRunStop.js";

test("checkRunProgressPercent enforces 90% cap, unknown total indeterminate, and monotonicity", () => {
  assert.equal(checkRunProgressPercent("queued"), null);
  assert.equal(checkRunProgressPercent("starting"), null);
  assert.equal(checkRunProgressPercent("capturing", { checked: 3, total: null }), null);
  assert.equal(checkRunProgressPercent("capturing", { checked: 3, total: 0 }), null);
  assert.equal(checkRunProgressPercent("capturing", { checked: 0, total: 13 }), 0);
  assert.equal(checkRunProgressPercent("capturing", { checked: 7, total: 13 }), 48);
  assert.equal(checkRunProgressPercent("capturing", { checked: 13, total: 13 }), CHECK_CAPTURE_CEILING);
  assert.equal(checkRunProgressPercent("capturing", { checked: 20, total: 13 }), CHECK_CAPTURE_CEILING);
  assert.equal(checkRunProgressPercent("building"), CHECK_CAPTURE_CEILING);
  assert.equal(checkRunProgressPercent("done"), CHECK_DONE_PERCENT);

  // Monotonic: never goes backwards between polls.
  assert.equal(checkRunProgressPercent("capturing", { checked: 4, total: 13 }, 48), 48);
  assert.equal(checkRunProgressPercent("capturing", { checked: 9, total: 13 }, 48), 62);
  // Still capped at 90 before completed.
  assert.equal(checkRunProgressPercent("capturing", { checked: 13, total: 13 }, 95), CHECK_CAPTURE_CEILING);
});

test("checkRunProgressModel maps queued, capturing, building report, and unknown total honestly", () => {
  const queued = checkRunProgressModel({
    id: "r1",
    status: "queued",
    competitor_ids: ["a", "b", "c"],
    per_competitor_results: [],
  });
  assert.equal(queued.phase, "queued");
  assert.equal(queued.indeterminate, true);
  assert.equal(queued.percent, null);
  assert.equal(queued.countText, "Checked 0 of 3 competitors");

  const capturing = checkRunProgressModel({
    id: "r1",
    status: "running",
    competitor_ids: Array.from({ length: 13 }, (_, i) => `c${i}`),
    per_competitor_results: Array.from({ length: 7 }, (_, i) => ({
      name: `Brand ${i + 1}`,
      ads_kept: 2,
      snapshots: 4,
      errors: [],
    })),
  });
  assert.equal(capturing.phase, "capturing");
  assert.equal(capturing.percent, 48);
  assert.equal(capturing.indeterminate, false);
  assert.equal(capturing.countText, "Checked 7 of 13 competitors");
  assert.equal(capturing.rows.length, 7);

  const building = checkRunProgressModel({
    id: "r1",
    status: "running",
    competitor_ids: ["a", "b"],
    per_competitor_results: [
      { name: "Alpha", ads_kept: 1, snapshots: 2, errors: [] },
      { name: "Beta", ads_kept: 3, snapshots: 5, errors: [] },
    ],
  });
  assert.equal(building.phase, "building");
  assert.equal(building.percent, 90);
  assert.equal(building.title, "Building report");

  const unknownTotal = checkRunProgressModel({
    id: "r2",
    status: "running",
    competitor_ids: [],
    per_competitor_results: [{ name: "Alpha", ads_kept: 1, snapshots: 1, errors: [] }],
  });
  assert.equal(unknownTotal.phase, "capturing");
  assert.equal(unknownTotal.indeterminate, true);
  assert.equal(unknownTotal.percent, null);
  assert.equal(unknownTotal.countText, "Checked 1 competitor");
});

test("checkRunOutcomeModel covers clean, partial, failed, interrupted, refused and redaction", () => {
  const clean = checkRunOutcomeModel(
    {
      id: "r1",
      status: "completed",
      started_at: "2026-12-03T10:00:00Z",
      finished_at: "2026-12-03T10:02:15Z",
      cost_usd: 0.0442,
      competitor_ids: ["a", "b"],
      per_competitor_results: [
        { name: "Spa Ceylon", ads_kept: 4, snapshots: 8, errors: [], tiktok_ads: { lines: ["TikTok: 2 ads"] } },
        { name: "Janet", ads_kept: 2, snapshots: 3, errors: [], google_ads: { lines: ["Google: 1 ad"] } },
      ],
    },
    { reportId: "rep-1" },
  );
  assert.equal(clean.tone, "succeeded");
  assert.equal(clean.reportId, "rep-1");
  assert.match(clean.sentence, /Completed.*cost \$0\.0442/i);
  assert.deepEqual(clean.chips, ["6 ads kept", "11 snapshots", "Cost $0.0442", "2:15 elapsed"]);
  assert.deepEqual(clean.stepLines, ["TikTok: 2 ads", "Google: 1 ad"]);

  const partial = checkRunOutcomeModel({
    id: "r2",
    status: "completed",
    competitor_ids: ["a", "b", "c"],
    per_competitor_results: [
      { name: "Zeta", ads_kept: 2, snapshots: 2, errors: [] },
      { name: "Alpha", ads_kept: 0, snapshots: 0, errors: ["Bearer secret_tok https://apify.com/x"] },
      { name: "Beta", ads_kept: 1, snapshots: 1, errors: [] },
    ],
  });
  assert.equal(partial.tone, "partial");
  assert.equal(partial.sentence, "2 of 3 competitors checked, 1 failed.");
  assert.equal(partial.rows[0].name, "Alpha");
  assert.equal(partial.rows[0].state, "failed");
  assert.doesNotMatch(partial.rows[0].errors[0], /secret_tok|https?:\/\//);

  const failed = checkRunOutcomeModel({
    id: "r3",
    status: "failed",
    error_message: "API_KEY=secret123 https://apify.com/billing",
    per_competitor_results: [],
  });
  assert.equal(failed.tone, "failed");
  assert.doesNotMatch(failed.sentence, /secret123|https?:\/\//);
  assert.match(failed.rawError, /API_KEY=\[redacted\]/);
  assert.match(failed.rawError, /\[link\]/);

  const interrupted = checkRunOutcomeModel({
    id: "r4",
    status: "failed",
    error_message: "interrupted",
    per_competitor_results: [],
  });
  assert.equal(interrupted.tone, "cancelled");
  assert.equal(interrupted.sentence, "The check was interrupted.");

  const refused = checkRunOutcomeModel({
    id: "r5",
    status: "refused",
    per_competitor_results: [],
  });
  assert.equal(refused.tone, "cancelled");
  assert.equal(refused.sentence, "Refused (cooldown)");

  const text = formatCheckDetailsAsText(clean);
  assert.match(text, /Spa Ceylon: done/);
  assert.match(text, /TikTok: 2 ads/);
  assert.match(text, /Apify cost: \$0\.0442/);
  assert.deepEqual(extractCheckStepLines(null), []);
});

test("attachReportsToCheckRuns maps latest run, no report, and non-latest run reports", () => {
  const runs = [
    { id: "run-2", status: "completed", started_at: "2026-12-03T10:00:00Z", finished_at: "2026-12-03T10:02:00Z" },
    { id: "run-1", status: "completed", started_at: "2026-12-02T10:00:00Z", finished_at: "2026-12-02T10:02:00Z" },
  ];

  // Latest run has two reports -> picks newest by created_at.
  const withLatest = attachReportsToCheckRuns(runs, [
    { id: "rep-old", status: "ready", created_at: "2026-12-03T10:01:00Z", check_run_id: "run-2" },
    { id: "rep-new", status: "ready", created_at: "2026-12-03T10:02:00Z", check_run_id: "run-2" },
  ]);
  assert.equal(withLatest.runs[0].reportId, "rep-new");
  assert.equal(withLatest.runs[1].reportId, null);
  assert.equal(withLatest.latestReport.id, "rep-new");
  assert.equal(withLatest.latestReport.checkRunId, "run-2");

  // No reports at all -> null everywhere.
  const none = attachReportsToCheckRuns(runs, []);
  assert.equal(none.runs[0].reportId, null);
  assert.equal(none.latestReport, null);

  // Report exists only for a non-latest run (e.g. latest is still running).
  const runningRuns = [
    { id: "run-3", status: "running", started_at: "2026-12-03T11:00:00Z" },
    { id: "run-2", status: "completed", started_at: "2026-12-03T10:00:00Z", finished_at: "2026-12-03T10:02:00Z" },
  ];
  const nonLatest = attachReportsToCheckRuns(runningRuns, [
    { id: "rep-prev", status: "ready", created_at: "2026-12-03T10:02:00Z", check_run_id: "run-2" },
  ]);
  assert.equal(nonLatest.runs[0].reportId, null);
  assert.equal(nonLatest.runs[1].reportId, "rep-prev");
  assert.equal(nonLatest.latestReport.id, "rep-prev");
});

test("formatReportFromLabel formats Sri Lanka time and isRecentCheckRun enforces 24h cutoff", () => {
  assert.equal(formatReportFromLabel(null), null);
  assert.equal(formatReportFromLabel("not-a-date"), null);
  const label = formatReportFromLabel("2026-11-05T14:19:00Z");
  assert.equal(label, "from 5 Nov 2026, 19:49 (Sri Lanka time)");

  const now = Date.parse("2026-12-03T12:00:00Z");
  assert.equal(
    isRecentCheckRun({ status: "completed", finished_at: "2026-12-03T10:00:00Z" }, { now }),
    true,
  );
  assert.equal(
    isRecentCheckRun({ status: "completed", finished_at: "2026-12-02T11:59:00Z" }, { now }),
    false,
  );
  assert.equal(
    isRecentCheckRun({ status: "running", started_at: "2026-12-03T11:59:00Z" }, { now }),
    false,
  );
});

test("checkButtonState hides button during queued/starting/capturing, disables at building, enables at terminal", () => {
  assert.deepEqual(
    checkButtonState({ id: "r1", status: "queued", competitor_ids: ["a", "b"], per_competitor_results: [] }, { selectedCount: 2 }),
    { visible: false, disabled: true, title: null },
  );
  assert.deepEqual(
    checkButtonState({ id: "r1", status: "running", competitor_ids: [], per_competitor_results: [] }, { selectedCount: 2 }),
    { visible: false, disabled: true, title: null },
  );
  assert.deepEqual(
    checkButtonState(
      { id: "r1", status: "running", competitor_ids: ["a", "b"], per_competitor_results: [{ name: "A" }] },
      { selectedCount: 2 },
    ),
    { visible: false, disabled: true, title: null },
  );
  assert.deepEqual(
    checkButtonState(
      { id: "r1", status: "running", competitor_ids: ["a", "b"], per_competitor_results: [{ name: "A" }, { name: "B" }] },
      { selectedCount: 2 },
    ),
    { visible: true, disabled: true, title: "A check is still finishing" },
  );
  for (const terminal of ["completed", "failed", "refused", "cancelled"]) {
    assert.deepEqual(
      checkButtonState({ id: "r1", status: terminal }, { selectedCount: 2 }),
      { visible: true, disabled: false, title: undefined },
    );
  }
  assert.deepEqual(
    checkButtonState(null, { selectedCount: 0 }),
    { visible: true, disabled: true, title: "Pick at least one competitor" },
  );
});

test("cancelled status helpers, cooldown ignore, and outcome model have no View report action", () => {
  assert.equal(checkRunStatusMessage({ status: "cancelled" }), "The check was stopped.");
  assert.equal(checkStatusLabel({ status: "cancelled" }), "Stopped");
  assert.equal(
    checkRunBlocksCooldown({ status: "cancelled", started_at: new Date().toISOString() }),
    false,
  );

  const outcome = checkRunOutcomeModel(
    {
      id: "r-stop",
      status: "cancelled",
      started_at: "2026-12-03T10:00:00Z",
      finished_at: "2026-12-03T10:01:12Z",
      cost_usd: 0.018,
      competitor_ids: Array.from({ length: 17 }, (_, i) => `c${i}`),
      per_competitor_results: Array.from({ length: 7 }, (_, i) => ({
        name: `Brand ${i + 1}`,
        ads_kept: 1,
        snapshots: 2,
        errors: [],
      })),
    },
    { reportId: "should-be-ignored" },
  );
  assert.equal(outcome.tone, "cancelled");
  assert.equal(outcome.icon, "slash");
  assert.equal(outcome.title, "Check stopped");
  assert.equal(outcome.sentence, "7 of 17 competitors were captured before it stopped.");
  assert.equal(outcome.reportId, null);
  assert.deepEqual(outcome.chips, ["7 ads kept", "14 snapshots", "Cost $0.0180", "1:12 elapsed"]);
  assert.equal(outcome.hasDetails, true);
});

function makeFakeSupabase({ row = null, updateData = null, updateError = null } = {}) {
  return {
    from() {
      const chain = {
        _op: "select",
        select() { return this; },
        eq() { return this; },
        limit() { return Promise.resolve({ data: row ? [row] : [], error: null }); },
        update() {
          this._op = "update";
          return {
            eq() { return this; },
            select() {
              return Promise.resolve({
                data: updateError ? null : (updateData ?? (row ? [{ id: row.id, status: "cancelled" }] : [])),
                error: updateError,
              });
            },
          };
        },
      };
      return chain;
    },
  };
}

test("stopCheckRunHandler handles queued, running, terminal 409, and missing migration 056", async () => {
  const validId = "11111111-1111-4111-8111-111111111111";
  const user = { id: "u1" };

  const badId = await stopCheckRunHandler({ runId: "not-a-uuid", user, supabase: makeFakeSupabase() });
  assert.equal(badId.status, 400);

  const noUser = await stopCheckRunHandler({ runId: validId, user: null, supabase: makeFakeSupabase() });
  assert.equal(noUser.status, 401);

  const queued = await stopCheckRunHandler({
    runId: validId,
    user,
    supabase: makeFakeSupabase({ row: { id: validId, status: "queued" } }),
  });
  assert.equal(queued.status, 200);
  assert.equal(queued.body.status, "cancelled");

  const running = await stopCheckRunHandler({
    runId: validId,
    user,
    supabase: makeFakeSupabase({
      row: { id: validId, status: "running" },
      updateData: [{ id: validId, status: "running" }],
    }),
  });
  assert.equal(running.status, 200);
  assert.equal(running.body.cancelRequested, true);

  const terminal = await stopCheckRunHandler({
    runId: validId,
    user,
    supabase: makeFakeSupabase({ row: { id: validId, status: "completed" } }),
  });
  assert.equal(terminal.status, 409);

  const missingMig = await stopCheckRunHandler({
    runId: validId,
    user,
    supabase: makeFakeSupabase({
      row: { id: validId, status: "running" },
      updateError: { message: 'column "cancel_requested" of relation "competitor_check_runs" does not exist' },
    }),
  });
  assert.equal(missingMig.status, 503);
  assert.equal(missingMig.body.error, "Stop needs migration 056");
});

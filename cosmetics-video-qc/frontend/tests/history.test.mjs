import test from "node:test";
import assert from "node:assert/strict";

import {
  formatHistoryDate,
  mapHistoryPlatforms,
  mapHistoryRow,
  mapHistoryRows,
} from "../src/lib/historyList.js";

test("formatHistoryDate formats a timestamp and never invents one", () => {
  assert.equal(formatHistoryDate(null), "unknown");
  assert.equal(formatHistoryDate(""), "unknown");
  assert.equal(formatHistoryDate("not a date"), "unknown");
  const formatted = formatHistoryDate(new Date(2026, 10, 3, 9, 5));
  assert.equal(formatted, "2026-11-03 09:05");
});

test("mapHistoryRow carries date, filename, creator, status, must-fix count and platforms", () => {
  const row = {
    id: "report-1",
    job_id: "job-1",
    video_id: "video-1",
    platform: "tiktok",
    verdict: "NEEDS_FIXES",
    status: "degraded",
    must_fix_count: 3,
    pdf_key: "reports/video-1.pdf",
    created_at: "2026-11-03T10:03:00+00:00",
    videos: { filename: "blur heavy.mp4" },
    analysis_jobs: {
      created_by_email: "media@cosmetics.lk",
      target_platforms: ["TikTok", "Instagram"],
    },
  };

  const mapped = mapHistoryRow(row);
  assert.equal(mapped.filename, "blur heavy.mp4");
  assert.equal(mapped.createdByEmail, "media@cosmetics.lk");
  assert.equal(mapped.status, "degraded");
  assert.equal(mapped.mustFixCount, 3);
  assert.deepEqual(mapped.platforms, ["tiktok", "instagram"]);
  assert.equal(mapped.hasPdf, true);
  assert.equal(mapped.jobId, "job-1");
  assert.equal(mapped.date, formatHistoryDate(row.created_at));
  // P5 ISSUES fix: the row carries the shared verdict label/tone, not the raw value.
  assert.equal(mapped.verdict, "NEEDS_FIXES");
  assert.equal(mapped.verdictView.label, "Needs fixes");
  assert.equal(mapped.verdictView.tone, "fail");
});

test("mapHistoryRow shows an unknown or missing verdict as neutral", () => {
  assert.equal(mapHistoryRow({ id: "r", verdict: "STRATEGIC_REVIEW" }).verdictView.label, "Checks suggested");
  assert.equal(mapHistoryRow({ id: "r", verdict: "STRATEGIC_REVIEW" }).verdictView.tone, "warn");
  assert.equal(mapHistoryRow({ id: "r", verdict: "READY" }).verdictView.tone, "pass");

  const unknown = mapHistoryRow({ id: "r", verdict: "MAYBE_LATER" }).verdictView;
  assert.equal(unknown.label, "MAYBE_LATER");
  assert.equal(unknown.tone, "neutral");

  const missing = mapHistoryRow({ id: "r" }).verdictView;
  assert.equal(missing.label, "unknown");
  assert.equal(missing.tone, "neutral");
});

test("mapHistoryRow says unknown for missing pieces and false for a missing PDF", () => {
  const mapped = mapHistoryRow({ id: "report-2", job_id: "job-2", created_at: "2026-11-02T08:00:00Z" });
  assert.equal(mapped.filename, "unknown");
  assert.equal(mapped.createdByEmail, "unknown");
  assert.equal(mapped.status, "unknown");
  assert.equal(mapped.mustFixCount, 0);
  assert.equal(mapped.hasPdf, false);
  assert.deepEqual(mapped.platforms, []);
});

test("mapHistoryPlatforms falls back to the report platform", () => {
  assert.deepEqual(mapHistoryPlatforms({ platform: "Instagram" }), ["instagram"]);
  assert.deepEqual(mapHistoryPlatforms({ analysis_jobs: { target_platforms: "youtube" } }), ["youtube"]);
  assert.deepEqual(mapHistoryPlatforms({}), []);
});

test("mapHistoryRows drops junk rows instead of rendering blanks", () => {
  assert.deepEqual(mapHistoryRows(null), []);
  const rows = mapHistoryRows([null, "x", { id: "r1", must_fix_count: "2" }]);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].mustFixCount, 2);
});

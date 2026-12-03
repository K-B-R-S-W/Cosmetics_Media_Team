import assert from "node:assert/strict";
import test from "node:test";

import {
  CHECK_CAPTURE_CEILING,
  CHECK_DONE_PERCENT,
  checkRunOutcomeModel,
  checkRunProgressModel,
  checkRunProgressPercent,
  extractCheckStepLines,
  formatCheckDetailsAsText,
} from "../src/lib/checkRunProgress.js";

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

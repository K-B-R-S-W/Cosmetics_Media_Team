import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  ANALYZER_PLATFORMS,
  buildVerdictSummary,
  defaultForecastPlatform,
  normalizeReportPredictions,
} from "../src/app/analyzer/analyzerHelpers.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const read = (rel) => fs.readFileSync(path.join(HERE, "..", rel), "utf8");

test("ANALYZER_PLATFORMS contains only TikTok, Instagram, and Facebook (no YouTube)", () => {
  assert.deepEqual(
    ANALYZER_PLATFORMS.map((p) => p.id),
    ["tiktok", "instagram", "facebook"],
  );
});

test("buildVerdictSummary uses 'The checks that ran found no issues.' when clean", () => {
  assert.equal(
    buildVerdictSummary({ mustFixCount: 0, recommendedCount: 0, reportIsDegraded: false }),
    "The checks that ran found no issues.",
  );
});

test("normalizeReportPredictions handles multi-platform reports and older single-forecast reports", () => {
  const multi = normalizeReportPredictions({
    predictions: {
      tiktok: { id: "run-tt", platform: "tiktok", p50: 5000 },
      instagram: { id: "run-ig", platform: "instagram", p50: 3000 },
      facebook: { id: "run-fb", platform: "facebook", status: "insufficient_data", p50: null },
    },
  });
  assert.equal(multi.tiktok.id, "run-tt");
  assert.equal(multi.instagram.id, "run-ig");
  assert.equal(multi.facebook.status, "insufficient_data");
  assert.equal(defaultForecastPlatform({ predictions: multi }), "tiktok");

  const legacy = normalizeReportPredictions({
    prediction: { id: "run-old-ig", platform: "instagram_reels", p50: 4200 },
  });
  assert.equal(legacy.tiktok, null);
  assert.equal(legacy.instagram.id, "run-old-ig");
  assert.equal(legacy.facebook, null);
  assert.equal(defaultForecastPlatform({ prediction: { id: "run-old-ig", platform: "instagram_reels", p50: 4200 } }), "instagram");
});

test("Analyzer UI removes TARGET PLATFORMS chips, platform report tabs, and Facebook link panel", () => {
  const upload = read("src/app/analyzer/components/UploadAndStagePanel.jsx");
  assert.doesNotMatch(upload, /TARGET PLATFORMS/);
  assert.doesNotMatch(upload, /platforms-hint/);

  const page = read("src/app/analyzer/page.jsx");
  assert.doesNotMatch(page, /platform-report-tabs/);
  assert.doesNotMatch(page, /Select your target platforms/);
  assert.match(page, /\[platformPredictions\.tiktok, platformPredictions\.instagram\]/);

  const forecast = read("src/app/analyzer/components/ReportForecastCard.jsx");
  assert.match(forecast, /Expected 7-day views/);
  assert.match(forecast, /No automatic tracking yet/);
  assert.match(forecast, /No forecast for this older report/);
});

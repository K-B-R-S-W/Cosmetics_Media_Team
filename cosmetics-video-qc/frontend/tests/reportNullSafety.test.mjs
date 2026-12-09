import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const read = (rel) => fs.readFileSync(path.join(HERE, "..", rel), "utf8");

test("report route never invents confidence 85, noveltyScore 85, Cluster_01, benchmark p50/0, classification, or LOW noveltyRisk fallbacks", () => {
  const src = read("src/app/api/analyze/[jobId]/report/route.js");
  assert.doesNotMatch(src, /:\s*85\b/, "must not invent confidence: 85");
  assert.doesNotMatch(src, /\|\|\s*85\.0/, "must not invent noveltyScore 85.0 or clobber 0");
  assert.doesNotMatch(src, /Cluster_01/, "must not invent presenterCluster Cluster_01");
  assert.doesNotMatch(src, /benchmark_own\s*\?\?\s*prediction\.p50/, "must not substitute p50 for benchmarkOwn");
  assert.doesNotMatch(src, /benchmark_competitor\s*\?\?\s*prediction\.p50/, "must not substitute p50 for benchmarkCompetitor");
  assert.doesNotMatch(src, /\|\|\s*"product"/, "must not invent product contentType");
  assert.doesNotMatch(src, /\|\|\s*"skincare"/, "must not invent skincare productCategory");
  assert.doesNotMatch(src, /novelty_risk\s*\|\|\s*"LOW"/, "must not invent LOW noveltyRisk");
});

test("consumers safely guard null confidence and null MAPE without rendering null% or 0% MAPE", () => {
  const forecastCard = read("src/app/analyzer/components/ReportForecastCard.jsx");
  assert.match(forecastCard, /evaluateEstimateStrength/);
  assert.match(forecastCard, /formatCalibrationAdjustment/);
  assert.doesNotMatch(forecastCard, /Confidence Score:/);

  const whatIf = read("src/app/components/WhatIfSimulator.jsx");
  assert.match(whatIf, /evaluateEstimateStrength/);
  assert.doesNotMatch(whatIf, /baseline\.confidence != null/);

  const modal = read("src/app/components/DiagnosticBreakdownModal.jsx");
  assert.match(modal, /data\?\.overallMape != null/);
  assert.doesNotMatch(modal, /\.mape \?\? 0/);
  assert.doesNotMatch(modal, /\{ count: 0, mape: 0 \}/);
});

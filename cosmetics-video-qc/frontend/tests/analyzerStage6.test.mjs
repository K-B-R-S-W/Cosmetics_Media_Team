import test, { after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createElement } from "react";
import {
  setupDom,
  installFetchMock,
  assertNoUndefinedErrors,
  clearConsoleErrors,
} from "./support/dom.mjs";
import { replaceUtcBucketsWithSriLanka } from "../src/lib/timingBucket.js";
import {
  parsePredictionSummaryRows,
  proposedSlot,
  rewriteLegacyBenchmarkText,
} from "../src/lib/forecastNarrative.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const read = (rel) => fs.readFileSync(path.join(HERE, "..", rel), "utf8");

setupDom();
const { render, screen, fireEvent, waitFor, cleanup } = await import("@testing-library/react");
const AiFindersCard = (await import("../src/app/analyzer/components/AiFindersCard.jsx")).default;
const ReportFindingsSection = (await import("../src/app/analyzer/components/ReportFindingsSection.jsx")).default;
const ReportForecastCard = (await import("../src/app/analyzer/components/ReportForecastCard.jsx")).default;
const DiagnosticBreakdownModal = (await import("../src/app/components/DiagnosticBreakdownModal.jsx")).default;

beforeEach(() => {
  cleanup();
  clearConsoleErrors();
});
after(() => cleanup());

test("replaceUtcBucketsWithSriLanka converts old stored UTC sentences and avoids double conversion", () => {
  const oldSentence = "Not enough data: needs at least 5 posts in Wednesday 05:00-06:00; found 2.";
  const once = replaceUtcBucketsWithSriLanka(oldSentence);
  assert.equal(once, "Not enough data: needs at least 5 posts in Wed 10:30–11:30 (Sri Lanka time); found 2.");
  assert.equal(replaceUtcBucketsWithSriLanka(once), once);

  const rollover = replaceUtcBucketsWithSriLanka("Best window Wednesday 20:00-21:00.");
  assert.equal(rollover, "Best window Thu 01:30–02:30 (Sri Lanka time).");
});

test("rewriteLegacyBenchmarkText and parsePredictionSummaryRows format Competitor Benchmark and summary bullets plainly", () => {
  const legacy = [
    "**Prediction summary for Product content on Tiktok:**",
    "- **Expected views:** median 8,200 (range 5,000-14,500).",
    "- **Competitor Benchmark:** competitor posts average 4,000-12,000 views (category top: 95,000 views across 132 posts).",
    "- **Timing Fit:** Not enough data: needs at least 5 posts in Wednesday 05:00-06:00; found 2.",
    "- **QC signals:** 1 finding recorded; see the Issues section.",
  ].join("\n");

  const rewritten = rewriteLegacyBenchmarkText(legacy);
  assert.match(rewritten, /Typical competitor post: 4,000–12,000 views \(middle half of 132 posts\); best post: 95,000 views/);

  const parsed = parsePredictionSummaryRows(legacy);
  assert.equal(parsed.rows.length, 4);
  assert.equal(parsed.rows[0].label, "Expected views");
  assert.match(parsed.rows[1].value, /middle half of 132 posts/);
  assert.match(parsed.rows[2].value, /Wed 10:30–11:30 \(Sri Lanka time\)/);
  assert.doesNotMatch(parsed.rows[2].value, /Wednesday 05:00-06:00/);
});

test("proposedSlot converts legacy UTC bucket text inside note without double conversion", () => {
  const slot = proposedSlot({
    timingFit: {
      bucket: "Wednesday 05:00-06:00",
      sample_size: 7,
      avg_engagement_rate_in_bucket: 0.05,
      note: "Timing fit for Wednesday 05:00-06:00 based on 7 posts.",
    },
  });
  assert.equal(slot.available, true);
  assert.equal(slot.label, "Wed 10:30–11:30 (Sri Lanka time)");
  assert.match(slot.note, /Wed 10:30–11:30 \(Sri Lanka time\)/);
  assert.doesNotMatch(slot.note, /Wednesday 05:00-06:00/);
});

test("AiFindersCard omits On/Off text while keeping toggle, subtitle, and aria-checked", () => {
  render(createElement(AiFindersCard, {
    aiFindersState: "on",
    aiFindersLoading: false,
    aiFindersSaving: false,
    aiFindersError: null,
    showAiFindersConfirm: false,
    onToggle: () => {},
  }));
  assert.equal(screen.queryByTestId("ai-finders-state"), null);
  assert.ok(screen.getByText(/Team-wide · applies to new analyses only/));
  const toggle = screen.getByTestId("ai-finders-toggle");
  assert.equal(toggle.getAttribute("aria-checked"), "true");
  assert.equal(toggle.getAttribute("aria-label"), "AI review finders");
  assertNoUndefinedErrors();
});

test("ReportFindingsSection renders summary strip, worst-first order, and 4-step rating meter", () => {
  const reportData = {
    findings: [],
    quality: {
      width: 1080,
      height: 1920,
      fps: 30,
      seconds: 1.4,
      metrics: [
        { id: "m1", label: "Exposure", value: "0.52", unit: "luma", rating: "excellent", detail: "Balanced brightness." },
        { id: "m2", label: "Bitrate", value: "0.0283", unit: "bppf", rating: "poor", detail: "Heavy compression artifacts." },
        { id: "m3", label: "Sharpness", value: "120", unit: "lap", rating: "fair", detail: "Slightly soft focus." },
        { id: "m4", label: "Audio", value: null, unit: "", rating: null, detail: "No audio track." },
      ],
    },
  };
  render(createElement(ReportFindingsSection, { reportData }));
  const summary = screen.getByTestId("technical-quality-summary");
  assert.ok(summary.textContent.includes("1 Poor"));
  assert.ok(summary.textContent.includes("1 Fair"));
  assert.ok(summary.textContent.includes("1 Excellent"));
  assert.ok(summary.textContent.includes("1 Not rated"));
  assert.equal(screen.queryByTestId("quality-summary-badge-good"), null);

  const cards = screen.getAllByTestId("quality-metric");
  assert.deepEqual(
    cards.map((c) => c.getAttribute("data-rating")),
    ["poor", "fair", "excellent", "not rated"],
  );
  const meters = screen.getAllByTestId("quality-metric-meter");
  assert.deepEqual(
    meters.map((m) => m.getAttribute("data-filled")),
    ["1", "2", "4", "0"],
  );
  assertNoUndefinedErrors();
});

test("DiagnosticBreakdownModal leads every tab with this video's value and shows one muted line with 0 linked posts", async () => {
  installFetchMock([
    ["/api/prediction/calibration", {
      json: { success: true, totalSamples: 0, overallMape: null, breakdown: { by_platform: {} } },
    }],
  ]);

  const prediction = {
    platform: "tiktok",
    contentType: "product",
    productCategory: "skincare",
    status: "ok",
    p25: 5000,
    p50: 8200,
    p75: 14500,
    selectedPool: "competitor",
    selectedPoolSize: 32,
    competitorMatchTier: "product_category+content_type",
    presenterSpreadMultiplier: 1.45,
    isNewPresenter: true,
    noveltyRisk: "MODERATE",
    timingScore: 1.08,
    timingFit: { bucket: "Wednesday 20:00-21:00" },
    calibrationFactor: 1.0,
  };

  render(createElement(DiagnosticBreakdownModal, {
    isOpen: true,
    onClose: () => {},
    prediction,
    platform: "tiktok",
  }));

  await waitFor(() => assert.ok(!screen.queryByText(/Loading past results/)));
  assert.ok(screen.getByTestId("modal-no-linked-posts").textContent.includes("No linked posts yet"));

  for (const tabId of ["presenter", "novelty", "format", "timing", "platform", "calibration"]) {
    fireEvent.click(screen.getByTestId(`diagnostics-tab-${tabId}`));
    assert.ok(screen.getByTestId("modal-tab-this-video"));
    assert.ok(screen.getByTestId("modal-tab-this-video-value").textContent.length > 0);
  }
  assertNoUndefinedErrors();
});

test("Unreal format slugs are removed from WhatIfSimulator and /api/what-if, and GrowthTracker uses Competitor data as of", () => {
  const whatIfRoute = read("src/app/api/what-if/route.js");
  const whatIfUi = read("src/app/components/WhatIfSimulator.jsx");
  for (const unreal of ["ugc_review", "transformation", "routine"]) {
    assert.doesNotMatch(whatIfRoute, new RegExp(unreal));
    assert.doesNotMatch(whatIfUi, new RegExp(unreal));
  }
  const growthSrc = read("src/app/components/GrowthTracker.jsx");
  assert.match(growthSrc, /Competitor data as of/);
  assert.doesNotMatch(growthSrc, /Last refreshed /);
});

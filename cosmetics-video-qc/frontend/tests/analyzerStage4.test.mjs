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
import {
  formatCalibrationAdjustment,
  formatForecastLockCopy,
  formatPlatformDisplayName,
  formatRepetitionRisk,
} from "../src/app/analyzer/analyzerHelpers.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const read = (rel) => fs.readFileSync(path.join(HERE, "..", rel), "utf8");

setupDom();
const { render, screen, fireEvent, waitFor, cleanup } = await import("@testing-library/react");
const ReportForecastCard = (await import("../src/app/analyzer/components/ReportForecastCard.jsx")).default;
const DiagnosticBreakdownModal = (await import("../src/app/components/DiagnosticBreakdownModal.jsx")).default;

beforeEach(() => {
  cleanup();
  clearConsoleErrors();
});
after(() => cleanup());

test("old jargon labels are removed from ReportForecastCard and DiagnosticBreakdownModal", () => {
  const card = read("src/app/analyzer/components/ReportForecastCard.jsx");
  assert.doesNotMatch(card, /ESTIMATED 7-DAY VIEWS/i);
  assert.doesNotMatch(card, /Confidence Score:/);
  assert.doesNotMatch(card, /Calibration Factor:/);
  assert.doesNotMatch(card, /View Accuracy Diagnostics/);
  assert.doesNotMatch(card, /Forecast Distribution Locked/);
  assert.doesNotMatch(card, /toFixed\(3\)x/);

  const modal = read("src/app/components/DiagnosticBreakdownModal.jsx");
  assert.doesNotMatch(modal, /Prediction Accuracy & 5-Way/);
  assert.match(modal, /How this forecast is calculated/);
  assert.match(modal, /Across all linked posts/);
});

test("Camera & Transition Timeline and What-If Assumptions collapse by default", () => {
  const pageSrc = read("src/app/analyzer/page.jsx");
  assert.match(pageSrc, /<details\s+data-testid="timeline-details"/);
  assert.doesNotMatch(pageSrc, /<details[^>]*data-testid="timeline-details"[^>]*\bopen\b/);

  const whatIfSrc = read("src/app/components/WhatIfSimulator.jsx");
  assert.match(whatIfSrc, /<details\s+data-testid="assumptions-group"/);
  assert.doesNotMatch(whatIfSrc, /<details[^>]*data-testid="assumptions-group"[^>]*\bopen\b/);
});

test("formatCalibrationAdjustment returns plain wording without raw x multipliers", () => {
  assert.deepEqual(formatCalibrationAdjustment(1.0), {
    label: "Not adjusted yet",
    detail: "Not adjusted yet (no linked posts)",
  });
  assert.equal(formatCalibrationAdjustment(1.12).label, "Adjusted up +12%");
  assert.equal(formatCalibrationAdjustment(0.85).label, "Adjusted down -15%");
  assert.equal(formatCalibrationAdjustment(null).label, "Not available");
  assert.equal(formatCalibrationAdjustment("bad").label, "Not available");
});

test("formatForecastLockCopy explains paused and unavailable states plainly", () => {
  assert.deepEqual(formatForecastLockCopy({ isLocked: true }), {
    badge: "Paused",
    heading: "Forecast paused until must-fix issues are resolved",
  });
  assert.deepEqual(formatForecastLockCopy({ classificationMissing: true }), {
    badge: "Unavailable",
    heading: "Video type needed to forecast",
  });
  assert.deepEqual(formatForecastLockCopy({ unavailable: true }), {
    badge: "Unavailable",
    heading: "Forecast unavailable",
  });
  assert.deepEqual(formatForecastLockCopy({ insufficient: true }), {
    badge: "Unavailable",
    heading: "Not enough data to forecast",
  });
  assert.deepEqual(formatForecastLockCopy({}), {
    badge: "Ready",
    heading: null,
  });
});

test("formatRepetitionRisk and formatPlatformDisplayName return plain labels", () => {
  assert.equal(formatRepetitionRisk("HIGH").label, "High");
  assert.equal(formatRepetitionRisk("MODERATE").label, "Moderate");
  assert.equal(formatRepetitionRisk("LOW").label, "Low");
  assert.equal(formatRepetitionRisk(null).label, "Not checked");

  assert.equal(formatPlatformDisplayName("tiktok"), "TikTok");
  assert.equal(formatPlatformDisplayName("instagram"), "Instagram");
  assert.equal(formatPlatformDisplayName("facebook"), "Facebook");
  assert.equal(formatPlatformDisplayName("youtube"), "YouTube");
});

test("ReportForecastCard renders plain-language forecast, older report, and locked report states", () => {
  const tiktokPred = {
    id: "run-tt",
    platform: "tiktok",
    status: "ok",
    p25: 5000,
    p50: 8200,
    p75: 14500,
    selectedPoolSize: 32,
    ownMatchTier: "product_category+content_type",
    selectedPool: "own",
    noveltyRisk: "LOW",
    calibrationFactor: 1.0,
    narrative: "Steady range for skincare product clips.",
    proposedTiming: { bestWindow: "Fri 18:00-21:00" },
  };
  const { rerender } = render(createElement(ReportForecastCard, {
    predictions: { tiktok: tiktokPred, instagram: null, facebook: null, youtube: null },
    selectedPlatform: "tiktok",
    onSelectPlatform: () => {},
    prediction: tiktokPred,
    classificationMissing: false,
    isLocked: false,
    forecastLocked: false,
    onOpenDiagnostics: () => {},
  }));

  assert.ok(screen.getByText("Likely range after 7 days"));
  assert.ok(screen.getByText(/Most likely around 8,200 views/));
  assert.ok(screen.getByText("Estimate strength"));
  assert.ok(screen.getByText("Overlap with recent posts"));
  assert.ok(screen.getByText("Past-result adjustment"));
  assert.ok(screen.getByText("Not adjusted yet (no linked posts)"));
  assert.ok(screen.getByText("How is this calculated?"));
  assert.equal(screen.getByTestId("forecast-status-badge").textContent.trim(), "Ready");
  assert.ok(screen.getAllByText("No forecast for this older report").length === 3);

  rerender(createElement(ReportForecastCard, {
    predictions: { tiktok: tiktokPred, instagram: null, facebook: null, youtube: null },
    selectedPlatform: "tiktok",
    onSelectPlatform: () => {},
    prediction: tiktokPred,
    classificationMissing: false,
    isLocked: true,
    forecastLocked: true,
    onOpenDiagnostics: () => {},
  }));

  assert.equal(screen.getByTestId("forecast-status-badge").textContent.trim(), "Paused");
  assert.ok(screen.getByText("Forecast paused until must-fix issues are resolved"));
  assertNoUndefinedErrors();
});

test("DiagnosticBreakdownModal renders selected platform summary for all four platforms, missing fields, tabs, and close actions", async () => {
  installFetchMock([
    ["/api/prediction/calibration", {
      json: {
        success: true,
        totalSamples: 0,
        overallMape: null,
        breakdown: { by_platform: {} },
      },
    }],
  ]);

  let closed = 0;
  const onClose = () => { closed += 1; };

  const predictions = {
    tiktok: {
      platform: "tiktok",
      status: "ok",
      p25: 5000,
      p50: 8200,
      p75: 14500,
      selectedPoolSize: 32,
      selectedPool: "own",
      ownMatchTier: "product_category+content_type",
      presenterSpreadMultiplier: 1.05,
      noveltyRisk: "LOW",
      timingScore: 1.08,
      calibrationFactor: 1.0,
    },
    instagram: {
      platform: "instagram",
      status: "ok",
      p25: 2000,
      p50: 3500,
      p75: 6000,
      selectedPoolSize: 18,
      selectedPool: "competitor",
      competitorMatchTier: "content_type",
      noveltyRisk: "MODERATE",
      calibrationFactor: 1.1,
    },
    facebook: {
      platform: "facebook",
      status: "ok",
      p25: 900,
      p50: 1500,
      p75: 2400,
      selectedPoolSize: 12,
      selectedPool: "own",
      ownMatchTier: "platform_only",
    },
    youtube: {
      platform: "youtube",
      status: "insufficient",
      p25: null,
      p50: null,
      p75: null,
      selectedPoolSize: 0,
    },
  };

  const { rerender } = render(createElement(DiagnosticBreakdownModal, {
    isOpen: true,
    onClose,
    prediction: predictions.tiktok,
    platform: "tiktok",
  }));

  await waitFor(() => assert.ok(!screen.queryByText(/Loading past results/)));
  assert.ok(screen.getByText(/No linked post results yet/));
  assert.equal(screen.getByTestId("diagnostics-modal-title").textContent, "How this forecast is calculated");
  assert.ok(screen.getByText("This video on TikTok"));
  assert.match(screen.getByTestId("modal-selected-range").textContent, /5,000 - 14,500 views/);
  assert.match(screen.getByTestId("modal-factor-pool").textContent, /32 posts/);
  assert.match(screen.getByTestId("modal-factor-calibration").textContent, /Not adjusted yet/);
  assert.ok(screen.getAllByText(/Across all linked posts/).length > 0);

  const detailsEls = document.querySelectorAll("details");
  assert.ok(detailsEls.length > 0);
  for (const el of detailsEls) {
    assert.equal(el.open, false);
  }

  fireEvent.click(screen.getByTestId("diagnostics-tab-platform"));
  assert.ok(screen.getByTestId("modal-platform-row-tiktok").textContent.includes("TikTok"));
  assert.ok(screen.getByTestId("modal-platform-row-instagram").textContent.includes("Instagram"));
  assert.ok(screen.getByTestId("modal-platform-row-facebook").textContent.includes("Facebook"));
  assert.ok(screen.getByTestId("modal-platform-row-youtube").textContent.includes("YouTube"));

  for (const plat of ["instagram", "facebook", "youtube"]) {
    rerender(createElement(DiagnosticBreakdownModal, {
      isOpen: true,
      onClose,
      prediction: predictions[plat],
      platform: plat,
    }));
    const expectedName = formatPlatformDisplayName(plat);
    assert.ok(screen.getByText(`This video on ${expectedName}`));
  }

  assert.equal(screen.getByTestId("modal-selected-range").textContent, "Likely range: not available");
  assert.equal(screen.getByTestId("modal-factor-pool").textContent, "not available");
  assert.equal(screen.getByTestId("modal-factor-presenter").textContent, "not available");
  assert.equal(screen.getByTestId("modal-factor-novelty").textContent, "not available");
  assert.equal(screen.getByTestId("modal-factor-timing").textContent, "not available");
  assert.equal(screen.getByTestId("modal-factor-calibration").textContent, "not available");

  fireEvent.keyDown(window, { key: "Escape" });
  assert.equal(closed, 1);

  fireEvent.click(screen.getByTestId("diagnostics-modal-close"));
  assert.equal(closed, 2);

  fireEvent.click(screen.getByTestId("diagnostics-modal-backdrop"));
  assert.equal(closed, 3);

  assertNoUndefinedErrors();
});

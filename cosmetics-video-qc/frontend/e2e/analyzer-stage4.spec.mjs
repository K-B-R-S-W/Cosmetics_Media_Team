import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { test, expect } from "@playwright/test";

const here = path.dirname(fileURLToPath(import.meta.url));
const BASE_REPORT = JSON.parse(
  fs.readFileSync(
    path.join(here, "..", "tests", "fixtures", "report-polish", "jade_roller_api.json"),
    "utf8",
  ),
);
const json = (body, status = 200) => ({ status, contentType: "application/json", body: JSON.stringify(body) });

async function mountReport(page, { report, calibration = null, onExtraFetch = null } = {}) {
  await page.addInitScript((jobId) => {
    window.localStorage.setItem("qc_active_job", JSON.stringify({ jobId, platforms: ["tiktok", "instagram", "facebook", "youtube"] }));
  }, report.jobId);
  await page.route(new RegExp(`/api/analyze/${report.jobId}/status(\\?.*)?$`), (route) => route.fulfill(json({
    status: "completed",
    currentStage: "completed",
    progressPct: 100,
    createdAt: "2026-11-23T03:04:00Z",
    onDemandWorker: false,
    targetPlatforms: ["tiktok", "instagram", "facebook", "youtube"],
  })));
  await page.route(new RegExp(`/api/analyze/${report.jobId}/report(\\?.*)?$`), (route) => {
    if (onExtraFetch) onExtraFetch(route.request().url());
    return route.fulfill(json(report));
  });
  await page.route(/\/api\/analyze\/history(\?.*)?$/, (route) => route.fulfill(json({ jobs: [] })));
  await page.route(/\/api\/settings\/qc-ai-findings(\?.*)?$/, (route) => route.fulfill(json({ state: "off" })));
  await page.route(/\/api\/health(\?.*)?$/, (route) => route.fulfill(json({
    status: "ok",
    worker: "online",
    heartbeatFreshness: "fresh",
    onDemandWorker: false,
  })));
  await page.route(/\/api\/prediction\/checkpoints(\?.*)?$/, (route) => route.fulfill(json({ success: true, checkpoints: [], statusGrid: [] })));
  await page.route(/\/api\/prediction\/calibration(\?.*)?$/, (route) => {
    if (onExtraFetch) onExtraFetch(route.request().url());
    return route.fulfill(json(calibration || {
      success: true,
      totalSamples: 0,
      overallMape: null,
      breakdown: { by_platform: {} },
    }));
  });
  await page.route(/\/api\/what-if(\?.*)?$/, (route) => {
    if (onExtraFetch) onExtraFetch(route.request().url());
    if (route.request().method() === "GET") {
      return route.fulfill(json({ success: true, talentOptions: [], timingWindows: [] }));
    }
    return route.fulfill(json({
      success: true,
      baseline: {
        dataStatus: "ok",
        platform: "tiktok",
        contentType: "product",
        productCategory: "skincare",
        p25: 5000,
        p50: 8200,
        p75: 14500,
        confidence: 85,
        ownMatchTier: "product_category+content_type",
        competitorMatchTier: "content_type",
        ownPoolSize: 32,
        competitorPoolSize: 40,
        selectedPool: "own",
        selectedPoolSize: 32,
        minSample: 10,
        smallSample: false,
        sampleLabel: "Based on 32 real tiktok posts.",
      },
      scenarios: [],
      assumptions: ["Presenter change assumes similar hook pacing."],
    }));
  });
  await page.goto("/analyzer");
  await expect(page.getByTestId("overall-verdict")).toBeVisible();
}

test("Stage 4 plain-language forecast card, per-platform popup, collapsed sections, and screenshots", async ({ page }) => {
  const tiktokPred = {
    id: "run-tt-4",
    platform: "tiktok",
    contentType: "product",
    productCategory: "skincare",
    p25: 5000,
    p50: 8200,
    p75: 14500,
    status: "ok",
    selectedPool: "own",
    selectedPoolSize: 32,
    ownMatchTier: "product_category+content_type",
    presenterSpreadMultiplier: 1.05,
    noveltyRisk: "LOW",
    timingScore: 1.08,
    calibrationFactor: 1.0,
    narrative: "Steady range for skincare product clips.",
    proposedTiming: { bestWindow: "Fri 18:00-21:00" },
    publishedPostUrl: null,
    actualCheckpoints: [],
  };
  const instagramPred = {
    id: "run-ig-4",
    platform: "instagram",
    contentType: "product",
    productCategory: "skincare",
    p25: 2200,
    p50: 3600,
    p75: 6100,
    status: "ok",
    selectedPool: "competitor",
    selectedPoolSize: 18,
    competitorMatchTier: "content_type",
    noveltyRisk: "MODERATE",
    calibrationFactor: 1.12,
    narrative: "Instagram estimate based on competitor format benchmarks.",
    publishedPostUrl: null,
    actualCheckpoints: [],
  };
  const facebookPred = {
    id: "run-fb-4",
    platform: "facebook",
    contentType: "product",
    productCategory: "skincare",
    p25: 900,
    p50: 1500,
    p75: 2400,
    status: "ok",
    selectedPool: "own",
    selectedPoolSize: 12,
    ownMatchTier: "platform_only",
    calibrationFactor: 0.9,
    narrative: "Facebook estimate.",
    publishedPostUrl: null,
    actualCheckpoints: [],
  };
  const youtubePred = {
    id: "run-yt-4",
    platform: "youtube",
    contentType: "product",
    productCategory: "skincare",
    p25: null,
    p50: null,
    p75: null,
    status: "insufficient",
    selectedPoolSize: 0,
    publishedPostUrl: null,
    actualCheckpoints: [],
  };

  const report = {
    ...BASE_REPORT,
    jobId: "job-stage4-main",
    verdict: "READY",
    mustFixCount: 0,
    recommendedCount: 0,
    warnings: [],
    runAudit: { stages: [] },
    findings: [],
    predictionStatus: "UNLOCKED",
    prediction: tiktokPred,
    predictions: {
      tiktok: tiktokPred,
      instagram: instagramPred,
      facebook: facebookPred,
      youtube: youtubePred,
    },
  };

  let trackingFetches = false;
  const fetchesDuringExpand = [];
  await mountReport(page, {
    report,
    onExtraFetch: (url) => {
      if (trackingFetches) fetchesDuringExpand.push(url);
    },
  });

  const forecastCard = page.getByTestId("performance-forecast-card");
  await expect(forecastCard).toContainText("Likely range after 7 days");
  await expect(forecastCard).toContainText("Most likely around 8,200 views");
  await expect(forecastCard).toContainText("Estimate strength");
  await expect(forecastCard).toContainText("Overlap with recent posts");
  await expect(forecastCard).toContainText("Past-result adjustment");
  await expect(forecastCard).toContainText("Not adjusted yet (no linked posts)");
  await expect(forecastCard).not.toContainText("ESTIMATED 7-DAY VIEWS");
  await expect(forecastCard).not.toContainText("Confidence Score");
  await expect(forecastCard).not.toContainText("Calibration Factor");
  await expect(page.getByTestId("forecast-status-badge")).toHaveText("Ready");

  const timelineDetails = page.getByTestId("timeline-details");
  const assumptionsGroup = page.getByTestId("assumptions-group");
  await expect(timelineDetails).not.toHaveAttribute("open", "");
  await expect(assumptionsGroup).not.toHaveAttribute("open", "");

  const outDir = path.join(here, "..", "test-results", "stage4-after");
  fs.mkdirSync(outDir, { recursive: true });
  for (const viewport of [{ width: 1440, height: 900 }, { width: 375, height: 812 }]) {
    await page.setViewportSize(viewport);
    await page.waitForTimeout(150);
    await forecastCard.scrollIntoViewIfNeeded();
    await forecastCard.screenshot({
      path: path.join(outDir, `forecast-${viewport.width}x${viewport.height}.png`),
      animations: "disabled",
    });
    await timelineDetails.scrollIntoViewIfNeeded();
    await timelineDetails.screenshot({
      path: path.join(outDir, `collapsed-${viewport.width}x${viewport.height}.png`),
      animations: "disabled",
    });
  }

  await page.setViewportSize({ width: 1440, height: 900 });
  trackingFetches = true;
  await page.getByTestId("timeline-summary").click();
  await expect(timelineDetails).toHaveAttribute("open", "");
  await assumptionsGroup.locator("summary").click();
  await expect(assumptionsGroup).toHaveAttribute("open", "");
  await page.waitForTimeout(150);
  trackingFetches = false;
  expect(fetchesDuringExpand).toHaveLength(0);

  await page.getByTestId("open-forecast-diagnostics").click();
  const modal = page.getByTestId("diagnostics-modal");
  await expect(modal).toBeVisible();
  await expect(page.getByTestId("diagnostics-modal-title")).toHaveText("How this forecast is calculated");
  await expect(page.getByTestId("modal-selected-platform-summary")).toContainText("This video on TikTok");
  await expect(page.getByTestId("modal-selected-range")).toContainText("5,000 - 14,500 views");
  await expect(page.getByTestId("modal-global-history")).toContainText("Across all linked posts");
  await expect(page.getByTestId("modal-global-history")).toContainText("No linked post results yet");

  await page.getByTestId("diagnostics-tab-platform").click();
  await expect(page.getByTestId("modal-platform-row-tiktok")).toContainText("TikTok");
  await expect(page.getByTestId("modal-platform-row-instagram")).toContainText("Instagram");
  await expect(page.getByTestId("modal-platform-row-facebook")).toContainText("Facebook");
  await expect(page.getByTestId("modal-platform-row-youtube")).toContainText("YouTube");

  for (const viewport of [{ width: 1440, height: 900 }, { width: 375, height: 812 }]) {
    await page.setViewportSize(viewport);
    await page.waitForTimeout(150);
    await modal.screenshot({
      path: path.join(outDir, `popup-${viewport.width}x${viewport.height}.png`),
      animations: "disabled",
    });
  }

  await page.keyboard.press("Escape");
  await expect(modal).toBeHidden();

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.getByTestId("forecast-platform-row-instagram").click();
  await page.getByTestId("open-forecast-diagnostics").click();
  await expect(page.getByTestId("modal-selected-platform-summary")).toContainText("This video on Instagram");
  await expect(page.getByTestId("modal-selected-range")).toContainText("2,200 - 6,100 views");
  await expect(page.getByTestId("modal-factor-calibration")).toContainText("Adjusted up +12%");
  await page.getByTestId("diagnostics-modal-close").click();
  await expect(modal).toBeHidden();
});

test("Stage 4 older single-forecast report shows missing platforms plainly", async ({ page }) => {
  const tiktokPred = {
    id: "run-old-tt",
    platform: "tiktok",
    contentType: "product",
    productCategory: "skincare",
    p25: 4000,
    p50: 7000,
    p75: 11000,
    status: "ok",
    selectedPool: "own",
    selectedPoolSize: 20,
    ownMatchTier: "content_type",
    calibrationFactor: 1.0,
    narrative: "Legacy TikTok forecast.",
  };

  await mountReport(page, {
    report: {
      ...BASE_REPORT,
      jobId: "job-stage4-older",
      verdict: "READY",
      mustFixCount: 0,
      recommendedCount: 0,
      warnings: [],
      runAudit: { stages: [] },
      findings: [],
      predictionStatus: "UNLOCKED",
      prediction: tiktokPred,
      predictions: {
        tiktok: tiktokPred,
        instagram: null,
        facebook: null,
        youtube: null,
      },
    },
  });

  await expect(page.getByTestId("forecast-status-badge")).toHaveText("Ready");
  await expect(page.getByTestId("forecast-platform-row-instagram")).toContainText("No forecast for this older report");
  await expect(page.getByTestId("forecast-platform-row-facebook")).toContainText("No forecast for this older report");
  await expect(page.getByTestId("forecast-platform-row-youtube")).toContainText("No forecast for this older report");
});

test("Stage 4 locked must-fix report explains why forecast is paused", async ({ page }) => {
  const tiktokPred = {
    id: "run-locked-tt",
    platform: "tiktok",
    contentType: "product",
    productCategory: "skincare",
    p25: 4000,
    p50: 7000,
    p75: 11000,
    status: "ok",
    selectedPool: "own",
    selectedPoolSize: 20,
    ownMatchTier: "content_type",
    calibrationFactor: 1.0,
    narrative: "Locked TikTok forecast.",
  };

  await mountReport(page, {
    report: {
      ...BASE_REPORT,
      jobId: "job-stage4-locked",
      verdict: "FIX_FIRST",
      mustFixCount: 2,
      predictionStatus: "LOCKED",
      prediction: tiktokPred,
      predictions: {
        tiktok: tiktokPred,
        instagram: null,
        facebook: null,
        youtube: null,
      },
    },
  });

  await expect(page.getByTestId("forecast-status-badge")).toHaveText("Paused");
  await expect(page.getByTestId("performance-forecast-card")).toContainText("Forecast paused until must-fix issues are resolved");
});

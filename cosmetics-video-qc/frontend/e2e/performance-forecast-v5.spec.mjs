/**
 * V5 H3 — Performance Forecast real-data-only states.
 * Rich real pool, insufficient pool, and an old fallback-pool row at all three
 * Rule 15 widths. All APIs are mocked; no worker/model call is made.
 */
import { test, expect } from "@playwright/test";

const JOB_ID = "job-h3";
const VIEWPORTS = [
  { width: 1440, height: 900 },
  { width: 1024, height: 768 },
  { width: 390, height: 844 },
];
const json = (body, status = 200) => ({ status, contentType: "application/json", body: JSON.stringify(body) });

function report(prediction) {
  return {
    success: true,
    jobId: JOB_ID,
    videoId: "video-h3",
    filename: "clip.mp4",
    verdict: "READY",
    status: "completed",
    predictionStatus: "UNLOCKED",
    mustFixCount: 0,
    recommendedCount: 0,
    strategicCount: 0,
    findings: [],
    classification: { contentType: "product", productCategory: "skincare", confidence: 92, reasoning: "", needsManualReview: false },
    prediction,
    intelligence: { noveltyScore: 85, presenterCluster: "Cluster_01" },
    audioLoudness: null,
    audioTruePeak: null,
    videoEvents: [],
    ctaVerdict: null,
    runAudit: { startedAt: null, finishedAt: null, git: null, stages: [] },
    quality: null,
    qcAiFindings: "off",
    warnings: [],
    summary: "Analysis completed.",
  };
}

const RICH_PREDICTION = {
  id: "pred-real", platform: "instagram", contentType: "product", productCategory: "skincare",
  p25: 12000, p50: 24000, p75: 48000, confidence: 85,
  status: "ok", reason: null,
  ownMatchTier: "product_category+content_type", competitorMatchTier: "product_category+content_type",
  ownPoolSize: 0, competitorPoolSize: 53, selectedPoolSize: 53, minSample: 10,
  calibrationFactor: 1, benchmarkOwn: 0, benchmarkCompetitor: 0,
  presenterClusterId: null, presenterSpreadMultiplier: 1, isNewPresenter: false, isLegacyFallback: false,
  noveltyScore: 85, noveltyRisk: "LOW", timingScore: 1, timingNote: "",
  narrative: "Real-pool forecast.", positiveSignals: [], negativeSignals: [],
  publishedPostUrl: null, publishedPlatformPostId: null, postLinkedAt: null, actualCheckpoints: [],
};

const THIN_PREDICTION = {
  ...RICH_PREDICTION,
  id: null,
  p25: null, p50: null, p75: null, confidence: null,
  status: "insufficient_data",
  reason: "Not enough data to forecast: found 4 of 10 needed instagram skincare posts (own 4, competitor 0).",
  ownMatchTier: "insufficient", competitorMatchTier: "no_data",
  ownPoolSize: 4, competitorPoolSize: 0, selectedPoolSize: 4,
  benchmarkOwn: null, benchmarkCompetitor: null,
  narrative: "Not enough data to forecast: found 4 of 10 needed instagram skincare posts (own 4, competitor 0).",
};

const OLD_FALLBACK_PREDICTION = {
  ...RICH_PREDICTION,
  id: "pred-old",
  ownMatchTier: "fallback_pool", competitorMatchTier: "fallback_pool",
  ownPoolSize: 0, competitorPoolSize: 0, selectedPoolSize: 0,
  narrative: "Legacy stored forecast from the old default pool.",
};

async function openForecast(page, prediction) {
  await page.addInitScript((jobId) => {
    window.localStorage.setItem("qc_active_job", JSON.stringify({ jobId, platforms: ["instagram"] }));
  }, JOB_ID);
  await page.route(new RegExp(`/api/analyze/${JOB_ID}/status(\\?.*)?$`), (route) => route.fulfill(json({
    status: "completed", currentStage: "completed", progressPct: 100,
    createdAt: "2026-11-04T09:30:00Z", onDemandWorker: false, targetPlatforms: ["instagram"],
  })));
  await page.route(new RegExp(`/api/analyze/${JOB_ID}/report(\\?.*)?$`), (route) => route.fulfill(json(report(prediction))));
  await page.route(/\/api\/analyze\/history(\?.*)?$/, (route) => route.fulfill(json({ jobs: [], degraded: false })));
  await page.route(/\/api\/settings\/qc-ai-findings(\?.*)?$/, (route) => route.fulfill(json({ state: "off" })));
  await page.route(/\/api\/health(\?.*)?$/, (route) => route.fulfill(json({ status: "ok", worker: "online", heartbeatFreshness: "fresh", onDemandWorker: false })));
  await page.route(/\/api\/prediction\/checkpoints(\?.*)?$/, (route) => route.fulfill(json({ success: true, checkpoints: [] })));
  await page.route(/\/api\/what-if(\?.*)?$/, (route) => {
    if (route.request().method() === "POST") {
      return route.fulfill(json({
        success: true,
        baseline: {
          dataStatus: "not_enough_data",
          reason: "Not enough data: needs at least 10 instagram skincare posts, found 4.",
          ownMatchTier: "insufficient", competitorMatchTier: "no_data",
          ownPoolSize: 4, competitorPoolSize: 0, selectedPoolSize: 4, minSample: 10, smallSample: true,
        },
        scenarios: [],
        assumptions: [],
      }));
    }
    return route.fulfill(json({
      success: true, talentOptions: [], timingWindows: [], minSample: 10, minTimingSample: 5,
      platforms: [{ id: "instagram", label: "Instagram Reels" }],
      contentTypes: [{ id: "product", label: "Product Review / Showcase" }],
      productCategories: [{ id: "skincare", label: "Skincare" }],
    }));
  });

  await page.goto("/analyzer");
  await expect(page.getByTestId("performance-forecast-card")).toBeVisible({ timeout: 15_000 });
}

async function shotForecast(page, name) {
  for (const viewport of VIEWPORTS) {
    await page.setViewportSize(viewport);
    const card = page.getByTestId("performance-forecast-card");
    await card.scrollIntoViewIfNeeded();
    await page.waitForTimeout(120);
    await page.screenshot({
      path: `test-results/screens/v5-h3/${name}-${viewport.width}x${viewport.height}.png`,
      animations: "disabled",
    });
  }
  await page.setViewportSize({ width: 1440, height: 900 });
}

test("rich real pool shows the range and confidence without a fallback label", async ({ page }) => {
  await openForecast(page, RICH_PREDICTION);
  const card = page.getByTestId("performance-forecast-card");
  await expect(card).toContainText("Ready");
  await expect(card).toContainText("12,000 - 48,000");
  await expect(card).toContainText("Estimate strength");
  await expect(card.getByTestId("fallback-pool-label")).toHaveCount(0);
  await expect(card).not.toContainText("Not enough data to forecast");
  await shotForecast(page, "rich");
});

test("thin real pool uses the LOCKED visual with the plain reason and no range", async ({ page }) => {
  await openForecast(page, THIN_PREDICTION);
  const card = page.getByTestId("performance-forecast-card");
  await expect(card).toContainText("Unavailable");
  await expect(card).toContainText("Not enough data to forecast");
  await expect(card.getByTestId("forecast-locked-reason")).toContainText("found 4 of 10 needed");
  await expect(card).not.toContainText("Likely range after 7 days");
  await expect(card).not.toContainText("Estimate strength");
  await expect(card.getByTestId("fallback-pool-label")).toHaveCount(0);
  await shotForecast(page, "thin");
});

test("an old fallback-pool row keeps its range and shows the built-in-pool label", async ({ page }) => {
  await openForecast(page, OLD_FALLBACK_PREDICTION);
  const card = page.getByTestId("performance-forecast-card");
  await expect(card).toContainText("Ready");
  await expect(card).toContainText("12,000 - 48,000");
  await expect(card.getByTestId("fallback-pool-label")).toContainText("Estimated from a built-in default pool (not real data)");
  await shotForecast(page, "old-fallback");
});

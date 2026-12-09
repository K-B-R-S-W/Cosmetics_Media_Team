/**
 * V5 H2 — the What-If simulator renders only real-data outcomes and separates
 * presenter/hook assumptions. Rich and thin mocked data at all three viewports.
 */
import { test, expect } from "@playwright/test";
import { buildAssumptions } from "../src/lib/whatIfEngine.js";

const VIEWPORTS = [
  { width: 1440, height: 900 },
  { width: 1024, height: 768 },
  { width: 390, height: 844 },
];

async function shotWhatIf(page, name) {
  for (const viewport of VIEWPORTS) {
    await page.setViewportSize(viewport);
    const panel = page.getByTestId("what-if-container");
    await panel.scrollIntoViewIfNeeded();
    await page.waitForTimeout(120);
    await panel.screenshot({
      path: `test-results/screens/v5-h2/${name}-${viewport.width}x${viewport.height}.png`,
      animations: "disabled",
    });
  }
  await page.setViewportSize({ width: 1440, height: 900 });
}

const JOB_ID = "job-h2";
const json = (body, status = 200) => ({ status, contentType: "application/json", body: JSON.stringify(body) });

function report() {
  return {
    success: true,
    jobId: JOB_ID,
    videoId: "video-1",
    filename: "clip.mp4",
    verdict: "READY",
    status: "completed",
    predictionStatus: "UNLOCKED",
    mustFixCount: 0,
    recommendedCount: 0,
    strategicCount: 0,
    findings: [],
    classification: { contentType: "product", productCategory: "skincare", confidence: 92, reasoning: "", needsManualReview: false },
    prediction: {
      id: "pred-1", platform: "instagram", contentType: "product", productCategory: "skincare",
      p25: 12000, p50: 24000, p75: 48000, confidence: 85, calibrationFactor: 1,
      benchmarkOwn: 0, benchmarkCompetitor: 0, presenterClusterId: null, presenterSpreadMultiplier: 1,
      isNewPresenter: false, isLegacyFallback: false, noveltyScore: 85, noveltyRisk: "LOW",
      timingScore: 1, timingNote: "", narrative: "Real-data report.", positiveSignals: [], negativeSignals: [],
      publishedPostUrl: null, publishedPlatformPostId: null, postLinkedAt: null, actualCheckpoints: [],
    },
    intelligence: { noveltyScore: 85, presenterCluster: "Cluster_01" },
    audioLoudness: null, audioTruePeak: null, videoEvents: [], ctaVerdict: null,
    runAudit: { startedAt: null, finishedAt: null, git: null, stages: [] },
    quality: null, qcAiFindings: "off", warnings: [], summary: "Analysis completed.",
  };
}

async function openSimulator(page, whatIfPost) {
  await page.addInitScript((jobId) => {
    window.localStorage.setItem("qc_active_job", JSON.stringify({ jobId, platforms: ["instagram"] }));
  }, JOB_ID);
  await page.route(new RegExp(`/api/analyze/${JOB_ID}/status(\\?.*)?$`), (route) => route.fulfill(json({
    status: "completed", currentStage: "completed", progressPct: 100,
    createdAt: "2026-11-04T09:30:00Z", onDemandWorker: false, targetPlatforms: ["instagram"],
  })));
  await page.route(new RegExp(`/api/analyze/${JOB_ID}/report(\\?.*)?$`), (route) => route.fulfill(json(report())));
  await page.route(/\/api\/analyze\/history(\?.*)?$/, (route) => route.fulfill(json({ jobs: [] })));
  await page.route(/\/api\/settings\/qc-ai-findings(\?.*)?$/, (route) => route.fulfill(json({ state: "off" })));
  await page.route(/\/api\/health(\?.*)?$/, (route) => route.fulfill(json({ status: "ok", worker: "online", heartbeatFreshness: "fresh", onDemandWorker: false })));
  await page.route(/\/api\/prediction\/checkpoints(\?.*)?$/, (route) => route.fulfill(json({ success: true, checkpoints: [] })));
  await page.route(/\/api\/what-if(\?.*)?$/, (route) => {
    if (route.request().method() === "POST") return route.fulfill(json(whatIfPost));
    return route.fulfill(json({
      success: true,
      talentOptions: [],
      timingWindows: [],
      minSample: 10,
      minTimingSample: 5,
      platforms: [{ id: "instagram", label: "Instagram Reels" }],
      contentTypes: [{ id: "product", label: "Product Review / Showcase" }],
      productCategories: [{ id: "skincare", label: "Skincare" }],
    }));
  });
  await page.goto("/analyzer");
  await expect(page.getByTestId("what-if-container")).toBeVisible({ timeout: 15_000 });
}

const RICH = {
  success: true,
  mode: "video_linked",
  baseline: {
    dataStatus: "ok", platform: "instagram", contentType: "product", productCategory: "skincare",
    p25: 12000, p50: 24000, p75: 48000, confidence: 85,
    ownMatchTier: "product_category+content_type", competitorMatchTier: "product_category+content_type",
    ownPoolSize: 0, competitorPoolSize: 53, selectedPool: "competitor", selectedPoolSize: 53,
    minSample: 10, smallSample: false, sampleLabel: "Based on 53 real instagram posts (category + format pool).",
  },
  scenarios: [
    {
      scenario_name: "Deploy on TikTok", scenario_type: "platform", variable_changed: "platform", data_status: "ok",
      old_val: "instagram", new_val: "tiktok",
      baseline_range: { p25: 12000, p50: 24000, p75: 48000 },
      target_range: { p25: 30000, p50: 70000, p75: 150000 },
      target_pool_size: 100, baseline_multiple_of_own_median: 1, target_multiple_of_own_median: 1,
      delta_multiple: 1, delta_p50_pct: null, confidence_score: 0.85,
      comparison_label: "Different audience size, not a gain",
      narrative: "Different audience size, not a gain.",
    },
    {
      scenario_name: "Shift Format to Tutorial", scenario_type: "format", variable_changed: "content_type",
      data_status: "no_data_for_format",
      reason: "No data for this format: needs at least 10 instagram skincare tutorial posts, found 0 (own 0, competitor 0).",
      new_val: "tutorial", delta_p50_pct: null,
    },
    {
      scenario_name: "Shift Timing to Monday 19:00-20:00", scenario_type: "timing", variable_changed: "timing",
      data_status: "not_enough_data",
      reason: "Not enough data: needs at least 5 posts in one day/hour bucket.",
      sample_size: 0, delta_p50_pct: null,
    },
  ],
  assumptions: buildAssumptions(),
};

const THIN = {
  success: true,
  mode: "video_linked",
  baseline: {
    dataStatus: "not_enough_data",
    reason: "Not enough data: needs at least 10 instagram skincare posts, found 4 (own 0, competitor 4).",
    platform: "instagram", contentType: "product", productCategory: "skincare",
    ownMatchTier: "no_data", competitorMatchTier: "insufficient",
    ownPoolSize: 0, competitorPoolSize: 4, selectedPoolSize: 4, minSample: 10, smallSample: true,
  },
  scenarios: [],
  assumptions: buildAssumptions(),
};

test("rich real data shows ranges, a platform range with no gain, and separate assumptions", async ({ page }) => {
  await openSimulator(page, RICH);
  await expect(page.getByTestId("baseline-range")).toBeVisible();
  await expect(page.getByTestId("baseline-range")).toContainText("24,000");
  await expect(page.getByTestId("scenario-platform-ok")).toBeVisible();
  await expect(page.getByTestId("scenario-platform-ok")).toContainText("Different audience size, not a gain");
  await expect(page.getByTestId("scenario-platform-ok")).not.toContainText("%");
  await expect(page.getByTestId("whatif-skipped-formats")).toContainText("Not enough real posts to compare");
  await expect(page.getByTestId("scenario-timing-not-enough")).toContainText("Not enough data");
  await expect(page.getByTestId("assumptions-group")).toBeVisible();
  await page.getByTestId("assumptions-group").locator("summary").click();
  await expect(page.getByTestId("assumption-card").first()).toContainText("range ×1.45");
  await expect(page.getByTestId("assumption-card").first()).not.toContainText("Median ~");

  await shotWhatIf(page, "rich");
});

test("thin real data shows Not enough data and never a range or percentage", async ({ page }) => {
  await openSimulator(page, THIN);
  await expect(page.getByTestId("baseline-not-enough")).toBeVisible();
  await expect(page.getByTestId("baseline-not-enough")).toContainText("Not enough data");
  await expect(page.getByTestId("baseline-not-enough")).toContainText("found 4");
  await expect(page.getByTestId("baseline-range")).toHaveCount(0);
  await expect(page.getByTestId("baseline-not-enough")).not.toContainText("%");
  await expect(page.getByTestId("assumptions-group")).toBeVisible();

  await shotWhatIf(page, "thin");
});

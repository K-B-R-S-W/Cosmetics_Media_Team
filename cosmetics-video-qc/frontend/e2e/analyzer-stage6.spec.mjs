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
const VIEWPORTS = [
  { width: 1440, height: 900 },
  { width: 1024, height: 768 },
  { width: 768, height: 1024 },
  { width: 375, height: 812 },
];

test("Stage 6 visual QA: Dashboard Post Growth alignment and Competitor data as of footer", async ({ page }) => {
  const staleTo = new Date(Date.now() - 20 * 24 * 3600 * 1000).toISOString();
  const staleFrom = new Date(Date.now() - 21.2 * 24 * 3600 * 1000).toISOString();

  await page.route(/\/api\/dashboard(\?.*)?$/, (route) => route.fulfill(json({
    videosAnalyzed: 12,
    mustFixRate: "10.0%",
    avgQcScore: "80%",
    calibrationMape: "--",
    presenters: [],
    leaderboard: { rows: [], total: 0, accounts: 0, metric: "followers" },
    recentReports: [],
    asOf: "2026-12-07T12:00:00Z",
  })));
  await page.route(/\/api\/dashboard\/growth(\?.*)?$/, (route) => route.fulfill(json({
    metric: "likes",
    postsWithHistory: 2,
    windows: {
      "7": [
        {
          postId: "comp-1",
          competitor: "Blushme",
          platform: "tiktok",
          from: 100,
          to: 250,
          absolute: 150,
          fromAt: staleFrom,
          toAt: staleTo,
          sparkline: [100, 180, 250],
          checkpoints: { "24h": 250, "72h": null, "7d": null, "30d": null },
        },
        {
          postId: "comp-2",
          competitor: "Spa Ceylon",
          platform: "instagram",
          from: 420,
          to: 1260,
          absolute: 840,
          fromAt: new Date(Date.now() - 6 * 24 * 3600 * 1000).toISOString(),
          toAt: new Date(Date.now() - 1 * 24 * 3600 * 1000).toISOString(),
          sparkline: [420, 750, 1260],
          checkpoints: { "24h": 600, "72h": 950, "7d": 1260, "30d": null },
        },
      ],
      "30": [],
    },
  })));
  await page.route(/\/api\/dashboard\/linked-posts(\?.*)?$/, (route) => route.fulfill(json({ posts: [], total: 0 })));
  await page.route(/\/api\/competitors\/posts\/refresh(\?.*)?$/, (route) => route.fulfill(json({ maxItems: 30, maxUsd: 0.25 })));
  await page.route(/\/api\/health(\?.*)?$/, (route) => route.fulfill(json({ status: "ok", worker: "online", heartbeatFreshness: "fresh" })));
  await page.route(/\/api\/product-intel\/dashboard(\?.*)?$/, (route) => route.fulfill(json({ stores: [], recentChanges: [] })));

  await page.goto("/");
  await expect(page.getByTestId("growth-tracker")).toBeVisible();
  await expect(page.getByTestId("growth-last-refreshed")).toContainText("Competitor data as of");
  await expect(page.getByTestId("growth-last-refreshed")).not.toContainText("Last refreshed");

  const outDir = path.join(here, "..", "test-results", "stage6-after");
  fs.mkdirSync(outDir, { recursive: true });
  for (const vp of VIEWPORTS) {
    await page.setViewportSize(vp);
    await page.waitForTimeout(120);
    await page.getByTestId("growth-tracker").scrollIntoViewIfNeeded();
    await page.getByTestId("growth-tracker").screenshot({
      path: path.join(outDir, `post-growth-${vp.width}x${vp.height}.png`),
      animations: "disabled",
    });
  }
});

test("Stage 6 visual QA: Analyzer upload, AI toggle, Forecast card, Technical quality, and all 6 popup tabs", async ({ page }) => {
  const tiktokPred = {
    id: "run-tt-6",
    platform: "tiktok",
    contentType: "product",
    productCategory: "skincare",
    p25: 5000,
    p50: 8200,
    p75: 14500,
    status: "ok",
    selectedPool: "competitor",
    selectedPoolSize: 132,
    competitorMatchTier: "product_category+content_type",
    presenterSpreadMultiplier: 1.45,
    isNewPresenter: true,
    noveltyRisk: "MODERATE",
    timingScore: 1.08,
    calibrationFactor: 1.0,
    timingFit: {
      bucket: "Wednesday 05:00-06:00",
      sample_size: 7,
      avg_engagement_rate_in_bucket: 0.08,
      note: "Timing fit: 80th percentile for Wednesday 05:00-06:00 based on 7 posts.",
    },
    narrative: [
      "**Prediction summary for Product content on Tiktok:**",
      "- **Expected views:** median 8,200 (range 5,000-14,500).",
      "- **Competitor Benchmark:** competitor posts average 4,000-12,000 views (category top: 95,000 views across 132 posts).",
      "- **Timing Fit:** Not enough data: needs at least 5 posts in Wednesday 05:00-06:00; found 2.",
      "- **QC signals:** 1 finding recorded; see the Issues section.",
    ].join("\n"),
    publishedPostUrl: null,
    actualCheckpoints: [],
  };
  const instagramPred = {
    id: "run-ig-6",
    platform: "instagram",
    contentType: "product",
    productCategory: "skincare",
    p25: 2200,
    p50: 3600,
    p75: 6100,
    status: "ok",
    selectedPool: "competitor",
    selectedPoolSize: 55,
    competitorMatchTier: "product_category+content_type",
    noveltyRisk: "LOW",
    calibrationFactor: 1.0,
  };
  const facebookPred = {
    id: "run-fb-6",
    platform: "facebook",
    contentType: "product",
    productCategory: "skincare",
    p25: 900,
    p50: 1500,
    p75: 2400,
    status: "ok",
    selectedPool: "competitor",
    selectedPoolSize: 52,
    competitorMatchTier: "product_category+content_type",
    noveltyRisk: "LOW",
    calibrationFactor: 1.0,
  };
  const youtubePred = {
    id: "run-yt-6",
    platform: "youtube",
    contentType: "product",
    productCategory: "skincare",
    p25: 1400,
    p50: 2600,
    p75: 4800,
    status: "ok",
    selectedPool: "competitor",
    selectedPoolSize: 65,
    competitorMatchTier: "product_category+content_type",
    noveltyRisk: "LOW",
    calibrationFactor: 1.0,
  };

  const report = {
    ...BASE_REPORT,
    jobId: "job-stage6-main",
    verdict: "READY",
    mustFixCount: 0,
    recommendedCount: 0,
    warnings: [],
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
  await page.route(new RegExp(`/api/analyze/${report.jobId}/report(\\?.*)?$`), (route) => route.fulfill(json(report)));
  await page.route(/\/api\/analyze\/history(\?.*)?$/, (route) => route.fulfill(json({ jobs: [] })));
  await page.route(/\/api\/settings\/qc-ai-findings(\?.*)?$/, (route) => route.fulfill(json({ state: "on" })));
  await page.route(/\/api\/health(\?.*)?$/, (route) => route.fulfill(json({ status: "ok", worker: "online", heartbeatFreshness: "fresh" })));
  await page.route(/\/api\/prediction\/checkpoints(\?.*)?$/, (route) => route.fulfill(json({ success: true, checkpoints: [], statusGrid: [] })));
  await page.route(/\/api\/prediction\/calibration(\?.*)?$/, (route) => route.fulfill(json({
    success: true,
    totalSamples: 0,
    overallMape: null,
    breakdown: { by_platform: {} },
  })));
  await page.route(/\/api\/what-if(\?.*)?$/, (route) => {
    if (route.request().method() === "GET") {
      return route.fulfill(json({
        success: true,
        talentOptions: [],
        timingWindows: [],
        contentTypes: [
          { id: "product", label: "Product showcase", count: 132 },
          { id: "educational", label: "Educational", count: 11 },
        ],
        formatNote: null,
      }));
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
        ownMatchTier: "no_data",
        competitorMatchTier: "product_category+content_type",
        ownPoolSize: 0,
        competitorPoolSize: 132,
        selectedPool: "competitor",
        selectedPoolSize: 132,
        minSample: 10,
        sampleLabel: "Based on 132 real tiktok posts.",
      },
      scenarios: [],
      assumptions: [],
    }));
  });

  await page.goto("/analyzer");
  await expect(page.getByTestId("overall-verdict")).toBeVisible();

  await expect(page.getByTestId("ai-finders-state")).toHaveCount(0);
  await expect(page.getByTestId("ai-finders-toggle")).toHaveAttribute("aria-checked", "true");
  await expect(page.getByTestId("optional-checks-hint")).toHaveCount(0);

  const forecastCard = page.getByTestId("performance-forecast-card");
  await expect(page.getByTestId("forecast-range-label")).toHaveText("TikTok — likely range after 7 days");
  await expect(page.getByTestId("forecast-summary-list")).toContainText("middle half of 132 posts");
  await expect(page.getByTestId("forecast-summary-list")).toContainText("Wed 10:30–11:30 (Sri Lanka time)");
  await expect(page.getByTestId("forecast-summary-list")).not.toContainText("Wednesday 05:00-06:00");
  await expect(page.getByTestId("forecast-slot")).toContainText("Wed 10:30–11:30 (Sri Lanka time)");

  await expect(page.getByTestId("technical-quality-summary")).toBeVisible();
  await expect(page.getByTestId("quality-metric-meter").first()).toBeVisible();

  const outDir = path.join(here, "..", "test-results", "stage6-after");
  fs.mkdirSync(outDir, { recursive: true });
  for (const vp of VIEWPORTS) {
    await page.setViewportSize(vp);
    await page.waitForTimeout(120);
    await page.getByTestId("upload-card").scrollIntoViewIfNeeded();
    await page.getByTestId("upload-card").screenshot({
      path: path.join(outDir, `upload-${vp.width}x${vp.height}.png`),
      animations: "disabled",
    });
    await forecastCard.scrollIntoViewIfNeeded();
    await forecastCard.screenshot({
      path: path.join(outDir, `forecast-${vp.width}x${vp.height}.png`),
      animations: "disabled",
    });
    await page.getByTestId("technical-quality").scrollIntoViewIfNeeded();
    await page.getByTestId("technical-quality").screenshot({
      path: path.join(outDir, `tech-quality-${vp.width}x${vp.height}.png`),
      animations: "disabled",
    });
  }

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.getByTestId("open-forecast-diagnostics").click();
  const modal = page.getByTestId("diagnostics-modal");
  await expect(modal).toBeVisible();
  await expect(page.getByTestId("modal-no-linked-posts")).toContainText("No linked posts yet");

  for (const tabId of ["presenter", "novelty", "format", "timing", "platform", "calibration"]) {
    await page.getByTestId(`diagnostics-tab-${tabId}`).click();
    await expect(page.getByTestId("modal-tab-this-video")).toBeVisible();
    await modal.screenshot({
      path: path.join(outDir, `popup-${tabId}-1440x900.png`),
      animations: "disabled",
    });
  }

  await page.setViewportSize({ width: 375, height: 812 });
  await page.waitForTimeout(100);
  await modal.screenshot({
    path: path.join(outDir, "popup-calibration-375x812.png"),
    animations: "disabled",
  });

  await page.keyboard.press("Escape");
  await expect(modal).toBeHidden();
});

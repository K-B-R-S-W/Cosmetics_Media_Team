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

test("Dashboard Post Growth tabs (empty and populated), honest span labels, and solid dialog", async ({ page }) => {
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
    postsWithHistory: 1,
    windows: {
      "7": [{
        postId: "comp-1",
        competitor: "Blushme",
        platform: "tiktok",
        from: 100,
        to: 250,
        absolute: 150,
        fromAt: staleFrom,
        toAt: staleTo,
        sparkline: [100, 250],
        checkpoints: { "24h": 250, "72h": null, "7d": null, "30d": null },
      }],
      "30": [],
    },
  })));
  await page.route(/\/api\/competitors\/posts\/refresh(\?.*)?$/, (route) => route.fulfill(json({ maxItems: 30, maxUsd: 0.25 })));
  await page.route(/\/api\/health(\?.*)?$/, (route) => route.fulfill(json({ status: "ok", worker: "online", heartbeatFreshness: "fresh" })));
  await page.route(/\/api\/product-intel\/dashboard(\?.*)?$/, (route) => route.fulfill(json({ stores: [], recentChanges: [] })));

  let linkedPayload = { posts: [], total: 0 };
  await page.route(/\/api\/dashboard\/linked-posts(\?.*)?$/, (route) => route.fulfill(json(linkedPayload)));

  await page.goto("/");
  await expect(page.getByTestId("growth-tracker")).toBeVisible();
  await expect(page.getByTestId("growth-row-span")).toContainText("over 1.2 days (shorter than 7d window)");
  await expect(page.getByTestId("growth-row-span")).toContainText("last read");

  await page.getByTestId("growth-tab-linked").click();
  await expect(page.getByTestId("growth-linked-empty")).toHaveText("No linked posts yet. Link a published post from an Analyzer report.");

  linkedPayload = {
    total: 2,
    posts: [
      {
        id: "run-tt-5",
        platform: "tiktok",
        autoTracked: true,
        filename: "glow_serum.mp4",
        createdAt: "2026-12-01T00:00:00Z",
        p25: 3000,
        p50: 5000,
        p75: 8000,
        checkpoints: {
          "24h": { views: 4500, rangePosition: "within range" },
          "72h": { views: 9100, rangePosition: "above" },
          "7d": null,
          "30d": null,
        },
        points: [
          { captured_at: "2026-12-02T00:00:00Z", views: 4500, source: "on_time" },
          { captured_at: "2026-12-04T00:00:00Z", views: 9100, source: "on_time" },
        ],
      },
      {
        id: "run-yt-5",
        platform: "youtube",
        autoTracked: false,
        filename: "glow_serum.mp4",
        createdAt: "2026-12-01T00:00:00Z",
        p25: 1000,
        p50: 2000,
        p75: 3500,
        checkpoints: {},
        points: [],
      },
    ],
  };

  await page.reload();
  await page.getByTestId("growth-tab-linked").click();
  await expect(page.getByTestId("growth-linked-row")).toHaveCount(2);
  await expect(page.getByTestId("growth-linked-chip-24h")).toContainText("within range");
  await expect(page.getByTestId("growth-linked-untracked")).toContainText("Linked - not tracked automatically");

  const outDir = path.join(here, "..", "test-results", "stage5-after");
  fs.mkdirSync(outDir, { recursive: true });
  for (const viewport of [{ width: 1440, height: 900 }, { width: 375, height: 812 }]) {
    await page.setViewportSize(viewport);
    await page.waitForTimeout(150);
    await page.getByTestId("growth-tracker").scrollIntoViewIfNeeded();
    await page.getByTestId("growth-tracker").screenshot({
      path: path.join(outDir, `post-growth-${viewport.width}x${viewport.height}.png`),
      animations: "disabled",
    });
  }

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.getByTestId("growth-linked-row").first().click();
  const dialog = page.getByTestId("growth-dialog");
  await expect(dialog).toBeVisible();
  await expect(page.getByTestId("growth-dialog-forecast-band")).toContainText("3,000");
  await expect(page.getByTestId("growth-forecast-band")).toBeVisible();

  await page.getByTestId("growth-dialog-panel").screenshot({
    path: path.join(outDir, "growth-dialog-1440x900.png"),
    animations: "disabled",
  });

  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
});

test("Analyzer Stage 5: History scroll, optional checks, What-If clarity, timeline chevron, and separate Run details", async ({ page }) => {
  const tiktokPred = {
    id: "run-tt-5",
    platform: "tiktok",
    contentType: "product",
    productCategory: "skincare",
    p25: 5000,
    p50: 8200,
    p75: 14500,
    status: "ok",
    selectedPool: "competitor",
    selectedPoolSize: 35,
    competitorMatchTier: "product_category+content_type",
    noveltyRisk: "HIGH",
    calibrationFactor: 1.0,
    narrative: "Steady range.",
    timingFit: {
      bucket: "Wednesday 20:00-21:00",
      sample_size: 7,
      avg_engagement_rate_in_bucket: 0.08,
      note: "Timing fit: 80th percentile based on 7 posts.",
    },
    publishedPostUrl: null,
    actualCheckpoints: [],
  };

  const report = {
    ...BASE_REPORT,
    jobId: "job-stage5-main",
    verdict: "READY",
    mustFixCount: 0,
    recommendedCount: 0,
    warnings: [],
    findings: [],
    predictionStatus: "UNLOCKED",
    prediction: tiktokPred,
    predictions: { tiktok: tiktokPred, instagram: null, facebook: null, youtube: null },
    runAudit: {
      startedAt: "2026-12-09T01:00:00Z",
      finishedAt: "2026-12-09T01:01:00Z",
      git: "abc1234",
      stages: [
        { stage: "preprocessing", model: null, modelLabel: "no model", modelUncertain: false, provider: "unknown", endpoint: "unknown", promptVersion: "unknown", seconds: 1.2, status: "ok" },
        { stage: "classification", model: "gemini-2.5-flash", modelLabel: "gemini-2.5-flash", modelUncertain: false, provider: "google", endpoint: "genai", promptVersion: "v2", seconds: 2.4, status: "ok" },
      ],
    },
  };

  const historyJobs = Array.from({ length: 14 }, (_, idx) => ({
    id: `hist-${idx + 1}`,
    job_id: idx === 0 ? report.jobId : `job-other-${idx + 1}`,
    video_id: `vid-${idx + 1}`,
    status: "completed",
    verdict: "READY",
    must_fix_count: 0,
    platform: "tiktok",
    created_at: `2026-11-${String(28 - idx).padStart(2, "0")}T03:04:00Z`,
    videos: { filename: `video_sample_${idx + 1}.mp4` },
    analysis_jobs: { created_by_email: "media@cosmetics.lk", target_platforms: ["tiktok"] },
  }));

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
  await page.route(/\/api\/analyze\/history(\?.*)?$/, (route) => route.fulfill(json({ jobs: historyJobs, nextCursor: "cursor-2" })));
  await page.route(/\/api\/settings\/qc-ai-findings(\?.*)?$/, (route) => route.fulfill(json({ state: "off" })));
  await page.route(/\/api\/health(\?.*)?$/, (route) => route.fulfill(json({ status: "ok", worker: "online", heartbeatFreshness: "fresh" })));
  await page.route(/\/api\/prediction\/checkpoints(\?.*)?$/, (route) => route.fulfill(json({ success: true, checkpoints: [], statusGrid: [] })));
  await page.route(/\/api\/what-if(\?.*)?$/, (route) => {
    if (route.request().method() === "GET") {
      return route.fulfill(json({
        success: true,
        talentOptions: [],
        timingWindows: [{
          weekday: "Wednesday",
          hour: 20,
          bucket: "Wednesday 20:00-21:00",
          bucket_sri_lanka: "Thu 01:30–02:30 (Sri Lanka time)",
          sample_size: 7,
          timing_score: 1.1,
        }],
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
        competitorPoolSize: 35,
        selectedPool: "competitor",
        selectedPoolSize: 35,
        minSample: 10,
        sampleLabel: "Based on 35 real tiktok posts.",
      },
      scenarios: [
        {
          scenario_name: "Deploy on instagram",
          scenario_type: "platform",
          data_status: "ok",
          baseline_range: { p25: 5000, p50: 8200, p75: 14500 },
          target_range: { p25: 2200, p50: 3600, p75: 6100 },
          target_pool_size: 24,
          comparison_label: "Different audience size, not a gain",
          narrative: "Both ranges include the same adjustments, so they are directly comparable.",
        },
        {
          scenario_name: "Shift Format to ugc_review",
          scenario_type: "format",
          data_status: "no_data_for_format",
          new_val: "ugc_review",
          reason: "No data for this format",
        },
        {
          scenario_name: "Shift Timing to Thu 01:30–02:30 (Sri Lanka time)",
          scenario_type: "timing",
          data_status: "ok",
          p25_views: 5500,
          p50_views: 9020,
          p75_views: 15950,
          delta_p50_pct: 10.0,
          delta_p50_views: 820,
          sample_size: 7,
          timing_score: 1.1,
          narrative: "Based on 7 real posts in Thu 01:30–02:30 (Sri Lanka time).",
        },
      ],
      assumptions: [],
    }));
  });

  await page.goto("/analyzer");
  await expect(page.getByTestId("overall-verdict")).toBeVisible();

  await expect(page.getByTestId("optional-checks-hint")).toHaveText("Off by default");
  await expect(page.getByTestId("optional-check-hint-duration_limit")).toContainText("YouTube Shorts (60s)");

  const historyScroll = page.getByTestId("history-scroll");
  await expect(historyScroll.getByTestId("history-load-more")).toBeVisible();
  const scrollMetrics = await historyScroll.evaluate((el) => ({
    clientHeight: el.clientHeight,
    scrollHeight: el.scrollHeight,
  }));
  expect(scrollMetrics.clientHeight).toBeLessThanOrEqual(605);
  expect(scrollMetrics.scrollHeight).toBeGreaterThan(scrollMetrics.clientHeight);

  await expect(page.getByTestId("forecast-slot")).toContainText("Thu 01:30–02:30 (Sri Lanka time)");

  const whatIf = page.getByTestId("what-if-container");
  await expect(whatIf).not.toContainText("Pre-Production Planner");
  await expect(page.getByTestId("whatif-estimate-strength")).toHaveText("High");
  await expect(page.getByTestId("timing-data-note")).toContainText("Thu 01:30–02:30 (Sri Lanka time)");
  await expect(page.getByTestId("whatif-skipped-formats")).toContainText("Not enough real posts to compare: UGC Real Testimonial.");
  await expect(page.getByTestId("platform-shift-note")).toContainText("Both ranges include the same adjustments");

  await expect(page.getByTestId("timeline-chevron")).toBeVisible();
  await expect(page.getByTestId("video-events-count")).toContainText("Show ");

  const runDetailsCard = page.getByTestId("run-details-card");
  await expect(runDetailsCard).toBeVisible();
  await expect(page.getByTestId("timeline-card").getByTestId("run-details-details")).toHaveCount(0);
  await runDetailsCard.locator("summary").click();
  await expect(page.getByTestId("run-detail-prompt-preprocessing")).toHaveText("-");
  await expect(page.getByTestId("run-detail-prompt-classification")).toHaveText("prompt v2");

  const outDir = path.join(here, "..", "test-results", "stage5-after");
  fs.mkdirSync(outDir, { recursive: true });
  for (const viewport of [{ width: 1440, height: 900 }, { width: 375, height: 812 }]) {
    await page.setViewportSize(viewport);
    await page.waitForTimeout(150);
    await whatIf.scrollIntoViewIfNeeded();
    await whatIf.screenshot({
      path: path.join(outDir, `whatif-${viewport.width}x${viewport.height}.png`),
      animations: "disabled",
    });
    await page.getByTestId("history-card").scrollIntoViewIfNeeded();
    await page.getByTestId("history-card").screenshot({
      path: path.join(outDir, `history-${viewport.width}x${viewport.height}.png`),
      animations: "disabled",
    });
  }
});

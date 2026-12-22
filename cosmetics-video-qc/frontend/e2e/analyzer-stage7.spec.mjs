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
const TINY_JPEG_DATA_URI = "data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' width='56' height='56'><rect width='56' height='56' fill='%23334155'/><circle cx='28' cy='22' r='10' fill='%2394a3b8'/><rect x='14' y='36' width='28' height='14' rx='7' fill='%2394a3b8'/></svg>";
const json = (body, status = 200) => ({ status, contentType: "application/json", body: JSON.stringify(body) });
const VIEWPORTS = [
  { width: 1440, height: 900 },
  { width: 1024, height: 768 },
  { width: 768, height: 1024 },
  { width: 375, height: 812 },
];

test("Stage 7 Post Growth scroll: 1, 3, and 30 rows on both tabs at 1440 and 375", async ({ page }) => {
  const makeMover = (i) => ({
    postId: `comp-${i}`,
    competitor: `Brand ${i}`,
    platform: i % 2 === 0 ? "tiktok" : "instagram",
    from: 100 + i * 10,
    to: 350 + i * 25,
    absolute: 250 + i * 15,
    fromAt: new Date(Date.now() - 21.2 * 24 * 3600 * 1000).toISOString(),
    toAt: new Date(Date.now() - 20 * 24 * 3600 * 1000).toISOString(),
    sparkline: [100, 220, 350 + i * 25],
    checkpoints: { "24h": 250, "72h": null, "7d": null, "30d": null },
  });
  const makeLinked = (i) => ({
    id: `lp-${i}`,
    platform: i % 3 === 0 ? "youtube" : "tiktok",
    autoTracked: i % 3 !== 0,
    filename: `skincare_launch_clip_${i}.mp4`,
    createdAt: "2026-12-01T00:00:00Z",
    p25: 3000,
    p50: 5000,
    p75: 8000,
    checkpoints: { "24h": { views: 4500, rangePosition: "within range" }, "72h": null, "7d": null, "30d": null },
    points: [],
  });

  let compRows = [makeMover(1)];
  let linkedRows = [makeLinked(1)];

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
    postsWithHistory: compRows.length,
    windows: { "7": compRows, "30": [] },
  })));
  await page.route(/\/api\/dashboard\/linked-posts(\?.*)?$/, (route) => route.fulfill(json({
    posts: linkedRows,
    total: linkedRows.length,
  })));
  await page.route(/\/api\/competitors\/posts\/refresh(\?.*)?$/, (route) => route.fulfill(json({ maxItems: 30, maxUsd: 0.25 })));
  await page.route(/\/api\/health(\?.*)?$/, (route) => route.fulfill(json({ status: "ok", worker: "online", heartbeatFreshness: "fresh" })));
  await page.route(/\/api\/product-intel\/dashboard(\?.*)?$/, (route) => route.fulfill(json({ stores: [], recentChanges: [] })));

  // 1 row: no fade
  await page.goto("/");
  await expect(page.getByTestId("growth-row")).toHaveCount(1);
  await expect(page.getByTestId("growth-scroll-fade")).toHaveCount(0);

  // 3 rows: no fade
  compRows = [1, 2, 3].map(makeMover);
  linkedRows = [1, 2, 3].map(makeLinked);
  await page.reload();
  await expect(page.getByTestId("growth-row")).toHaveCount(3);
  await expect(page.getByTestId("growth-scroll-fade")).toHaveCount(0);
  await page.getByTestId("growth-tab-linked").click();
  await expect(page.getByTestId("growth-linked-row")).toHaveCount(3);
  await expect(page.getByTestId("growth-linked-scroll-fade")).toHaveCount(0);

  // 30 rows: scrolls inside card, fade visible on both tabs
  compRows = Array.from({ length: 30 }, (_, i) => makeMover(i + 1));
  linkedRows = Array.from({ length: 30 }, (_, i) => makeLinked(i + 1));
  await page.reload();
  await expect(page.getByTestId("growth-row")).toHaveCount(30);
  await expect(page.getByTestId("growth-scroll-fade")).toBeVisible();
  const compScroll = await page.getByTestId("growth-list-scroll").evaluate((el) => ({
    clientHeight: el.clientHeight,
    scrollHeight: el.scrollHeight,
  }));
  expect(compScroll.clientHeight).toBeLessThanOrEqual(320);
  expect(compScroll.scrollHeight).toBeGreaterThan(compScroll.clientHeight);

  const outDir = path.join(here, "..", "test-results", "stage7-after");
  fs.mkdirSync(outDir, { recursive: true });
  for (const vp of [{ width: 1440, height: 900 }, { width: 375, height: 812 }]) {
    await page.setViewportSize(vp);
    await page.waitForTimeout(100);
    await page.getByTestId("growth-tracker").scrollIntoViewIfNeeded();
    await page.getByTestId("growth-tracker").screenshot({
      path: path.join(outDir, `post-growth-comp-30-${vp.width}x${vp.height}.png`),
      animations: "disabled",
    });
  }

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.getByTestId("growth-tab-linked").click();
  await expect(page.getByTestId("growth-linked-row")).toHaveCount(30);
  await expect(page.getByTestId("growth-linked-scroll-fade")).toBeVisible();
  const linkedScroll = await page.getByTestId("growth-linked-scroll").evaluate((el) => ({
    clientHeight: el.clientHeight,
    scrollHeight: el.scrollHeight,
  }));
  expect(linkedScroll.clientHeight).toBeLessThanOrEqual(230);
  expect(linkedScroll.scrollHeight).toBeGreaterThan(linkedScroll.clientHeight);

  for (const vp of [{ width: 1440, height: 900 }, { width: 375, height: 812 }]) {
    await page.setViewportSize(vp);
    await page.waitForTimeout(100);
    await page.getByTestId("growth-tracker").scrollIntoViewIfNeeded();
    await page.getByTestId("growth-tracker").screenshot({
      path: path.join(outDir, `post-growth-linked-30-${vp.width}x${vp.height}.png`),
      animations: "disabled",
    });
  }
});

test("Stage 7 visual QA: Upload actions, Badges, Presenters card, and Proposed window UTC fix", async ({ page }) => {
  const tiktokPred = {
    id: "run-tt-7",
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
    noveltyRisk: "HIGH",
    calibrationFactor: 1.0,
    timingFit: {
      bucket: "Wednesday 05:00-06:00",
      sample_size: 2,
      avg_engagement_rate_in_bucket: null,
      note: "Not enough data: needs at least 5 posts in Wednesday 05:00-06:00; found 2.",
    },
    narrative: "- **Expected views:** median 8,200 (range 5,000-14,500).",
    publishedPostUrl: null,
    actualCheckpoints: [],
  };

  const report = {
    ...BASE_REPORT,
    jobId: "job-stage7-main",
    verdict: "READY",
    mustFixCount: 0,
    recommendedCount: 0,
    warnings: [],
    findings: [],
    predictionStatus: "UNLOCKED",
    prediction: tiktokPred,
    predictions: { tiktok: tiktokPred, instagram: null, facebook: null, youtube: null },
    presenters: {
      status: "measured",
      presenters: [
        {
          personId: "p-7",
          thumbnail: TINY_JPEG_DATA_URI,
          isPresenter: true,
          matched: true,
          recentCount: 5,
          recentWindow: 5,
          inARow: 5,
          message: "Same presenter detected. For the next video, change the presenter.",
          earlierVideos: [
            { filename: "cosmetic lk camera movement video + edits.mp4", date: "2026-12-06" },
            { filename: "cosmetic lk camera movement video + edits.mp4", date: "2026-12-08" },
            { filename: "cosmetic lk camera movement video + edits.mp4", date: "2026-12-08" },
            { filename: "vitamin_c_serum_demo_final_v2.mp4", date: "2026-12-04" },
            { filename: "night_routine_reel.mp4", date: "2026-12-02" },
            { filename: "unboxing_gift_set_december_campaign.mp4", date: "2026-12-01" },
          ],
          detail: "Seen in 5 of your last 5 videos, 5 in a row.",
          firstSeen: false,
        },
      ],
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
  await page.route(/\/api\/settings\/qc-ai-findings(\?.*)?$/, (route) => route.fulfill(json({ state: "off" })));
  await page.route(/\/api\/health(\?.*)?$/, (route) => route.fulfill(json({ status: "ok", worker: "online", heartbeatFreshness: "fresh" })));
  await page.route(/\/api\/prediction\/checkpoints(\?.*)?$/, (route) => route.fulfill(json({ success: true, checkpoints: [], statusGrid: [] })));
  await page.route(/\/api\/what-if(\?.*)?$/, (route) => route.fulfill(json({
    success: true,
    talentOptions: [],
    timingWindows: [],
    contentTypes: [{ id: "product", label: "Product showcase" }],
    baseline: { dataStatus: "not_enough_data", reason: "stub" },
    scenarios: [],
    assumptions: [],
  })));

  await page.goto("/analyzer");
  await expect(page.getByTestId("overall-verdict")).toBeVisible();

  // Upload actions area
  await expect(page.getByTestId("upload-footer-bar")).toContainText("No video selected");
  await page.getByTestId("optional-check-true_peak_headroom").click();
  await expect(page.getByTestId("optional-check-true_peak_headroom")).toHaveAttribute("aria-pressed", "true");

  // Badges
  await expect(page.getByTestId("quality-summary-badge-poor")).toContainText("1 Poor");
  await expect(page.getByTestId("estimate-strength-value")).toHaveAttribute("data-tone", "green");
  await expect(page.getByTestId("repetition-risk-value")).toHaveAttribute("data-tone", "red");
  await expect(page.getByTestId("calibration-adjustment-value")).toHaveAttribute("data-tone", "neutral");

  // Presenters card
  await expect(page.getByTestId("presenter-seen-chip")).toHaveText("In 5 of your previous 5 videos");
  await expect(page.getByTestId("presenter-streak-chip")).toHaveText("Previous 5 videos in a row");
  await expect(page.getByTestId("presenter-earlier-row")).toHaveCount(3);
  await expect(page.getByTestId("presenter-show-all")).toContainText("Show all (4)");

  // Proposed window UTC fix
  await expect(page.getByTestId("forecast-slot")).toContainText("Wed 10:30–11:30 (Sri Lanka time)");
  await expect(page.getByTestId("forecast-slot")).not.toContainText("Wednesday 05:00-06:00");

  const outDir = path.join(here, "..", "test-results", "stage7-after");
  fs.mkdirSync(outDir, { recursive: true });
  for (const vp of VIEWPORTS) {
    await page.setViewportSize(vp);
    await page.waitForTimeout(120);
    await page.getByTestId("upload-card").scrollIntoViewIfNeeded();
    await page.getByTestId("upload-card").screenshot({
      path: path.join(outDir, `upload-${vp.width}x${vp.height}.png`),
      animations: "disabled",
    });
    await page.getByTestId("presenters-card").scrollIntoViewIfNeeded();
    await page.getByTestId("presenters-card").screenshot({
      path: path.join(outDir, `presenters-${vp.width}x${vp.height}.png`),
      animations: "disabled",
    });
    if (vp.width === 1440 || vp.width === 375) {
      await page.getByTestId("performance-forecast-card").scrollIntoViewIfNeeded();
      await page.getByTestId("performance-forecast-card").screenshot({
        path: path.join(outDir, `forecast-badges-${vp.width}x${vp.height}.png`),
        animations: "disabled",
      });
      await page.getByTestId("technical-quality").scrollIntoViewIfNeeded();
      await page.getByTestId("technical-quality").screenshot({
        path: path.join(outDir, `tech-badges-${vp.width}x${vp.height}.png`),
        animations: "disabled",
      });
    }
  }
});

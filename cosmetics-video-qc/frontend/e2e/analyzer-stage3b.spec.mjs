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

async function mountReport(page, { report, historyJobs = [], onLinkPost = null } = {}) {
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
  await page.route(/\/api\/analyze\/history(\?.*)?$/, (route) => route.fulfill(json({ jobs: historyJobs })));
  await page.route(/\/api\/settings\/qc-ai-findings(\?.*)?$/, (route) => route.fulfill(json({ state: "off" })));
  await page.route(/\/api\/health(\?.*)?$/, (route) => route.fulfill(json({
    status: "ok",
    worker: "online",
    heartbeatFreshness: "fresh",
    onDemandWorker: false,
  })));
  await page.route(/\/api\/prediction\/checkpoints(\?.*)?$/, (route) => route.fulfill(json({ success: true, checkpoints: [], statusGrid: [] })));
  await page.route(/\/api\/prediction\/link-post(\?.*)?$/, async (route) => {
    const body = route.request().postDataJSON();
    if (onLinkPost) {
      const override = onLinkPost(body);
      if (override) return route.fulfill(override);
    }
    return route.fulfill(json({
      success: true,
      predictionRunId: body.predictionRunId,
      publishedPostUrl: body.publishedPostUrl,
      postLinkedAt: "2026-12-09T03:00:00.000Z",
    }));
  });
  await page.route(/\/api\/what-if(\?.*)?$/, (route) => {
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
        p50: 8000,
        p75: 14000,
        confidence: 85,
        ownMatchTier: "content_type",
        competitorMatchTier: "content_type",
        ownPoolSize: 20,
        competitorPoolSize: 40,
        selectedPool: "own",
        selectedPoolSize: 20,
        minSample: 10,
        smallSample: false,
        sampleLabel: "Based on 20 real tiktok posts.",
      },
      scenarios: [],
      assumptions: [],
    }));
  });
  await page.goto("/analyzer");
  await expect(page.getByTestId("overall-verdict")).toBeVisible();
}

test("Stage 3C four forecasts, YouTube insufficient, multi-select linking, lookalike YouTube rejection, and no History PLATFORMS column", async ({ page }) => {
  const tiktokPred = {
    id: "run-tiktok-1",
    platform: "tiktok",
    contentType: "product",
    productCategory: "skincare",
    p25: 5000,
    p50: 8200,
    p75: 14500,
    confidence: 85,
    status: "ok",
    noveltyRisk: "LOW",
    calibrationFactor: 1.0,
    narrative: "TikTok forecast narrative.",
    publishedPostUrl: null,
    actualCheckpoints: [],
  };
  const instagramPred = {
    id: "run-instagram-1",
    platform: "instagram",
    contentType: "product",
    productCategory: "skincare",
    p25: 2200,
    p50: 3600,
    p75: 6100,
    confidence: 85,
    status: "ok",
    noveltyRisk: "MODERATE",
    calibrationFactor: 1.0,
    narrative: "Instagram forecast narrative.",
    publishedPostUrl: null,
    actualCheckpoints: [],
  };
  const facebookPred = {
    id: "run-facebook-1",
    platform: "facebook",
    contentType: "product",
    productCategory: "skincare",
    p25: 1200,
    p50: 2100,
    p75: 3900,
    confidence: 85,
    status: "ok",
    noveltyRisk: "LOW",
    calibrationFactor: 1.0,
    narrative: "Facebook forecast narrative.",
    publishedPostUrl: null,
    actualCheckpoints: [],
  };
  const youtubePred = {
    id: "run-youtube-1",
    platform: "youtube",
    contentType: "product",
    productCategory: "skincare",
    p25: 900,
    p50: 1500,
    p75: 2800,
    confidence: 85,
    status: "ok",
    noveltyRisk: "LOW",
    calibrationFactor: 1.0,
    narrative: "YouTube forecast narrative.",
    publishedPostUrl: null,
    actualCheckpoints: [],
  };

  const linkCalls = [];
  await mountReport(page, {
    report: {
      ...BASE_REPORT,
      mustFixCount: 0,
      recommendedCount: 0,
      verdict: "READY",
      checks: { resolution: "measured" },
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
    },
    historyJobs: [
      {
        id: "hist-1",
        job_id: BASE_REPORT.jobId,
        video_id: "vid-1",
        status: "completed",
        verdict: "READY",
        must_fix_count: 0,
        created_at: "2026-11-23T03:04:00Z",
        videos: { filename: "jade_roller.mp4" },
        analysis_jobs: { created_by_email: "media@cosmetics.lk" },
      },
    ],
    onLinkPost: (body) => {
      linkCalls.push(body);
      if (body.platform === "youtube" && /notyoutube\.com/.test(body.publishedPostUrl)) {
        return json({ error: "URL host (notyoutube.com) does not match this prediction's platform (youtube)." }, 400);
      }
      return null;
    },
  });

  await expect(page.getByTestId("history-table")).not.toContainText("PLATFORMS");

  const card = page.getByTestId("performance-forecast-card");
  await expect(card).toContainText("Expected 7-day views");
  await expect(page.getByTestId("forecast-platform-row-tiktok")).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByTestId("forecast-platform-row-instagram")).toContainText("2,200 - 6,100");
  await expect(page.getByTestId("forecast-platform-row-facebook")).toContainText("1,200 - 3,900");
  await expect(page.getByTestId("forecast-platform-row-youtube")).toContainText("900 - 2,800");
  // All four platforms are tracked automatically now: no "No automatic tracking yet" badge.
  await expect(page.getByTestId("facebook-no-tracking-note")).toHaveCount(0);
  await expect(page.getByTestId("youtube-no-tracking-note")).toHaveCount(0);

  // Single multi-select linking panel: nothing selected by default
  const linkingPanel = page.getByTestId("video-post-linking-panel");
  await expect(linkingPanel).toBeVisible();
  for (const id of ["tiktok", "instagram", "facebook", "youtube"]) {
    await expect(page.getByTestId(`link-platform-chip-${id}`)).toHaveAttribute("aria-pressed", "false");
  }
  await expect(page.getByTestId("post-linking-panel-tiktok")).toHaveCount(0);

  // Select all four chips
  for (const id of ["tiktok", "instagram", "facebook", "youtube"]) {
    await page.getByTestId(`link-platform-chip-${id}`).click();
    await expect(page.getByTestId(`link-platform-chip-${id}`)).toHaveAttribute("aria-pressed", "true");
  }

  // Facebook & YouTube are tracked like TikTok and Instagram: checkpoints grid, no "no tracking" text
  const fbPanel = page.getByTestId("post-linking-panel-facebook");
  const ytPanel = page.getByTestId("post-linking-panel-youtube");
  await expect(fbPanel.getByTestId("checkpoints-grid")).toHaveCount(1);
  await expect(ytPanel.getByTestId("checkpoints-grid")).toHaveCount(1);
  await expect(fbPanel).not.toContainText("No automatic tracking yet");
  await expect(ytPanel).not.toContainText("No automatic tracking yet");

  // Reject lookalike YouTube URL
  await ytPanel.locator('input[type="url"]').fill("https://notyoutube.com/shorts/1");
  await ytPanel.locator('input[type="datetime-local"]').fill("2026-12-08T10:00");
  await ytPanel.getByRole("button", { name: /link published post/i }).click();
  await expect(ytPanel).toContainText("does not match");

  // Link Instagram + Facebook; TikTok stays untouched and linked chips cannot be deselected
  const igPanel = page.getByTestId("post-linking-panel-instagram");
  const ttPanel = page.getByTestId("post-linking-panel-tiktok");
  await igPanel.locator('input[type="url"]').fill("https://www.instagram.com/reel/ABC123/");
  await igPanel.locator('input[type="datetime-local"]').fill("2026-12-08T10:00");
  await igPanel.getByRole("button", { name: /link published post/i }).click();
  await expect(igPanel).toContainText("Video successfully linked");

  await fbPanel.locator('input[type="url"]').fill("https://www.facebook.com/reel/999/");
  await fbPanel.locator('input[type="datetime-local"]').fill("2026-12-08T10:00");
  await fbPanel.getByRole("button", { name: /link published post/i }).click();
  await expect(fbPanel).toContainText("Video successfully linked");
  await expect(fbPanel).not.toContainText("No automatic tracking yet");

  await expect(ttPanel.locator('input[type="url"]')).toHaveValue("");
  // Clicking linked Instagram chip cannot deselect it
  await page.getByTestId("link-platform-chip-instagram").click();
  await expect(page.getByTestId("link-platform-chip-instagram")).toHaveAttribute("aria-pressed", "true");
  expect(linkCalls.map((c) => [c.predictionRunId, c.platform])).toEqual([
    ["run-youtube-1", "youtube"],
    ["run-instagram-1", "instagram"],
    ["run-facebook-1", "facebook"],
  ]);

  const outDir = path.join(here, "..", "test-results", "stage3c-after");
  fs.mkdirSync(outDir, { recursive: true });
  for (const viewport of [{ width: 1440, height: 900 }, { width: 375, height: 812 }]) {
    await page.setViewportSize(viewport);
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.waitForTimeout(150);
    await card.screenshot({
      path: path.join(outDir, `forecast-${viewport.width}x${viewport.height}.png`),
      animations: "disabled",
    });
    await linkingPanel.screenshot({
      path: path.join(outDir, `linking-${viewport.width}x${viewport.height}.png`),
      animations: "disabled",
    });
  }
});

test("Stage 3C YouTube too little data and older single-forecast report disable missing chips", async ({ page }) => {
  const legacyIg = {
    id: "run-legacy-ig",
    platform: "instagram",
    contentType: "product",
    productCategory: "skincare",
    p25: 1800,
    p50: 3100,
    p75: 5200,
    confidence: 85,
    status: "ok",
    noveltyRisk: "LOW",
    calibrationFactor: 1.0,
    narrative: "Legacy Instagram forecast.",
    publishedPostUrl: null,
    actualCheckpoints: [],
  };

  await mountReport(page, {
    report: {
      ...BASE_REPORT,
      mustFixCount: 0,
      recommendedCount: 0,
      verdict: "READY",
      predictionStatus: "UNLOCKED",
      prediction: legacyIg,
      predictions: {
        tiktok: null,
        instagram: legacyIg,
        facebook: null,
        youtube: {
          id: null,
          platform: "youtube",
          status: "insufficient_data",
          reason: "Not enough YouTube posts yet.",
          p25: null,
          p50: null,
          p75: null,
        },
      },
    },
  });

  await expect(page.getByTestId("forecast-platform-row-tiktok")).toContainText("No forecast for this older report");
  await expect(page.getByTestId("forecast-platform-row-instagram")).toContainText("1,800 - 5,200");
  await expect(page.getByTestId("forecast-platform-row-facebook")).toContainText("No forecast for this older report");
  await expect(page.getByTestId("forecast-platform-row-youtube")).toContainText("Not enough data");

  await expect(page.getByTestId("link-platform-chip-tiktok")).toBeDisabled();
  await expect(page.getByTestId("link-platform-chip-tiktok")).toContainText("No forecast for this older report");
  await expect(page.getByTestId("link-platform-chip-facebook")).toBeDisabled();
  await expect(page.getByTestId("link-platform-chip-youtube")).toBeDisabled();
  await expect(page.getByTestId("link-platform-chip-instagram")).toBeEnabled();
});

test("Stage 3C linking panel stays open across the 5s active-jobs poll, has one title, and hides unlinked missed/failed badges", async ({ page }) => {
  const tiktokPred = {
    id: "run-tiktok-poll",
    platform: "tiktok",
    contentType: "product",
    productCategory: "skincare",
    p25: 5000,
    p50: 8200,
    p75: 14500,
    confidence: 85,
    status: "ok",
    noveltyRisk: "LOW",
    calibrationFactor: 1.0,
    publishedPostUrl: null,
    actualCheckpoints: [],
  };

  let activePolls = 0;
  await page.route(/\/api\/analyze\/active(\?.*)?$/, (route) => {
    activePolls += 1;
    return route.fulfill(json({ jobs: [] }));
  });

  await mountReport(page, {
    report: {
      ...BASE_REPORT,
      mustFixCount: 0,
      recommendedCount: 0,
      verdict: "READY",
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

  // Override checkpoints route to return stale missed/failed job statuses on the unlinked run
  await page.route(/\/api\/prediction\/checkpoints(\?.*)?$/, (route) => route.fulfill(json({
    success: true,
    checkpoints: [],
    statusGrid: [
      { checkpoint: "24h", isLogged: false, jobStatus: "missed", dueAt: null, data: null },
      { checkpoint: "72h", isLogged: false, jobStatus: "missed", dueAt: null, data: null },
      { checkpoint: "7d", isLogged: false, jobStatus: "failed", dueAt: null, data: null },
      { checkpoint: "30d", isLogged: false, jobStatus: "cancelled", dueAt: null, data: null },
    ],
  })));

  await page.getByTestId("link-platform-chip-tiktok").click();
  const ttPanel = page.getByTestId("post-linking-panel-tiktok");
  await expect(ttPanel).toBeVisible();

  await ttPanel.locator('input[type="url"]').fill("https://www.tiktok.com/@cosmeticslk/video/999");
  await ttPanel.locator('input[type="datetime-local"]').fill("2026-12-08T10:30");

  // Wait > 6s to span at least one 5s active-jobs poll re-render
  await page.waitForTimeout(6200);
  expect(activePolls).toBeGreaterThanOrEqual(2);

  await expect(ttPanel).toBeVisible();
  await expect(ttPanel.locator('input[type="url"]')).toHaveValue("https://www.tiktok.com/@cosmeticslk/video/999");
  await expect(ttPanel.locator('input[type="datetime-local"]')).toHaveValue("2026-12-08T10:30");

  // Only one main title (embedded row does not duplicate it)
  await expect(page.getByText("Video & Post Performance Linking")).toHaveCount(1);

  // Unlinked run hides missed/failed badges
  const grid = ttPanel.getByTestId("checkpoints-grid");
  await expect(grid).toBeVisible();
  await expect(grid).not.toContainText(/missed|failed|retry|pending/i);

  const outDir = path.join(here, "..", "test-results", "stage3c-fix");
  fs.mkdirSync(outDir, { recursive: true });
  const linkingPanel = page.getByTestId("video-post-linking-panel");
  for (const viewport of [{ width: 1440, height: 900 }, { width: 375, height: 812 }]) {
    await page.setViewportSize(viewport);
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.waitForTimeout(150);
    await linkingPanel.screenshot({
      path: path.join(outDir, `linking-fixed-${viewport.width}x${viewport.height}.png`),
      animations: "disabled",
    });
  }
});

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
const JOB_ID = BASE_REPORT.jobId;
const json = (body) => ({ status: 200, contentType: "application/json", body: JSON.stringify(body) });

async function mountReport(page, { report, onLinkPost = null } = {}) {
  await page.addInitScript((jobId) => {
    window.localStorage.setItem("qc_active_job", JSON.stringify({ jobId, platforms: ["tiktok", "instagram", "facebook"] }));
  }, report.jobId);
  await page.route(new RegExp(`/api/analyze/${report.jobId}/status(\\?.*)?$`), (route) => route.fulfill(json({
    status: "completed",
    currentStage: "completed",
    progressPct: 100,
    createdAt: "2026-11-23T03:04:00Z",
    onDemandWorker: false,
    targetPlatforms: ["tiktok", "instagram", "facebook"],
  })));
  await page.route(new RegExp(`/api/analyze/${report.jobId}/report(\\?.*)?$`), (route) => route.fulfill(json(report)));
  await page.route(/\/api\/analyze\/history(\?.*)?$/, (route) => route.fulfill(json({ jobs: [] })));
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
    if (onLinkPost) onLinkPost(body);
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

test("Stage 3B three forecasts, insufficient platform, and linking Instagram without touching TikTok", async ({ page }) => {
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
    id: null,
    platform: "facebook",
    contentType: "product",
    productCategory: "skincare",
    p25: null,
    p50: null,
    p75: null,
    confidence: null,
    status: "insufficient_data",
    reason: "Not enough real Facebook posts yet.",
    noveltyRisk: "LOW",
    calibrationFactor: 1.0,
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
      },
    },
    onLinkPost: (body) => linkCalls.push(body),
  });

  await expect(page.getByText("TARGET PLATFORMS:")).toHaveCount(0);
  await expect(page.getByTestId("platform-report-tabs")).toHaveCount(0);
  await expect(page.getByTestId("verdict-summary")).toHaveText("The checks that ran found no issues.");

  const card = page.getByTestId("performance-forecast-card");
  await expect(card).toContainText("Expected 7-day views");
  await expect(page.getByTestId("forecast-platform-row-tiktok")).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByTestId("forecast-platform-row-tiktok")).toContainText("5,000 - 14,500");
  await expect(page.getByTestId("forecast-platform-row-tiktok")).toContainText("typical ~8,200");
  await expect(page.getByTestId("forecast-platform-row-instagram")).toContainText("2,200 - 6,100");
  await expect(page.getByTestId("forecast-platform-row-instagram")).toContainText("typical ~3,600");
  await expect(page.getByTestId("forecast-platform-row-facebook")).toContainText("Not enough data");
  await expect(page.getByTestId("facebook-no-tracking-note")).toHaveText("No automatic tracking yet");

  await page.getByTestId("forecast-platform-row-instagram").click();
  await expect(page.getByTestId("forecast-platform-row-instagram")).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByTestId("forecast-narrative")).toContainText("Instagram forecast narrative.");

  await page.getByTestId("forecast-platform-row-facebook").click();
  await expect(page.getByTestId("forecast-locked-reason")).toContainText("Not enough real Facebook posts yet.");

  await page.getByTestId("forecast-platform-row-tiktok").click();

  const ttPanel = page.getByTestId("post-linking-panel-tiktok");
  const igPanel = page.getByTestId("post-linking-panel-instagram");
  await expect(ttPanel).toBeVisible();
  await expect(igPanel).toBeVisible();
  await expect(page.getByTestId("post-linking-panel-facebook")).toHaveCount(0);

  await igPanel.locator('input[type="url"]').fill("https://www.instagram.com/reel/ABC123/");
  await igPanel.locator('input[type="datetime-local"]').fill("2026-12-08T10:00");
  await igPanel.getByRole("button", { name: /link published post/i }).click();

  await expect(igPanel).toContainText("Video successfully linked");
  expect(linkCalls).toHaveLength(1);
  expect(linkCalls[0].predictionRunId).toBe("run-instagram-1");
  expect(linkCalls[0].platform).toBe("instagram");
  await expect(ttPanel.locator('input[type="url"]')).toHaveValue("");

  const outDir = path.join(here, "..", "test-results", "stage3b-after");
  fs.mkdirSync(outDir, { recursive: true });
  for (const viewport of [{ width: 1440, height: 900 }, { width: 375, height: 812 }]) {
    await page.setViewportSize(viewport);
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.waitForTimeout(150);
    await card.screenshot({
      path: path.join(outDir, `forecast-${viewport.width}x${viewport.height}.png`),
      animations: "disabled",
    });
  }
});

test("Stage 3B older single-forecast report shows forecast under its platform and missing note for others", async ({ page }) => {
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
      },
    },
  });

  await expect(page.getByTestId("forecast-platform-row-tiktok")).toContainText("No forecast for this older report");
  await expect(page.getByTestId("forecast-platform-row-instagram")).toContainText("1,800 - 5,200");
  await expect(page.getByTestId("forecast-platform-row-facebook")).toContainText("No forecast for this older report");
  await expect(page.getByTestId("post-linking-panel-instagram")).toBeVisible();
  await expect(page.getByTestId("post-linking-panel-tiktok")).toHaveCount(0);

  await page.getByTestId("forecast-platform-row-tiktok").click();
  await expect(page.getByTestId("forecast-older-report-missing")).toContainText("No forecast for this older report");
});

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

async function mountReport(page, { report, historyJobs = [], whatIfBaseline = null } = {}) {
  await page.addInitScript((jobId) => {
    window.localStorage.setItem("qc_active_job", JSON.stringify({ jobId, platforms: ["tiktok"] }));
  }, report.jobId);
  await page.route(new RegExp(`/api/analyze/${report.jobId}/status(\\?.*)?$`), (route) => route.fulfill(json({
    status: "completed",
    currentStage: "completed",
    progressPct: 100,
    createdAt: "2026-11-23T03:04:00Z",
    onDemandWorker: false,
    targetPlatforms: ["tiktok"],
  })));
  await page.route(new RegExp(`/api/analyze/${report.jobId}/report(\\?.*)?$`), (route) => route.fulfill(json(report)));
  await page.route(/\/api\/analyze\/history(\?.*)?$/, (route) => route.fulfill(json({ jobs: historyJobs })));
  await page.route(/\/api\/settings\/qc-ai-findings(\?.*)?$/, (route) => route.fulfill(json({ state: "on" })));
  await page.route(/\/api\/health(\?.*)?$/, (route) => route.fulfill(json({
    status: "ok",
    worker: "online",
    heartbeatFreshness: "fresh",
    onDemandWorker: false,
  })));
  await page.route(/\/api\/prediction\/checkpoints(\?.*)?$/, (route) => route.fulfill(json({ success: true, checkpoints: [] })));
  await page.route(/\/api\/what-if(\?.*)?$/, (route) => {
    if (route.request().method() === "GET") {
      return route.fulfill(json({
        success: true,
        talentOptions: [],
        timingWindows: [],
      }));
    }
    return route.fulfill(json({
      success: true,
      baseline: whatIfBaseline || {
        dataStatus: "ok",
        platform: "tiktok",
        contentType: "product",
        productCategory: "skincare",
        p25: 3000,
        p50: 5500,
        p75: 9000,
        confidence: 85,
        ownMatchTier: "no_data",
        competitorMatchTier: "content_type",
        ownPoolSize: 0,
        competitorPoolSize: 42,
        selectedPool: "competitor",
        selectedPoolSize: 42,
        minSample: 10,
        smallSample: false,
        sampleLabel: "Based on 42 real tiktok posts (format pool).",
      },
      scenarios: [],
      assumptions: [],
    }));
  });
  await page.goto("/analyzer");
  await expect(page.getByTestId("overall-verdict")).toBeVisible();
}

test("Stage 3 verdict, grouped findings, CTA, AI suggestions order, repetition risk, and What-If tier at desktop and 375px", async ({ page }) => {
  const report = {
    ...BASE_REPORT,
    mustFixCount: 0,
    recommendedCount: 2,
    verdict: "STRATEGIC_REVIEW",
    predictionStatus: "UNLOCKED",
    classification: {
      contentType: "product",
      productCategory: "skincare",
      confidence: 100,
      reasoning: "",
      needsManualReview: false,
    },
    audioLoudness: -14.2,
    audioTruePeak: -1.1,
    findings: [
      {
        id: "f-cta",
        title: "Missing CTA at ending",
        severity: "RECOMMENDED",
        severityLabel: "CHECK",
        category: "brand",
        timestamp: "00:18",
        description: "No closing call to action.",
        recommendation: "Add a clear CTA in the last 3 seconds.",
      },
      {
        id: "f-audio",
        title: "Voice slightly soft",
        severity: "RECOMMENDED",
        severityLabel: "CHECK",
        category: "audio",
        timestamp: "00:05",
        description: "Voice dips under music.",
        recommendation: "Raise voice level.",
      },
    ],
    ctaVerdict: {
      verdict: "unclear",
      conflict: true,
      confidence: "low",
      sources: [
        { source: "narrative", polarity: "present" },
        { source: "qc", polarity: "missing" },
      ],
    },
    prediction: {
      id: "pred-s3",
      platform: "tiktok",
      contentType: "product",
      productCategory: "skincare",
      p25: 3200,
      p50: 5400,
      p75: 8800,
      confidence: 85,
      status: "ok",
      noveltyRisk: "HIGH",
      calibrationFactor: 1.0,
      ownMatchTier: "no_data",
      competitorMatchTier: "content_type",
      ownPoolSize: 0,
      competitorPoolSize: 42,
      selectedPoolSize: 42,
      minSample: 10,
      actualCheckpoints: [],
    },
  };

  await mountReport(page, {
    report,
    historyJobs: [
      {
        id: "hist-1",
        job_id: JOB_ID,
        video_id: "vid-1",
        status: "degraded",
        verdict: "READY",
        must_fix_count: 0,
        platform: "tiktok",
        created_at: "2026-11-23T03:04:00Z",
        videos: { filename: "jade_roller.mp4" },
        analysis_jobs: { created_by_email: "media@cosmetics.lk", target_platforms: ["tiktok"] },
      },
    ],
  });

  await expect(page.getByTestId("verdict-tone-badge")).toHaveCount(0);
  await expect(page.getByTestId("classification-badge")).toHaveText("Product video · Skincare");
  await expect(page.getByTestId("verdict-fix-label")).toHaveText("Must fix");
  await expect(page.getByTestId("verdict-check-label")).toHaveText("To check");
  await expect(page.getByTestId("verdict-check-count")).toHaveCSS("color", "rgb(245, 158, 11)");
  await expect(page.getByTestId("verdict-loudness-value")).toHaveText("Good volume");
  await expect(page.getByTestId("verdict-loudness-detail")).toContainText("-14.2 LUFS");

  await expect(page.getByTestId("findings-card")).toContainText("What to fix before posting");
  await expect(page.getByTestId("cta-status")).toContainText("Call to action: Unclear - check manually");
  await expect(page.getByTestId("cta-conflict-note")).toHaveText("Our checks disagreed");
  await expect(page.getByTestId("cta-status")).not.toContainText("confidence:");
  await expect(page.getByTestId("cta-status")).not.toContainText("narrative=present");

  await expect(page.getByTestId("repetition-risk-value")).toHaveText("HIGH");
  await expect(page.getByTestId("repetition-risk-value")).toHaveCSS("color", "rgb(239, 68, 68)");

  await expect(page.getByTestId("whatif-pool-tier")).toHaveText("Same format");
  await expect(page.getByTestId("history-status-cell").first()).toContainText("Partial");

  const findingsBox = await page.getByTestId("findings-card").boundingBox();
  const aiBox = await page.getByTestId("ai-suggestions").boundingBox();
  expect(aiBox.y).toBeGreaterThan(findingsBox.y + findingsBox.height);

  const outDir = path.join(here, "..", "test-results", "stage3-after");
  fs.mkdirSync(outDir, { recursive: true });
  for (const viewport of [{ width: 1440, height: 900 }, { width: 375, height: 812 }]) {
    await page.setViewportSize(viewport);
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.waitForTimeout(150);
    await page.getByTestId("verdict-card").screenshot({
      path: path.join(outDir, `verdict-${viewport.width}x${viewport.height}.png`),
      animations: "disabled",
    });
    await page.getByTestId("findings-card").screenshot({
      path: path.join(outDir, `findings-${viewport.width}x${viewport.height}.png`),
      animations: "disabled",
    });
  }
});

test("Stage 3 unknown classification, missing repetition risk, and degraded empty findings stay honest", async ({ page }) => {
  const report = {
    ...BASE_REPORT,
    mustFixCount: 0,
    recommendedCount: 0,
    verdict: "READY",
    predictionStatus: "UNLOCKED",
    classification: {
      contentType: null,
      productCategory: null,
      confidence: null,
      reasoning: "",
      needsManualReview: false,
    },
    audioLoudness: null,
    audioTruePeak: null,
    findings: [],
    prediction: {
      id: "pred-s3-null",
      platform: "tiktok",
      contentType: null,
      productCategory: null,
      p25: 1000,
      p50: 2000,
      p75: 3000,
      confidence: null,
      status: "ok",
      noveltyRisk: null,
      calibrationFactor: 1.0,
      actualCheckpoints: [],
    },
  };

  await mountReport(page, { report });

  await expect(page.getByTestId("classification-badge")).toHaveText("Video type unknown");
  await expect(page.getByTestId("verdict-summary")).toContainText("did not run");
  await expect(page.getByTestId("verdict-summary")).not.toContainText("All checks passed");
  await expect(page.getByTestId("verdict-loudness-value")).toHaveText("Not measured");
  await expect(page.getByTestId("findings-empty-detail")).toHaveText("The checks that ran found no issues.");
  await expect(page.getByTestId("findings-empty-degraded-note")).toContainText("did not run");
  await expect(page.getByTestId("repetition-risk-value")).toHaveText("Not checked");
});

/**
 * Run details: readable Sri Lanka times with the elapsed time, and a stage that
 * has a model but no recorded prompt reads "prompt not recorded", never "unknown".
 */
import { test, expect } from "@playwright/test";

const JOB_ID = "job-rd";
const WIDTHS = [
  { width: 1920, height: 1080 },
  { width: 1440, height: 900 },
  { width: 1280, height: 900 },
  { width: 1024, height: 768 },
  { width: 390, height: 844 },
];

const json = (body, status = 200) => ({
  status,
  contentType: "application/json",
  body: JSON.stringify(body),
});

function report() {
  return {
    success: true,
    jobId: JOB_ID,
    videoId: "video-1",
    filename: "123e4567-e89b-12d3-a456-426614174000_blur-heavy-long-filename.mp4",
    verdict: "READY",
    status: "degraded",
    predictionStatus: "UNLOCKED",
    mustFixCount: 0,
    recommendedCount: 3,
    strategicCount: 0,
    findings: [],
    classification: {
      contentType: "product",
      productCategory: "skincare",
      confidence: 41,
      reasoning: "",
      needsManualReview: true,
    },
    prediction: null,
    intelligence: null,
    audioLoudness: -14,
    audioTruePeak: -1,
    videoEvents: [],
    ctaVerdict: null,
    runAudit: {
      startedAt: "2026-12-12T08:42:53.332062+00:00",
      finishedAt: "2026-12-12T08:46:21.712997+00:00",
      git: "abc1234",
      stages: [
        { stage: "preprocessing", status: "ok", model: null, modelLabel: "no model", provider: "unknown", endpoint: "unknown", promptVersion: "unknown", seconds: 18.1 },
        { stage: "ocr", status: "ok", model: "gemini-3.1-pro-preview", modelLabel: "gemini-3.1-pro-preview", provider: "gemini", endpoint: "x", promptVersion: "unknown", seconds: 126.3 },
        { stage: "vision_events", status: "ok", model: "gemini-4-argon", modelLabel: "gemini-4-argon", provider: "gemini", endpoint: "x", promptVersion: "05122e8c", seconds: 36.4 },
      ],
    },
    quality: null,
    qcAiFindings: "off",
    warnings: [{ agent: "ocr" }, { agent: "speech_music" }, { agent: "vision_events" }],
    summary: "Results below are partial.",
  };
}

function historyRow() {
  return {
    id: "report-rd",
    job_id: JOB_ID,
    video_id: "video-1",
    platform: "all",
    verdict: "READY",
    status: "degraded",
    must_fix_count: 0,
    pdf_key: null,
    created_at: "2026-11-12T11:50:00Z",
    videos: { filename: "123e4567-e89b-12d3-a456-426614174000_blur-heavy-long-filename.mp4" },
    analysis_jobs: {
      target_platforms: ["tiktok", "instagram"],
      status: "degraded",
      created_at: "2026-11-12T11:50:00Z",
    },
  };
}

async function openReport(page) {
  await page.addInitScript((jobId) => {
    window.localStorage.setItem("qc_active_job", JSON.stringify({ jobId, platforms: ["tiktok"] }));
  }, JOB_ID);
  await page.route(new RegExp(`/api/analyze/${JOB_ID}/status(\\?.*)?$`), (route) => route.fulfill(json({
    status: "completed",
    currentStage: "completed",
    progressPct: 100,
    createdAt: "2026-11-12T11:50:00Z",
    onDemandWorker: false,
    targetPlatforms: ["tiktok"],
  })));
  await page.route(new RegExp(`/api/analyze/${JOB_ID}/report(\\?.*)?$`), (route) => route.fulfill(json(report())));
  await page.route(/\/api\/analyze\/history(\?.*)?$/, (route) => route.fulfill(json({ jobs: [historyRow()] })));
  await page.route(/\/api\/settings\/qc-ai-findings(\?.*)?$/, (route) => route.fulfill(json({ state: "off" })));
  await page.route(/\/api\/health(\?.*)?$/, (route) => route.fulfill(json({
    status: "ok",
    worker: "online",
    heartbeatFreshness: "fresh",
    onDemandWorker: false,
  })));
  await page.route(/\/api\/prediction\/checkpoints(\?.*)?$/, (route) => route.fulfill(json({ success: true, checkpoints: [] })));
  await page.goto("/analyzer");
  await expect(page.getByTestId("overall-verdict")).toBeVisible();
}


test("Run details show local times, elapsed and an honest prompt label", async ({ page }) => {
  await openReport(page);
  const card = page.locator("details", { hasText: "Run details" });
  await card.scrollIntoViewIfNeeded();
  if (!(await card.evaluate((el) => el.open))) await card.locator("summary").click();
  await expect(card).toContainText("12 Dec 2026, 14:12:53 (Sri Lanka)");
  await expect(card).toContainText("took 3m 28s");
  await expect(card).not.toContainText("T08:42");
  await expect(page.getByTestId("run-detail-prompt-ocr")).toHaveText("prompt not recorded");
  await expect(page.getByTestId("run-detail-prompt-vision_events")).toHaveText("prompt 05122e8c");
  await expect(page.getByTestId("run-detail-prompt-preprocessing")).toHaveText("-");
  for (const viewport of [{ width: 1440, height: 900 }, { width: 820, height: 900 }, { width: 390, height: 844 }]) {
    await page.setViewportSize(viewport);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(overflow, `overflow at ${viewport.width}`).toBeLessThanOrEqual(1);
    await card.screenshot({ path: `test-results/screens/run-details/run-details-${viewport.width}.png`, animations: "disabled" });
  }
});

/**
 * C2 — analyzer layout has no overflow and the stacked cards never touch.
 *
 * The report fixture is degraded with 0 FIX and 3 checks not run, so the
 * verdict card, the partial-results banner, the low-confidence banner and the
 * AI-finders note all render together.
 */
import { test, expect } from "@playwright/test";

const JOB_ID = "job-c2";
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
      startedAt: "2026-11-12T11:50:00Z",
      finishedAt: "2026-11-12T11:56:00Z",
      git: "abc1234",
      stages: [
        { stage: "ocr", status: "failed", model: "test", promptVersion: "v1", seconds: null },
        { stage: "speech_music", status: "degraded", model: "test", promptVersion: "v1", seconds: 12 },
        { stage: "vision_events", status: "degraded", model: "test", promptVersion: "v1", seconds: 21 },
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
    id: "report-c2",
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

function intersects(a, b) {
  return a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
}

test("C2 no overflow and no touching or overlapping layout at five widths", async ({ page }) => {
  await openReport(page);
  await expect(page.getByTestId("verdict-check-count")).toHaveCSS("color", "rgb(245, 158, 11)");

  const targets = [
    ["history-table", "history-scroll"],
    ["verdict-card", "verdict-card"],
    ["partial-results", "incomplete-review-note"],
    ["low-classification", "low-classification-note"],
    ["ai-finders-off", "ai-finders-report-note"],
    ["platform-tabs", "platform-report-tabs"],
  ];
  const verdictParts = [
    "overall-verdict",
    "verdict-tone-badge",
    "classification-badge",
    "verdict-fix-block",
    "verdict-check-block",
    "verdict-loudness",
    "verdict-export",
  ];

  for (const viewport of WIDTHS) {
    await page.setViewportSize(viewport);
    // Element screenshots scroll; reset so every box is measured in one frame.
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.waitForTimeout(120);

    const overflow = await page.evaluate(() => ({
      documentWidth: document.documentElement.scrollWidth,
      bodyWidth: document.body.scrollWidth,
      viewport: window.innerWidth,
    }));
    expect(overflow.documentWidth, `document overflow at ${viewport.width}`).toBeLessThanOrEqual(overflow.viewport + 1);
    expect(overflow.bodyWidth, `body overflow at ${viewport.width}`).toBeLessThanOrEqual(overflow.viewport + 1);

    const boxes = {};
    for (const [name, testId] of targets) {
      const locator = page.getByTestId(testId);
      await expect(locator, `${name} at ${viewport.width}`).toBeVisible();
      const box = await locator.boundingBox();
      expect(box, `${name} has a box at ${viewport.width}`).toBeTruthy();
      expect(box.x, `${name} starts inside the viewport at ${viewport.width}`).toBeGreaterThanOrEqual(-1);
      expect(box.x + box.width, `${name} ends inside the viewport at ${viewport.width}`)
        .toBeLessThanOrEqual(viewport.width + 1);
      boxes[name] = box;
    }

    const names = Object.keys(boxes);
    for (let first = 0; first < names.length; first += 1) {
      for (let second = first + 1; second < names.length; second += 1) {
        expect(
          intersects(boxes[names[first]], boxes[names[second]]),
          `${names[first]} intersects ${names[second]} at ${viewport.width}`,
        ).toBe(false);
      }
    }
    expect(
      boxes["verdict-card"].y - (boxes["history-table"].y + boxes["history-table"].height),
      `history and verdict must not touch at ${viewport.width}`,
    ).toBeGreaterThanOrEqual(8);

    const partBoxes = [];
    for (const testId of verdictParts) {
      const box = await page.getByTestId(testId).boundingBox();
      expect(box, `${testId} box at ${viewport.width}`).toBeTruthy();
      partBoxes.push([testId, box]);
    }
    for (let first = 0; first < partBoxes.length; first += 1) {
      for (let second = first + 1; second < partBoxes.length; second += 1) {
        expect(
          intersects(partBoxes[first][1], partBoxes[second][1]),
          `${partBoxes[first][0]} overlaps ${partBoxes[second][0]} at ${viewport.width}`,
        ).toBe(false);
      }
    }

    for (const [name, testId] of targets) {
      await page.getByTestId(testId).screenshot({
        path: `test-results/screens/c2/${name}-${viewport.width}.png`,
        animations: "disabled",
      });
    }
  }
});

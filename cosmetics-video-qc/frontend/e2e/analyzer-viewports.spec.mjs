/**
 * Analyzer at 1440 / 820 / 390 px: idle and report states have no horizontal overflow and no
 * console errors, page errors or broken images.
 */
import { test, expect } from "@playwright/test";

const JOB_ID = "job-vp";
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
    id: "report-vp",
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

async function openReport(page, withReport = true) {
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
  // The fake Supabase has no tables: answer the two endpoints that would 5xx so a real
  // console error is not hidden in noise.
  await page.route(/\/api\/analyze\/active(\?.*)?$/, (route) => route.fulfill(json({ jobs: [] })));
  await page.route(/\/api\/health\/detail(\?.*)?$/, (route) => route.fulfill(json({ status: "ok", worker: "online", heartbeatFreshness: "fresh", onDemandWorker: false })));
  await page.goto("/analyzer");
  if (withReport) await expect(page.getByTestId("overall-verdict")).toBeVisible();
}


const VIEW_WIDTHS = [1440, 820, 390];

function watch(page) {
  const problems = [];
  page.on("console", (msg) => {
    if (msg.type() === "error" || msg.type() === "warning") problems.push(`console ${msg.type()}: ${msg.text()}`);
  });
  page.on("pageerror", (error) => problems.push(`pageerror: ${error.message}`));
  return problems;
}

async function checkWidths(page, name) {
  for (const width of VIEW_WIDTHS) {
    await page.setViewportSize({ width, height: 900 });
    await page.waitForTimeout(150);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(overflow, `${name} overflows at ${width}`).toBeLessThanOrEqual(1);
    const broken = await page.evaluate(() => [...document.images].filter((img) => img.complete && img.naturalWidth === 0).length);
    expect(broken, `${name} has broken images at ${width}`).toBe(0);
    await page.screenshot({ path: `test-results/screens/analyzer-viewports/${name}-${width}.png`, fullPage: true, animations: "disabled" });
  }
}

test("idle analyzer page fits 1440 / 820 / 390", async ({ page }) => {
  const problems = watch(page);
  await openReport(page, false);
  await expect(page.getByTestId("analyzer-controls")).toBeVisible();
  await checkWidths(page, "idle");
  expect(problems.filter((line) => !/favicon|health|net::ERR/i.test(line)), problems.join("\n")).toEqual([]);
});

test("report view fits 1440 / 820 / 390", async ({ page }) => {
  const problems = watch(page);
  await openReport(page, true);
  await checkWidths(page, "report");
  expect(problems.filter((line) => !/favicon|health|net::ERR/i.test(line)), problems.join("\n")).toEqual([]);
});

test("history table shows every column at 1440 and 820 (no scrolling VERDICT out of view) and is scrollable at 390", async ({ page }) => {
  const problems = watch(page);
  await openReport(page, false);
  const table = page.getByTestId("history-table");
  await expect(table).toBeVisible();
  for (const width of [1440, 820]) {
    await page.setViewportSize({ width, height: 900 });
    await page.waitForTimeout(150);
    const fit = await table.evaluate((el) => {
      const box = el.parentElement;
      const heads = [...el.querySelectorAll("th")].map((th) => {
        const r = th.getBoundingClientRect();
        const c = box.getBoundingClientRect();
        return { text: th.textContent.trim(), inside: r.left >= c.left - 1 && r.right <= c.right + 1 };
      });
      const verdict = el.querySelector(".history-verdict");
      const cell = verdict?.closest("td");
      return {
        scrolls: box.scrollWidth > box.clientWidth + 1,
        heads,
        badgeFits: verdict && cell ? verdict.getBoundingClientRect().width <= cell.getBoundingClientRect().width - 10 : null,
      };
    });
    expect(fit.scrolls, `history table scrolls sideways at ${width}`).toBe(false);
    expect(fit.heads.map((h) => h.text)).toEqual(["DATE", "FILE", "BY", "STATUS", "VERDICT", "MUST-FIX", "RE-CHECK"]);
    expect(fit.heads.every((h) => h.inside), `a history header is outside the card at ${width}`).toBe(true);
    expect(fit.badgeFits, `verdict badge wider than its cell at ${width}`).toBe(true);
    await table.scrollIntoViewIfNeeded();
    await page.screenshot({ path: `test-results/screens/analyzer-viewports/history-${width}.png`, animations: "disabled" });
  }
  // phone: sideways scrolling inside the table box is the design; the page itself must not overflow
  await page.setViewportSize({ width: 390, height: 900 });
  await page.waitForTimeout(150);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(1);
  expect(problems.filter((line) => !/favicon|health|net::ERR/i.test(line)), problems.join("\n")).toEqual([]);
});

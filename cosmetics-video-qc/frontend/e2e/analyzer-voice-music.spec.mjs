/**
 * Audio block of the verdict card: whole-mix loudness is worded as the mix (not "Too quiet"),
 * and voice vs music is shown only when it was really measured. Informational, never a verdict.
 */
import { test, expect } from "@playwright/test";

const JOB_ID = "job-vm";
const VIEWPORTS = [{ width: 1440, height: 900 }, { width: 820, height: 900 }, { width: 390, height: 844 }];

const json = (body, status = 200) => ({
  status,
  contentType: "application/json",
  body: JSON.stringify(body),
});

function report(audioVoiceMusic) {
  return {
    success: true,
    jobId: JOB_ID,
    videoId: "video-1",
    filename: "my-reel.mp4",
    verdict: "READY",
    status: "completed",
    predictionStatus: "UNLOCKED",
    mustFixCount: 0,
    recommendedCount: 0,
    strategicCount: 0,
    findings: [],
    classification: { contentType: "product", productCategory: "skincare", confidence: 90, reasoning: "", needsManualReview: false },
    prediction: null,
    intelligence: null,
    audioLoudness: -18.2,
    audioTruePeak: -2.5,
    audioVoiceMusic,
    videoEvents: [],
    ctaVerdict: null,
    runAudit: null,
    quality: null,
    qcAiFindings: "off",
    warnings: [],
    summary: "",
  };
}

async function openReport(page, audioVoiceMusic) {
  await page.addInitScript((jobId) => {
    window.localStorage.setItem("qc_active_job", JSON.stringify({ jobId, platforms: ["tiktok"] }));
  }, JOB_ID);
  await page.route(new RegExp(`/api/analyze/${JOB_ID}/status(\\?.*)?$`), (route) => route.fulfill(json({
    status: "completed", currentStage: "completed", progressPct: 100, createdAt: "2026-11-12T11:50:00Z",
    onDemandWorker: false, targetPlatforms: ["tiktok"],
  })));
  await page.route(new RegExp(`/api/analyze/${JOB_ID}/report(\\?.*)?$`), (route) => route.fulfill(json(report(audioVoiceMusic))));
  await page.route(/\/api\/analyze\/history(\?.*)?$/, (route) => route.fulfill(json({ jobs: [] })));
  await page.route(/\/api\/analyze\/active(\?.*)?$/, (route) => route.fulfill(json({ jobs: [] })));
  await page.route(/\/api\/settings\/qc-ai-findings(\?.*)?$/, (route) => route.fulfill(json({ state: "off" })));
  await page.route(/\/api\/health\/detail(\?.*)?$/, (route) => route.fulfill(json({ status: "ok" })));
  await page.route(/\/api\/health(\?.*)?$/, (route) => route.fulfill(json({
    status: "ok", worker: "online", heartbeatFreshness: "fresh", onDemandWorker: false,
  })));
  await page.route(/\/api\/prediction\/checkpoints(\?.*)?$/, (route) => route.fulfill(json({ success: true, checkpoints: [] })));
  await page.goto("/analyzer");
  await expect(page.getByTestId("verdict-loudness")).toBeVisible();
}

async function checkViewports(page, name) {
  for (const viewport of VIEWPORTS) {
    await page.setViewportSize(viewport);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(overflow, `overflow at ${viewport.width}`).toBeLessThanOrEqual(1);
    await page.getByTestId("verdict-card").screenshot({
      path: `test-results/screens/voice-music/${name}-${viewport.width}.png`, animations: "disabled",
    });
  }
}

test("a measured voice shows the gap and how often music competes", async ({ page }) => {
  await openReport(page, { voicePresent: true, voiceActivePct: 80.6, gapDb: 4.9, within6Pct: 34.3 });
  await expect(page.getByTestId("verdict-loudness-value")).toHaveText("Mix below range");
  await expect(page.getByTestId("verdict-loudness-detail")).toContainText("-18.2 LUFS");
  const block = page.getByTestId("verdict-voice-music");
  await expect(block).toContainText("Voice 4.9 dB above the music");
  await expect(block).toContainText("Music within 6 dB of the voice for 34% of speech");
  await expect(block).toHaveAttribute("title", /Informational, not a pass\/fail check/);
  await checkViewports(page, "measured");
});

test("music louder than the voice is stated plainly", async ({ page }) => {
  await openReport(page, { voicePresent: true, voiceActivePct: 60, gapDb: -2.5, within6Pct: 90 });
  await expect(page.getByTestId("verdict-voice-music")).toContainText("Music 2.5 dB louder than the voice");
});

test("a clip with no voice says so and shows no levels", async ({ page }) => {
  await openReport(page, { voicePresent: false, voiceActivePct: 0, gapDb: null, within6Pct: null });
  const block = page.getByTestId("verdict-voice-music");
  await expect(block).toHaveText("No voice detected");
  await checkViewports(page, "no-voice");
});

test("not measured shows nothing about voice vs music", async ({ page }) => {
  await openReport(page, null);
  await expect(page.getByTestId("verdict-voice-music")).toHaveCount(0);
  await expect(page.getByTestId("verdict-loudness-value")).toHaveText("Mix below range");
});

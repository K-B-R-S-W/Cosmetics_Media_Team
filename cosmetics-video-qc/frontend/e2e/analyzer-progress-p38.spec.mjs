/**
 * Part 1 — the Analyzer progress rail must never move backwards when the
 * backend reports the real stage names, including qc_checks (previously index 0).
 */
import { test, expect } from "@playwright/test";

const SEQUENCE = [
  { stage: "preprocessing", label: "Preprocessing", progressPct: 15 },
  { stage: "speech_music", label: "Transcription", progressPct: 30 },
  { stage: "classification", label: "Vision Analysis", progressPct: 45 },
  { stage: "vision_events", label: "Vision Analysis", progressPct: 65 },
  { stage: "qc_checks", label: "QC Judging", progressPct: 70 },
  { stage: "qc_judge", label: "QC Judging", progressPct: 75 },
  { stage: "intelligence", label: "Competitive Context", progressPct: 85 },
  { stage: "prediction", label: "Prediction", progressPct: 90 },
  { stage: "reporting", label: "Final Report", progressPct: 95 },
];

const VIEWPORTS = [
  { width: 1440, height: 900 },
  { width: 1024, height: 768 },
  { width: 390, height: 844 },
];

test("the stage rail follows every backend stage forward and never backwards", async ({ page }) => {
  await page.addInitScript(() => {
    window.localStorage.setItem("qc_active_job", JSON.stringify({ jobId: "job-progress", platforms: ["tiktok"] }));
  });

  // Each status response waits for the test to release it, so no stage is skipped
  // even when React Strict Mode fires the first poll twice.
  const gates = [];
  let index = 0;
  await page.route(/\/api\/analyze\/job-progress\/status(\?.*)?$/, async (route) => {
    await new Promise((resolve) => gates.push(resolve));
    const step = SEQUENCE[Math.min(index, SEQUENCE.length - 1)];
    index += 1;
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        status: "running",
        currentStage: step.stage,
        progressPct: step.progressPct,
        targetPlatforms: ["tiktok"],
      }),
    });
  });
  await page.route(/\/api\/analyze\/history(\?.*)?$/, (route) => route.fulfill({
    status: 200,
    contentType: "application/json",
    body: JSON.stringify({ jobs: [] }),
  }));
  await page.goto("/analyzer");

  const seen = [];
  for (const [stepIndex, step] of SEQUENCE.entries()) {
    await expect.poll(() => gates.length, { timeout: 12_000 }).toBeGreaterThan(0);
    gates.shift()();
    await expect(page.getByText(`Active Analysis in Progress: ${step.label}`)).toBeVisible({ timeout: 8_000 });
    const percentText = await page.locator("text=/^\\d+%$/").first().textContent();
    const percent = Number(String(percentText).replace("%", ""));
    seen.push(percent);
    if (stepIndex === 4) {
      for (const viewport of VIEWPORTS) {
        await page.setViewportSize(viewport);
        await page.getByText("Active Analysis in Progress: QC Judging").scrollIntoViewIfNeeded();
        await page.waitForTimeout(80);
        await page.screenshot({
          path: `test-results/screens/part1/qc-checks-${viewport.width}x${viewport.height}.png`,
          animations: "disabled",
        });
      }
      await page.setViewportSize({ width: 1440, height: 900 });
    }
  }
  for (let i = 1; i < seen.length; i += 1) {
    expect(seen[i], `progress went backwards at step ${i}`).toBeGreaterThanOrEqual(seen[i - 1]);
  }
  expect(seen.every((value) => Number.isFinite(value))).toBe(true);
});

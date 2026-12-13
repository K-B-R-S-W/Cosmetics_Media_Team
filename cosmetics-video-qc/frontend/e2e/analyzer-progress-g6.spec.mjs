/**
 * V4 G6 — the progress rail checks Upload at 0%, marks only earlier stages done,
 * keeps the current stage spinning, never moves backwards, and creeps toward the
 * next worker milestone without reaching it. All polling is mocked.
 */
import { test, expect } from "@playwright/test";

const SEQUENCE = [
  { stage: "queued", label: "Preprocessing", progressPct: 0 },
  { stage: "speech_music", label: "Transcription", progressPct: 30 },
  { stage: "vision_events", label: "Vision Analysis", progressPct: 65 },
  { stage: "qc_judge", label: "QC Judging", progressPct: 75 },
];

const VIEWPORTS = [
  { width: 1440, height: 900 },
  { width: 1024, height: 768 },
  { width: 390, height: 844 },
];

test("G6 progress rail checks Upload, spins the current stage, and creeps forward", async ({ page }) => {
  await page.addInitScript(() => {
    window.localStorage.setItem(
      "qc_active_job",
      JSON.stringify({ jobId: "job-g6", platforms: ["tiktok"] }),
    );
  });

  const gates = [];
  let index = 0;
  await page.route(/\/api\/analyze\/job-g6\/status(\?.*)?$/, async (route) => {
    await new Promise((resolve) => gates.push(resolve));
    const step = SEQUENCE[Math.min(index, SEQUENCE.length - 1)];
    index += 1;
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        status: step.stage === "queued" ? "queued" : "running",
        currentStage: step.stage,
        progressPct: step.progressPct,
        createdAt: "2026-11-12T06:00:00.000Z",
        targetPlatforms: ["tiktok"],
      }),
    });
  });
  await page.route(/\/api\/analyze\/history(\?.*)?$/, (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ jobs: [], degraded: false }),
    }),
  );

  await page.goto("/analyzer");
  await expect(page.getByTestId("analysis-progress-panel")).toBeVisible();

  const seen = [];
  const readPercent = async () => {
    const text = await page.getByTestId("analysis-progress-pct").textContent();
    return Number(String(text).replace("%", ""));
  };

  for (const [stepIndex, step] of SEQUENCE.entries()) {
    await expect.poll(() => gates.length, { timeout: 12_000 }).toBeGreaterThan(0);
    gates.shift()();
    await expect(
      page.getByText(`Active Analysis in Progress: ${step.label}`),
    ).toBeVisible({ timeout: 8_000 });

    if (step.stage === "queued") {
      await expect(page.getByTestId("stage-circle-0")).toHaveAttribute("data-state", "done");
      await expect(page.getByTestId("stage-circle-1")).toHaveAttribute("data-state", "active");
      await expect(page.getByTestId("stage-circle-3")).toHaveAttribute("data-state", "pending");
    }

    const first = await readPercent();
    await page.waitForTimeout(700);
    const second = await readPercent();
    // The bar fills only the active stage's slice of the rail (8 equal slices).
    const stageNo = ["Upload", "Preprocessing", "Transcription", "Vision Analysis", "QC Judging", "Competitive Context", "Prediction", "Final Report"].indexOf(step.label);
    const barPct = await page.getByTestId("analysis-progress-bar").evaluate((el) => {
      return (el.getBoundingClientRect().width / el.parentElement.getBoundingClientRect().width) * 100;
    });
    expect(barPct, `bar for ${step.label}`).toBeGreaterThanOrEqual((stageNo / 8) * 100 - 0.5);
    expect(barPct, `bar for ${step.label}`).toBeLessThan(((stageNo + 1) / 8) * 100);
    seen.push(first, second);
    expect(second).toBeGreaterThanOrEqual(first);
    expect(second).toBeLessThan(stepIndex === 0 ? 15 : SEQUENCE[stepIndex + 1]?.progressPct ?? 100);

    if (step.stage === "vision_events") {
      await expect(page.getByTestId("stage-circle-0")).toHaveAttribute("data-state", "done");
      await expect(page.getByTestId("stage-circle-2")).toHaveAttribute("data-state", "done");
      await expect(page.getByTestId("stage-circle-3")).toHaveAttribute("data-state", "active");
      for (const viewport of VIEWPORTS) {
        await page.setViewportSize(viewport);
        await page.getByTestId("analysis-progress-panel").scrollIntoViewIfNeeded();
        await page.waitForTimeout(120);
        // All eight stage circles sit on ONE row at every width and inside the bar's width, so the
        // single bar above them points at the right circle (two rows of four on a phone did not).
        const rail = await page.evaluate(() => {
          const circles = [...document.querySelectorAll('[data-testid^="stage-circle-"]')].map((el) => el.getBoundingClientRect());
          const bar = document.querySelector('[data-testid="analysis-progress-bar"]').parentElement.getBoundingClientRect();
          return { tops: circles.map((c) => Math.round(c.top)), left: circles[0].left, right: circles[7].right, barLeft: bar.left, barRight: bar.right };
        });
        // 2 px of slack: the active circle pulses (a scale animation shifts its top by a pixel)
        expect(Math.max(...rail.tops) - Math.min(...rail.tops), `stage circles are on more than one row at ${viewport.width}`).toBeLessThanOrEqual(2);
        expect(rail.left, `rail starts left of the bar at ${viewport.width}`).toBeGreaterThanOrEqual(rail.barLeft - 1);
        expect(rail.right, `rail ends right of the bar at ${viewport.width}`).toBeLessThanOrEqual(rail.barRight + 1);
        await page.screenshot({
          path: `test-results/screens/g6/progress-${viewport.width}x${viewport.height}.png`,
          animations: "disabled",
        });
      }
      await page.setViewportSize({ width: 1440, height: 900 });
    }
  }

  for (let i = 1; i < seen.length; i += 1) {
    expect(seen[i], `progress went backwards at sample ${i}`).toBeGreaterThanOrEqual(seen[i - 1]);
  }
  expect(seen.every((value) => Number.isFinite(value))).toBe(true);
});

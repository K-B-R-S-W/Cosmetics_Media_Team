/**
 * V1 Part 2 — team-wide AI finders toggle, confirm-on, error state and report note.
 */
import { test, expect } from "@playwright/test";

const VIEWPORTS = [
  { width: 1440, height: 900 },
  { width: 1024, height: 768 },
  { width: 390, height: 844 },
];

const REPORT = {
  success: true,
  jobId: "job-1",
  filename: "clip.mp4",
  verdict: "READY",
  status: "completed",
  predictionStatus: "UNLOCKED",
  mustFixCount: 0,
  recommendedCount: 0,
  strategicCount: 0,
  findings: [],
  classification: { contentType: "product", confidence: 91 },
  prediction: null,
  intelligence: { noveltyScore: 80, presenterCluster: "Cluster_01" },
  audioLoudness: null,
  audioTruePeak: null,
  videoEvents: [],
  ctaVerdict: null,
  runAudit: null,
  quality: null,
  warnings: [],
  summary: "Measured checks completed.",
};

async function mount(page, { initial = "off", failSave = false, reportState = "off" } = {}) {
  let state = initial;
  await page.route(/\/api\/settings\/qc-ai-findings$/, async (route) => {
    if (route.request().method() === "GET") {
      return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ state }) });
    }
    if (failSave) {
      return route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ error: "Could not save setting" }) });
    }
    const body = route.request().postDataJSON();
    state = body.state;
    return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ state }) });
  });
  await page.route(/\/api\/analyze\/history(\?.*)?$/, (route) => route.fulfill({
    status: 200,
    contentType: "application/json",
    body: JSON.stringify({
      jobs: [{
        id: "report-1",
        job_id: "job-1",
        video_id: "video-1",
        status: "completed",
        verdict: "READY",
        must_fix_count: 0,
        created_at: "2026-11-11T10:00:00Z",
        videos: { filename: "clip.mp4" },
        analysis_jobs: { target_platforms: ["tiktok"] },
      }],
    }),
  }));
  await page.route(/\/api\/analyze\/job-1\/report$/, (route) => route.fulfill({
    status: 200,
    contentType: "application/json",
    body: JSON.stringify({ ...REPORT, qcAiFindings: reportState }),
  }));
  await page.goto("/analyzer");
  await expect(page.getByTestId("ai-finders-toggle")).toBeEnabled();
  await expect(page.getByTestId("ai-finders-state")).toHaveCount(0);
}

async function shot(page, name, target = page.getByTestId("ai-finders-card"), { scroll = true } = {}) {
  for (const viewport of VIEWPORTS) {
    await page.setViewportSize(viewport);
    if (scroll) {
      await target.scrollIntoViewIfNeeded();
    } else {
      await page.evaluate(() => window.scrollTo(0, 0));
    }
    await page.waitForTimeout(80);
    await page.screenshot({ path: `test-results/screens/part2/${name}-${viewport.width}x${viewport.height}.png`, animations: "disabled" });
  }
  await page.setViewportSize({ width: 1440, height: 900 });
}

test("off -> confirm on -> off, and the confirm text is exact", async ({ page }) => {
  await mount(page, { initial: "off" });
  await expect(page.getByTestId("ai-finders-toggle")).toHaveAttribute("aria-checked", "false");

  await page.getByTestId("ai-finders-toggle").click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText("AI finders add extra model calls (brand, audio, visual review), so each analysis is slower and costs more. They can add AI-written issues that are not measured checks. Applies to new analyses only.");
  await shot(page, "confirm-on", dialog, { scroll: false });

  await dialog.getByRole("button", { name: "Turn on" }).click();
  await expect(page.getByTestId("ai-finders-toggle")).toHaveAttribute("aria-checked", "true");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await shot(page, "on");

  await page.getByTestId("ai-finders-toggle").click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.getByTestId("ai-finders-toggle")).toHaveAttribute("aria-checked", "false");
  await shot(page, "off");
});

test("a failed save shows an error and keeps the old state", async ({ page }) => {
  await mount(page, { initial: "off", failSave: true });
  await page.getByTestId("ai-finders-toggle").click();
  await page.getByRole("dialog").getByRole("button", { name: "Turn on" }).click();
  await expect(page.getByTestId("ai-finders-error")).toContainText("Could not save setting");
  await expect(page.getByTestId("ai-finders-toggle")).toHaveAttribute("aria-checked", "false");
  await shot(page, "save-error", page.getByRole("dialog"), { scroll: false });
});

test("the report shows the off note only when qc_ai_findings is off", async ({ page }) => {
  await mount(page, { initial: "off", reportState: "off" });
  await page.getByText("clip.mp4").click();
  await expect(page.getByTestId("ai-finders-report-note")).toContainText("AI review finders are off: only measured checks create issues.");
  await shot(page, "report-note-off", page.getByTestId("ai-finders-report-note"));
});

test("an on report shows no off note", async ({ page }) => {
  await mount(page, { initial: "on", reportState: "on" });
  await page.getByText("clip.mp4").click();
  await expect(page.getByText("Overall Verdict:")).toBeVisible();
  await expect(page.getByTestId("ai-finders-report-note")).toHaveCount(0);
  await shot(page, "report-note-on", page.getByText("Overall Verdict:").first());
});

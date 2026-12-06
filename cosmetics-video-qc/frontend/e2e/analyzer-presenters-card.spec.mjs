import { test, expect } from "@playwright/test";

const TINY_JPEG_DATA_URI =
  "data:image/jpeg;base64,/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=";

const BASE_REPORT = {
  success: true,
  jobId: "job-presenter-1",
  filename: "reel_natali.mp4",
  verdict: "READY",
  status: "completed",
  predictionStatus: "UNLOCKED",
  mustFixCount: 0,
  recommendedCount: 0,
  strategicCount: 0,
  findings: [],
  checks: { silence: "measured", sustained_soft: "measured" },
  classification: { contentType: "product", confidence: 92 },
  prediction: null,
  intelligence: { noveltyScore: 84, presenterCluster: "Cluster_01" },
  audioLoudness: null,
  audioTruePeak: null,
  videoEvents: [],
  ctaVerdict: null,
  runAudit: null,
  quality: null,
  warnings: [],
  summary: "Measured checks completed.",
};

async function openMockReport(page, reportOverrides) {
  await page.route(/\/api\/settings\/qc-ai-findings$/, (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ state: "off" }),
    }),
  );
  await page.route(/\/api\/analyze\/history(\?.*)?$/, (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        jobs: [
          {
            id: "report-presenter-1",
            job_id: "job-presenter-1",
            video_id: "video-presenter-1",
            status: "completed",
            verdict: "READY",
            must_fix_count: 0,
            created_at: "2026-12-06T00:00:00Z",
            videos: { filename: "reel_natali.mp4" },
            analysis_jobs: { target_platforms: ["tiktok"] },
          },
        ],
      }),
    }),
  );
  await page.route(/\/api\/analyze\/job-presenter-1\/report$/, (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ ...BASE_REPORT, ...reportOverrides }),
    }),
  );

  await page.goto("/analyzer");
  await page.getByText("reel_natali.mp4").first().click();
  await expect(page.getByText("Overall Verdict:")).toBeVisible();
}

test("shows Presenters card with thumbnail, message, and detail for a repeating presenter", async ({ page }) => {
  await openMockReport(page, {
    presenters: {
      status: "measured",
      presenters: [
        {
          personId: "p-1",
          thumbnail: TINY_JPEG_DATA_URI,
          secondsOnScreen: 24,
          shareOfVideo: 0.6,
          isPresenter: true,
          matched: true,
          recentCount: 2,
          recentWindow: 3,
          inARow: 1,
          message: "Same presenter detected. For the next video, change the presenter.",
          detail: "Seen in 2 of your last 3 videos (v3.mp4, 2026-12-05; v1.mp4, 2026-12-03), 1 in a row.",
          firstSeen: false,
        },
      ],
    },
  });

  const card = page.getByTestId("presenters-card");
  await expect(card).toBeVisible();
  await expect(card.locator("img")).toBeVisible();
  await expect(card).toContainText("Same presenter detected. For the next video, change the presenter.");
  await expect(card).toContainText("Seen in 2 of your last 3 videos (v3.mp4, 2026-12-05; v1.mp4, 2026-12-03), 1 in a row.");
  await expect(card).not.toContainText("Person 1");
});

test("hides Presenters card when presenter is first-time", async ({ page }) => {
  await openMockReport(page, {
    presenters: {
      status: "measured",
      presenters: [
        {
          personId: "p-new",
          thumbnail: TINY_JPEG_DATA_URI,
          secondsOnScreen: 18,
          shareOfVideo: 0.5,
          isPresenter: true,
          matched: false,
          recentCount: 0,
          recentWindow: 2,
          inARow: 0,
          message: null,
          detail: null,
          firstSeen: true,
        },
      ],
    },
  });

  await expect(page.getByTestId("presenters-card")).toHaveCount(0);
  await expect(page.getByTestId("presenter-warning-note")).toHaveCount(0);
});

test("shows non-verdict presenter_failure note without flipping verdict to Incomplete review", async ({ page }) => {
  await openMockReport(page, {
    status: "degraded",
    presenters: {
      status: "failed",
      presenters: [],
    },
    warnings: [
      {
        agent: "presenter",
        stage: "presenter",
        warning_type: "presenter_failure",
        message: "Presenter tracking could not run: models missing",
      },
    ],
  });

  await expect(page.getByTestId("presenters-card")).toHaveCount(0);
  await expect(page.getByTestId("presenter-warning-note")).toBeVisible();
  await expect(page.getByTestId("presenter-warning-note")).toContainText(
    "Presenter tracking could not run: models missing",
  );
  await expect(page.getByText("Incomplete review")).toHaveCount(0);
});

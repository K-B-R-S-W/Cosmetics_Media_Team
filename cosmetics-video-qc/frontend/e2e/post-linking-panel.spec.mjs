import { test, expect } from "@playwright/test";

const JOB_A = "11111111-1111-4111-8111-11111111111a";
const JOB_B = "22222222-2222-4222-8222-22222222222b";

const json = (body, status = 200) => ({
  status,
  contentType: "application/json",
  body: JSON.stringify(body),
});

function makeReport({ jobId, filename, runId, platform, publishedPostUrl = null, postLinkedAt = null }) {
  return {
    success: true,
    jobId,
    videoId: `vid-${jobId}`,
    filename,
    verdict: "READY",
    status: "completed",
    predictionStatus: "UNLOCKED",
    mustFixCount: 0,
    recommendedCount: 0,
    strategicCount: 0,
    findings: [],
    classification: { contentType: "product", productCategory: "skincare", confidence: 90, reasoning: "", needsManualReview: false },
    prediction: {
      id: runId,
      platform,
      contentType: "product",
      productCategory: "skincare",
      p25: 10000,
      p50: 20000,
      p75: 35000,
      confidence: 85,
      calibrationFactor: 1,
      benchmarkOwn: 0,
      benchmarkCompetitor: 0,
      presenterClusterId: null,
      presenterSpreadMultiplier: 1.0,
      isNewPresenter: false,
      isLegacyFallback: false,
      noveltyScore: 85,
      noveltyRisk: "LOW",
      timingScore: 1,
      timingNote: "",
      narrative: "Forecast summary.",
      positiveSignals: [],
      negativeSignals: [],
      publishedPostUrl,
      publishedPlatformPostId: null,
      postLinkedAt,
      actualCheckpoints: [],
    },
    intelligence: { noveltyScore: 85, presenterCluster: null },
    audioLoudness: null,
    audioTruePeak: null,
    videoEvents: [],
    ctaVerdict: null,
    runAudit: { startedAt: null, finishedAt: null, git: null, stages: [] },
    quality: null,
    qcAiFindings: "off",
    warnings: [],
    summary: "Analysis completed.",
  };
}

test("PostLinkingPanel shows platform badge, empty required publish date, and resets across saved reports", async ({ page }) => {
  await page.addInitScript((jobId) => {
    window.localStorage.setItem("qc_active_job", JSON.stringify({ jobId, platforms: ["instagram"] }));
  }, JOB_A);

  await page.route("**/api/analyze/active**", (route) => route.fulfill(json({ jobs: [] })));
  await page.route("**/api/analyze/history**", (route) =>
    route.fulfill(
      json({
        success: true,
        jobs: [
          {
            jobId: JOB_A,
            videoId: `vid-${JOB_A}`,
            filename: "report-a-linked.mp4",
            verdict: "READY",
            status: "completed",
            createdAt: "2026-12-01T10:00:00.000Z",
            targetPlatforms: ["instagram"],
            mustFixCount: 0,
          },
          {
            jobId: JOB_B,
            videoId: `vid-${JOB_B}`,
            filename: "report-b-unlinked.mp4",
            verdict: "READY",
            status: "completed",
            createdAt: "2026-12-02T10:00:00.000Z",
            targetPlatforms: ["tiktok"],
            mustFixCount: 0,
          },
        ],
      })
    )
  );
  await page.route(`**/api/analyze/${JOB_A}/status**`, (route) =>
    route.fulfill(json({ status: "completed", currentStage: "completed", progressPct: 100, createdAt: "2026-12-01T10:00:00.000Z" }))
  );
  await page.route(`**/api/analyze/${JOB_B}/status**`, (route) =>
    route.fulfill(json({ status: "completed", currentStage: "completed", progressPct: 100, createdAt: "2026-12-02T10:00:00.000Z" }))
  );
  await page.route(`**/api/analyze/${JOB_A}/report**`, (route) =>
    route.fulfill(
      json(
        makeReport({
          jobId: JOB_A,
          filename: "report-a-linked.mp4",
          runId: "run-a",
          platform: "instagram",
          publishedPostUrl: "https://www.instagram.com/reel/SAVED_A/",
          postLinkedAt: "2026-12-01T11:00:00.000Z",
        })
      )
    )
  );
  await page.route(`**/api/analyze/${JOB_B}/report**`, (route) =>
    route.fulfill(
      json(
        makeReport({
          jobId: JOB_B,
          filename: "report-b-unlinked.mp4",
          runId: "run-b",
          platform: "tiktok",
          publishedPostUrl: null,
          postLinkedAt: null,
        })
      )
    )
  );
  await page.route("**/api/prediction/checkpoints**", (route) =>
    route.fulfill(json({ success: true, statusGrid: [] }))
  );
  await page.route("**/api/what-if**", (route) =>
    route.fulfill(json({ success: true, talentOptions: [], baseline: null, alternatives: [] }))
  );

  await page.goto("/analyzer");

  const badge = page.getByTestId("linking-platform-badge");
  await expect(badge).toHaveText("Instagram");
  await expect(page.getByText("https://www.instagram.com/reel/SAVED_A/")).toBeVisible();

  await page.getByText("report-b-unlinked.mp4").click();

  await expect(page.getByText("https://www.instagram.com/reel/SAVED_A/")).toHaveCount(0);
  await page.getByTestId("link-platform-chip-tiktok").click();

  await expect(badge).toHaveText("TikTok");

  const dtInput = page.locator('input[type="datetime-local"]');
  await expect(dtInput).toBeVisible();
  await expect(dtInput).toHaveValue("");
  await expect(dtInput).toHaveAttribute("required", "");
});

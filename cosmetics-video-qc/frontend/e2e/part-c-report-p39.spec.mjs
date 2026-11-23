import { test, expect } from "@playwright/test";
import { shotAtAllViewports } from "./support/shots.mjs";

const JOB_ID = "job-c";
const SAMPLE_NARRATIVE =
  "**Strong opening:** The product reveal lands in the first two seconds. - " +
  "**Audience fit:** Skincare buyers aged 25-34 respond to the proof point. - " +
  "**Timing:** The 87.2th percentile falls on Wednesday evening.";

const json = (body, status = 200) => ({
  status,
  contentType: "application/json",
  body: JSON.stringify(body),
});

function prediction(narrative) {
  return {
    id: "pred-1",
    platform: "tiktok",
    contentType: "product",
    productCategory: "skincare",
    p25: 1200,
    p50: 4500,
    p75: 12000,
    confidence: 85,
    calibrationFactor: 1,
    benchmarkOwn: 0,
    benchmarkCompetitor: 0,
    presenterClusterId: null,
    presenterSpreadMultiplier: 1,
    isNewPresenter: false,
    isLegacyFallback: false,
    noveltyScore: 85,
    noveltyRisk: "LOW",
    timingScore: 1,
    timingNote: "",
    narrative,
    positiveSignals: [],
    negativeSignals: [],
    publishedPostUrl: null,
    publishedPlatformPostId: null,
    postLinkedAt: null,
    actualCheckpoints: [],
  };
}

function report(overrides = {}) {
  return {
    success: true,
    jobId: JOB_ID,
    videoId: "video-1",
    filename: "clip.mp4",
    verdict: "READY",
    status: "completed",
    predictionStatus: "UNLOCKED",
    mustFixCount: 0,
    recommendedCount: 0,
    strategicCount: 0,
    findings: [],
    classification: {
      contentType: "product",
      productCategory: "skincare",
      confidence: 92,
      reasoning: "",
      needsManualReview: false,
    },
    prediction: prediction(SAMPLE_NARRATIVE),
    intelligence: { noveltyScore: 85, presenterCluster: "Cluster_01" },
    audioLoudness: null,
    audioTruePeak: null,
    videoEvents: [],
    ctaVerdict: null,
    runAudit: { startedAt: null, finishedAt: null, git: null, stages: [] },
    quality: null,
    qcAiFindings: "off",
    warnings: [],
    summary: "Analysis successfully processed across all agents.",
    ...overrides,
  };
}

function historyRow(overrides = {}) {
  return {
    id: "report-1",
    job_id: JOB_ID,
    video_id: "video-1",
    platform: "all",
    verdict: "READY",
    status: "completed",
    must_fix_count: 0,
    pdf_key: null,
    created_at: "2026-11-04T09:30:00Z",
    videos: { filename: "clip.mp4" },
    analysis_jobs: {
      target_platforms: ["tiktok"],
      status: "completed",
      created_at: "2026-11-04T09:30:00Z",
    },
    ...overrides,
  };
}

async function openReport(page, { reportData, history = [] }) {
  await page.addInitScript((jobId) => {
    window.localStorage.setItem(
      "qc_active_job",
      JSON.stringify({ jobId, platforms: ["tiktok"] }),
    );
  }, JOB_ID);

  await page.route(new RegExp(`/api/analyze/${JOB_ID}/status(\\?.*)?$`), (route) => route.fulfill(json({
    status: "completed",
    currentStage: "completed",
    progressPct: 100,
    createdAt: "2026-11-04T09:30:00Z",
    onDemandWorker: false,
    targetPlatforms: ["tiktok"],
  })));
  await page.route(new RegExp(`/api/analyze/${JOB_ID}/report(\\?.*)?$`), (route) => route.fulfill(json(reportData)));
  await page.route(/\/api\/analyze\/history(\?.*)?$/, (route) => route.fulfill(json({ jobs: history })));
  await page.route(/\/api\/settings\/qc-ai-findings(\?.*)?$/, (route) => route.fulfill(json({ state: "off" })));
  await page.route(/\/api\/health(\?.*)?$/, (route) => route.fulfill(json({
    status: "ok",
    worker: "online",
    heartbeatFreshness: "fresh",
    onDemandWorker: false,
  })));
  await page.route(/\/api\/prediction\/checkpoints(\?.*)?$/, (route) => route.fulfill(json({
    success: true,
    checkpoints: [],
  })));
  await page.route(/\/api\/what-if(\?.*)?$/, (route) => {
    if (route.request().method() === "POST") {
      return route.fulfill(json({
        success: true,
        baseline: {
          dataStatus: "ok",
          platform: "tiktok",
          p25: 1000,
          p50: 4500,
          p75: 12000,
          confidence: 85,
          ownMatchTier: "product_category+content_type",
          competitorMatchTier: "product_category+content_type",
          ownPoolSize: 0,
          competitorPoolSize: 20,
          selectedPoolSize: 20,
          minSample: 10,
          smallSample: false,
          sampleLabel: "Based on 20 real tiktok posts.",
        },
        scenarios: [],
        assumptions: [],
      }));
    }
    return route.fulfill(json({ success: true, talentOptions: [], timingWindows: [] }));
  });

  await page.goto("/analyzer");
  await expect(page.getByTestId("overall-verdict")).toBeVisible();
}

test("F6 degraded report shows the approved verdict precedence and the partial line", async ({ page }) => {
  const degraded = report({
    status: "degraded",
    verdict: "READY",
    // RUN 11: the report has TWO must-fix issues AND a degraded review. The approved
    // precedence is Needs fixes > Incomplete review > Checks suggested > Passed
    // (backend/tests/test_verdict_parity.py), so the verdict is "Needs fixes" and the
    // gap is reported as a SEPARATE note. This test used to expect "Incomplete review",
    // which contradicted the shared case file.
    mustFixCount: 2,
    recommendedCount: 3,
    runAudit: {
      stages: [
        { stage: "ocr", status: "failed", model: "test", promptVersion: "v1", seconds: null },
        { stage: "classification", status: "degraded", model: "test", promptVersion: "v1", seconds: null },
        { stage: "qc_checks", status: "completed", model: "test", promptVersion: "v1", seconds: null },
      ],
    },
    warnings: [{ agent: "ocr" }, { agent: "speech_music" }],
  });
  const history = [
    historyRow({ id: "report-degraded", status: "degraded", verdict: "READY" }),
  ];
  await openReport(page, { reportData: degraded, history });

  await expect(page.getByTestId("overall-verdict")).toHaveText("Overall Verdict: Needs fixes");
  await expect(page.getByTestId("incomplete-review-note")).toHaveText(
    "3 checks did not run. Results below are partial.",
  );
  await expect(page.getByTestId("verdict-fix-count")).toHaveText("2");
  await expect(page.getByTestId("verdict-check-count")).toHaveText("3");
  // The History table itself is exercised by F8; this report's own headline is the
  // assertion that matters here (the row fixture carries 0 must-fix, so its cell
  // correctly reads "Incomplete review" — pinned by F6b).

  await shotAtAllViewports(page, "part-c", "f6-degraded", async () => {
    await page.getByTestId("overall-verdict").scrollIntoViewIfNeeded();
  });
});

test("F6b a degraded report with no must-fix reads Incomplete review", async ({ page }) => {
  // The other half of the precedence: no actionable defect, so the review gap IS the
  // headline verdict.
  const degraded = report({
    status: "degraded",
    verdict: "READY",
    mustFixCount: 0,
    recommendedCount: 0,
    runAudit: {
      stages: [{ stage: "ocr", status: "failed", model: "test", promptVersion: "v1", seconds: null }],
    },
    warnings: [{ agent: "ocr" }],
  });
  await openReport(page, { reportData: degraded, history: [] });

  await expect(page.getByTestId("overall-verdict")).toHaveText("Overall Verdict: Incomplete review");
});

test("F7 classification failure locks the forecast and labels a generic baseline", async ({ page }) => {
  const missing = report({
    status: "completed",
    verdict: "READY",
    classification: {
      contentType: "product",
      productCategory: "skincare",
      confidence: 0,
      reasoning: "",
      needsManualReview: true,
    },
    runAudit: {
      stages: [{ stage: "classification", status: "failed", model: "test", promptVersion: "v1", seconds: null }],
    },
    warnings: [{ agent: "classification" }],
  });
  await openReport(page, { reportData: missing });

  await expect(page.getByText("LOCKED", { exact: true })).toBeVisible();
  await expect(page.getByTestId("forecast-locked-reason")).toHaveText(
    "Content type could not be classified, so no video-specific forecast.",
  );
  await shotAtAllViewports(page, "part-c", "f7-locked", async () => {
    await page.getByTestId("forecast-locked-reason").scrollIntoViewIfNeeded();
  });
  await expect(page.getByTestId("generic-baseline")).toHaveText("Generic baseline");
  await shotAtAllViewports(page, "part-c", "f7-generic-baseline", async () => {
    await page.getByTestId("generic-baseline").scrollIntoViewIfNeeded();
  });
});

test("F8 history shows the date, platforms and stripped filename", async ({ page }) => {
  const history = [
    historyRow({
      id: "report-a",
      created_at: null,
      videos: { filename: "123e4567-e89b-12d3-a456-426614174000_blur-heavy.mp4" },
      analysis_jobs: {
        target_platforms: ["tiktok"],
        status: "completed",
        created_at: "2026-11-04T09:30:00Z",
      },
    }),
    historyRow({
      id: "report-b",
      created_at: "2026-11-03T10:00:00Z",
      videos: { filename: "second.mp4" },
      analysis_jobs: { target_platforms: ["instagram", "TikTok"], status: "degraded" },
      status: "degraded",
    }),
  ];
  await openReport(page, { reportData: report(), history });

  const table = page.locator("table");
  await expect(table).toContainText("blur-heavy.mp4");
  await expect(table).toContainText("2026-11-04");
  await expect(table).toContainText("tiktok");
  await expect(table).toContainText("instagram, tiktok");
  await expect(table).toContainText("Incomplete review");
  await expect(table).not.toContainText("123e4567-e89b-12d3-a456-426614174000_");

  await shotAtAllViewports(page, "part-c", "f8-history", async () => {
    await table.scrollIntoViewIfNeeded();
    if ((page.viewportSize()?.width || 0) <= 500) {
      await table.evaluate((element) => {
        const scroller = element.parentElement;
        if (scroller) scroller.scrollLeft = scroller.scrollWidth;
      });
    }
  });
});

test("F9 forecast narrative renders as markdown, not raw text", async ({ page }) => {
  // RUN 11 / F-11: StructuredSummary was replaced on purpose by renderNarrativeMarkdown
  // in commit d48c017 (the panel was showing raw "###" and "**"). The component, its
  // import and the old prediction-summary test ids are gone; this test now pins the
  // renderer that actually exists.
  await openReport(page, { reportData: report() });

  const narrative = page.getByTestId("forecast-narrative");
  await expect(narrative).toBeVisible();
  // The stored narrative has "**Strong opening:**" and a "87.2th" percentile.
  await expect(narrative).not.toContainText("**");
  await expect(narrative).not.toContainText("###");
  await expect(narrative).toContainText("Strong opening");
  await expect(narrative.locator("strong").first()).toHaveText("Strong opening:");

  await shotAtAllViewports(page, "part-c", "f9-forecast-narrative", async () => {
    await narrative.scrollIntoViewIfNeeded();
  });
});

test("F9 a plain-text narrative still renders", async ({ page }) => {
  await openReport(page, { reportData: report({ prediction: prediction("The forecast is based on recent posts.") }) });
  const narrative = page.getByTestId("forecast-narrative");
  await expect(narrative).toHaveText("The forecast is based on recent posts.");
});

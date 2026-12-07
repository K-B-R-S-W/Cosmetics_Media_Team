import { test, expect } from "@playwright/test";
import { buildAssumptions, BUILTIN_PRESENTER_OPTIONS } from "../src/lib/whatIfEngine.js";

const JOB_ID = "job-t12-presenter";
const json = (body, status = 200) => ({
  status,
  contentType: "application/json",
  body: JSON.stringify(body),
});

const TALENT_OPTIONS = [
  ...BUILTIN_PRESENTER_OPTIONS,
  {
    id: "cluster-uuid-anushka",
    label: "Anushka (25,000 avg views)",
    cluster_label: "Anushka",
    is_new_presenter: false,
    confidence_spread_multiplier: 0.8,
    avg_views: 25000,
    sample_count: 14,
    source: "assumption",
  },
];

function makeReport(predictionOverrides = {}) {
  return {
    success: true,
    jobId: JOB_ID,
    videoId: "video-t12",
    filename: "clip.mp4",
    verdict: "READY",
    status: "completed",
    predictionStatus: "UNLOCKED",
    mustFixCount: 0,
    recommendedCount: 0,
    strategicCount: 0,
    findings: [],
    classification: { contentType: "product", productCategory: "skincare", confidence: 92, reasoning: "", needsManualReview: false },
    prediction: {
      id: "pred-t12",
      platform: "instagram",
      contentType: "product",
      productCategory: "skincare",
      p25: 12000,
      p50: 24000,
      p75: 48000,
      confidence: 85,
      calibrationFactor: 1,
      benchmarkOwn: 0,
      benchmarkCompetitor: 0,
      presenterClusterId: "Anushka",
      presenterSpreadMultiplier: 0.8,
      isNewPresenter: false,
      isLegacyFallback: false,
      noveltyScore: 85,
      noveltyRisk: "LOW",
      timingScore: 1,
      timingNote: "",
      narrative: "Real-data report.",
      positiveSignals: [],
      negativeSignals: [],
      publishedPostUrl: null,
      publishedPlatformPostId: null,
      postLinkedAt: null,
      actualCheckpoints: [],
      ...predictionOverrides,
    },
    intelligence: { noveltyScore: 85, presenterCluster: "Anushka" },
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

async function setupRoutes(page, predictionOverrides, postPayloads) {
  await page.addInitScript((jobId) => {
    window.localStorage.setItem("qc_active_job", JSON.stringify({ jobId, platforms: ["instagram"] }));
  }, JOB_ID);
  await page.route(new RegExp(`/api/analyze/${JOB_ID}/status(\\?.*)?$`), (route) => route.fulfill(json({
    status: "completed",
    currentStage: "completed",
    progressPct: 100,
    createdAt: "2026-12-01T09:30:00Z",
    onDemandWorker: false,
    targetPlatforms: ["instagram"],
  })));
  await page.route(new RegExp(`/api/analyze/${JOB_ID}/report(\\?.*)?$`), (route) => route.fulfill(json(makeReport(predictionOverrides))));
  await page.route(/\/api\/analyze\/active(\?.*)?$/, (route) => route.fulfill(json({ jobs: [] })));
  await page.route(/\/api\/analyze\/history(\?.*)?$/, (route) => route.fulfill(json({ jobs: [] })));
  await page.route(/\/api\/settings\/qc-ai-findings(\?.*)?$/, (route) => route.fulfill(json({ state: "off" })));
  await page.route(/\/api\/health(\/detail)?(\?.*)?$/, (route) => route.fulfill(json({ status: "ok", worker: "online", heartbeatFreshness: "fresh", onDemandWorker: false })));
  await page.route(/\/api\/prediction\/checkpoints(\?.*)?$/, (route) => route.fulfill(json({ success: true, checkpoints: [] })));
  await page.route(/\/api\/what-if(\?.*)?$/, (route) => {
    if (route.request().method() === "POST") {
      const body = JSON.parse(route.request().postData() || "{}");
      postPayloads.push(body);
      const id = body?.presenterSignature?.id || "NEW_TALENT";
      const applied = id === "VOICEOVER"
        ? { id: "VOICEOVER", label: "Voiceover / Product Only", multiplier: 1.0 }
        : id === "cluster-uuid-anushka"
          ? { id: "cluster-uuid-anushka", label: "Anushka", multiplier: 0.8 }
          : { id: "NEW_TALENT", label: "New / Unvetted Presenter", multiplier: 1.45 };
      return route.fulfill(json({
        success: true,
        mode: body.mode || "video_linked",
        baseline: {
          dataStatus: "ok",
          platform: "instagram",
          contentType: "product",
          productCategory: "skincare",
          p25: 12000,
          p50: 24000,
          p75: 48000,
          confidence: 85,
          ownMatchTier: "product_category+content_type",
          competitorMatchTier: "product_category+content_type",
          ownPoolSize: 20,
          competitorPoolSize: 20,
          selectedPool: "own",
          selectedPoolSize: 20,
          minSample: 10,
          smallSample: false,
          sampleLabel: "Based on 20 real instagram posts.",
        },
        presenter_applied: applied,
        scenarios: [],
        assumptions: buildAssumptions(),
      }));
    }
    return route.fulfill(json({
      success: true,
      talentOptions: TALENT_OPTIONS,
      timingWindows: [],
      minSample: 10,
      minTimingSample: 5,
      platforms: [{ id: "instagram", label: "Instagram Reels" }],
      contentTypes: [{ id: "product", label: "Product Review / Showcase" }],
      productCategories: [{ id: "skincare", label: "Skincare" }],
    }));
  });
}

test("matches presenterClusterId by cluster_label and shows presenter_applied with no console errors", async ({ page }) => {
  const consoleErrors = [];
  page.on("console", (msg) => {
    if (msg.type() === "error") consoleErrors.push(msg.text());
  });
  page.on("pageerror", (err) => consoleErrors.push(String(err)));

  const postPayloads = [];
  await setupRoutes(page, { presenterClusterId: "Anushka", presenterSpreadMultiplier: 0.8, isNewPresenter: false }, postPayloads);
  await page.goto("/analyzer");
  await expect(page.getByTestId("what-if-container")).toBeVisible({ timeout: 15_000 });

  await expect(page.getByTestId("presenter-talent-select")).toHaveValue("cluster-uuid-anushka");
  await expect(page.getByTestId("presenter-applied")).toContainText("Applied: Anushka (×0.80)");
  await expect(page.getByTestId("presenter-unmatched-note")).toHaveCount(0);
  expect(postPayloads.every((p) => p.presenterSignature?.id !== "talent_alpha")).toBe(true);
  expect(consoleErrors).toEqual([]);
});

test("unmatched presenterClusterId defaults to NEW_TALENT and shows an on-screen notice", async ({ page }) => {
  const consoleErrors = [];
  page.on("console", (msg) => {
    if (msg.type() === "error") consoleErrors.push(msg.text());
  });
  page.on("pageerror", (err) => consoleErrors.push(String(err)));

  const postPayloads = [];
  await setupRoutes(page, { presenterClusterId: "Missing_Talent", presenterSpreadMultiplier: 0.8, isNewPresenter: false }, postPayloads);
  await page.goto("/analyzer");
  await expect(page.getByTestId("what-if-container")).toBeVisible({ timeout: 15_000 });

  await expect(page.getByTestId("presenter-talent-select")).toHaveValue("NEW_TALENT");
  await expect(page.getByTestId("presenter-unmatched-note")).toContainText("Missing_Talent");
  await expect(page.getByTestId("presenter-applied")).toContainText("Applied: New / Unvetted Presenter (×1.45)");
  expect(consoleErrors).toEqual([]);
});

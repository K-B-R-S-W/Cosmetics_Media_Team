/**
 * The What-If category list belongs to the company. Run as is for Cosmetics.lk, and with
 * NEXT_PUBLIC_BRAND_NAME set for another company (see docs/second-company.md).
 */
import { test, expect } from "@playwright/test";

const ORIGINAL = !process.env.NEXT_PUBLIC_BRAND_NAME;
const OTHER = [
  { id: "collagen", label: "Collagen" },
  { id: "glutathione_skin", label: "Glutathione & skin" },
  { id: "protein_fitness", label: "Protein & fitness" },
  { id: "general", label: "General" },
];
const EXPECTED = ORIGINAL
  ? ["Skincare", "Haircare", "Makeup", "Fragrance", "Bodycare"]
  : OTHER.map((c) => c.label);
const CATEGORY = ORIGINAL ? "skincare" : "collagen";
const TAG = ORIGINAL ? "original" : "other";
const JOB_ID = "job-company-what-if";
const json = (body) => ({ status: 200, contentType: "application/json", body: JSON.stringify(body) });

for (const viewport of [{ width: 1440, height: 900 }, { width: 820, height: 1100 }, { width: 390, height: 844 }]) {
  test(`What-If categories (${TAG}) at ${viewport.width}`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await page.addInitScript((jobId) => {
      window.localStorage.setItem("qc_active_job", JSON.stringify({ jobId, platforms: ["instagram"] }));
    }, JOB_ID);
    const routes = {
      [`/api/analyze/${JOB_ID}/status`]: {
        status: "completed", currentStage: "completed", progressPct: 100,
        createdAt: "2026-11-04T09:30:00Z", onDemandWorker: false, targetPlatforms: ["instagram"],
      },
      [`/api/analyze/${JOB_ID}/report`]: {
        success: true, jobId: JOB_ID, videoId: "video-1", filename: "clip.mp4", verdict: "READY",
        status: "completed", predictionStatus: "UNLOCKED", mustFixCount: 0, recommendedCount: 0,
        strategicCount: 0, findings: [],
        classification: { contentType: "product", productCategory: CATEGORY, confidence: 92, reasoning: "", needsManualReview: false },
        prediction: {
          id: "pred-1", platform: "instagram", contentType: "product", productCategory: CATEGORY,
          p25: 12000, p50: 24000, p75: 48000, confidence: 85, calibrationFactor: 1,
          benchmarkOwn: 0, benchmarkCompetitor: 0, presenterClusterId: null, presenterSpreadMultiplier: 1,
          isNewPresenter: false, isLegacyFallback: false, noveltyScore: 85, noveltyRisk: "LOW",
          timingScore: 1, timingNote: "", narrative: "Report.", positiveSignals: [], negativeSignals: [],
          publishedPostUrl: null, publishedPlatformPostId: null, postLinkedAt: null, actualCheckpoints: [],
        },
        intelligence: { noveltyScore: 85, presenterCluster: "Cluster_01" },
        audioLoudness: null, audioTruePeak: null, videoEvents: [], ctaVerdict: null,
        runAudit: { startedAt: null, finishedAt: null, git: null, stages: [] },
        quality: null, qcAiFindings: "off", warnings: [], summary: "Analysis completed.",
      },
      "/api/analyze/history": { jobs: [] },
      "/api/settings/qc-ai-findings": { state: "off" },
      "/api/health": { status: "ok", worker: "online", heartbeatFreshness: "fresh", onDemandWorker: false },
      "/api/prediction/checkpoints": { success: true, checkpoints: [] },
    };
    for (const [path, body] of Object.entries(routes)) {
      await page.route((url) => url.pathname === path, (route) => route.fulfill(json(body)));
    }
    await page.route((url) => url.pathname === "/api/what-if", (route) => {
      if (route.request().method() === "POST") {
        return route.fulfill(json({
          success: true, mode: "video_linked", scenarios: [], assumptions: [],
          baseline: { dataStatus: "not_enough_data", reason: "Not enough real posts.", minSample: 10 },
        }));
      }
      return route.fulfill(json({
        success: true, talentOptions: [], timingWindows: [], minSample: 10, minTimingSample: 5,
        contentTypes: [{ id: "product", label: "Product showcase" }],
        productCategories: ORIGINAL ? [] : OTHER,
      }));
    });

    await page.goto("/analyzer");
    const panel = page.getByTestId("what-if-container");
    await expect(panel).toBeVisible({ timeout: 30_000 });
    const select = panel.locator("select").filter({ hasText: EXPECTED[0] });
    await expect(select.locator("option")).toHaveText(EXPECTED);
    await expect(select).toHaveValue(CATEGORY);
    await select.scrollIntoViewIfNeeded();
    await panel.screenshot({
      path: `test-results/screens/company-what-if/${TAG}-${viewport.width}.png`,
      animations: "disabled",
    });
  });
}

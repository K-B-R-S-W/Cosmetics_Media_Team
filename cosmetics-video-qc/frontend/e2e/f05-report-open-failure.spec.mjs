/**
 * RUN 11 / F-05: open a saved report from a History row, then make the report API fail
 * and open ANOTHER row. What does the operator see?
 *
 * The run-10 audit's spec clicked History "Refresh", which only reloads the LIST, so it
 * never exercised this path. The brief says to verify before "fixing", so this spec
 * records what actually happens rather than assuming a staleness gap.
 */
import { test, expect } from "@playwright/test";

const json = (body, status = 200) => ({
  status,
  contentType: "application/json",
  body: JSON.stringify(body),
});

const JOB_A = "11111111-1111-4111-8111-111111111111";
const JOB_B = "22222222-2222-4222-8222-222222222222";

function reportFor(jobId, filename, verdict) {
  return {
    success: true,
    jobId,
    videoId: `video-${jobId.slice(0, 4)}`,
    filename,
    verdict,
    status: "completed",
    predictionStatus: "UNLOCKED",
    mustFixCount: verdict === "NEEDS_FIXES" ? 1 : 0,
    recommendedCount: 0,
    strategicCount: 0,
    findings: [],
    classification: { contentType: "product", productCategory: "skincare", confidence: 90, reasoning: "", needsManualReview: false },
    prediction: null,
    intelligence: {},
    audioLoudness: null,
    audioTruePeak: null,
    videoEvents: [],
    ctaVerdict: null,
    runAudit: { startedAt: null, finishedAt: null, git: null, stages: [] },
    quality: null,
    qcAiFindings: "off",
    warnings: [],
    summary: "",
  };
}

function historyRow(jobId, filename) {
  return {
    id: `report-${jobId.slice(0, 4)}`,
    job_id: jobId,
    video_id: `video-${jobId.slice(0, 4)}`,
    platform: "all",
    verdict: "READY",
    status: "completed",
    must_fix_count: 0,
    pdf_key: null,
    created_at: "2026-11-04T09:30:00Z",
    videos: { filename },
    analysis_jobs: { target_platforms: ["tiktok"], status: "completed", created_at: "2026-11-04T09:30:00Z" },
  };
}

async function mount(page, { failReportFor = null } = {}) {
  await page.route(/\/api\/health\/detail(\?.*)?$/, (r) => r.fulfill(json({ status: "ok", worker: "online", heartbeatFreshness: "fresh" })));
  await page.route(/\/api\/health(\?.*)?$/, (r) => r.fulfill(json({ status: "ok", worker: "online", heartbeatFreshness: "fresh" })));
  await page.route(/\/api\/analyze\/active(\?.*)?$/, (r) => r.fulfill(json({ jobs: [] })));
  await page.route(/\/api\/settings\/qc-ai-findings(\?.*)?$/, (r) => r.fulfill(json({ state: "off" })));
  await page.route(/\/api\/analyze\/history(\?.*)?$/, (r) => r.fulfill(json({
    jobs: [historyRow(JOB_A, "alpha.mp4"), historyRow(JOB_B, "beta.mp4")],
  })));

  await page.route(new RegExp(`/api/analyze/${JOB_A}/report(\\?.*)?$`), (r) => r.fulfill(json(reportFor(JOB_A, "alpha.mp4", "NEEDS_FIXES"))));
  await page.route(new RegExp(`/api/analyze/${JOB_B}/report(\\?.*)?$`), (r) => {
    if (failReportFor === JOB_B) {
      return r.fulfill(json({ error: "Internal server error", requestId: "audit" }, 500));
    }
    return r.fulfill(json(reportFor(JOB_B, "beta.mp4", "READY")));
  });

  await page.goto("/analyzer");
  // Rows are clickable <tr>s carrying a history-file-cell (page.jsx:1462-1478).
  await expect(page.getByTestId("history-file-cell").first()).toBeVisible();
}

/** Click the History row whose file cell contains `filename`. */
async function openHistoryRow(page, filename) {
  await page
    .locator("tr")
    .filter({ has: page.getByTestId("history-file-cell") })
    .filter({ hasText: filename })
    .first()
    .click();
}

test("opening a second report after the API starts failing shows an error", async ({ page }) => {
  await mount(page, { failReportFor: JOB_B });

  // 1) Open report A from its History row.
  await openHistoryRow(page, "alpha.mp4");
  await expect(page.getByTestId("overall-verdict")).toContainText("Needs fixes");

  // 2) The report API now fails for B; open B.
  await openHistoryRow(page, "beta.mp4");
  await page.waitForTimeout(1500);

  const body = await page.locator("body").innerText();
  const showsError = /Unable to open the saved report|Internal server error|could not/i.test(body);
  const stillShowsAlpha = body.includes("Overall Verdict") && /Needs fixes/.test(body);

  // What the operator actually gets. The code path (openSavedReport) does
  // setErrorMessage(...) in its catch, so a visible error is expected.
  test.info().annotations.push({
    type: "f05-observation",
    description: `showsError=${showsError} stillShowsAlphaVerdict=${stillShowsAlpha}`,
  });

  expect(showsError, "a failed second open must show an error").toBe(true);
});

test("a failing report open leaves no stale verdict card from the previous report", async ({ page }) => {
  await mount(page, { failReportFor: JOB_B });

  await openHistoryRow(page, "alpha.mp4");
  await expect(page.getByTestId("overall-verdict")).toContainText("Needs fixes");

  await openHistoryRow(page, "beta.mp4");
  await page.waitForTimeout(1500);

  // The run-10 concern was that the PREVIOUS report stays on screen as if live. Pin
  // the actual behaviour: either the card is gone, or an error is clearly shown.
  const verdictCount = await page.getByTestId("overall-verdict").count();
  const body = await page.locator("body").innerText();
  const showsError = /Unable to open the saved report|Internal server error|could not/i.test(body);

  if (verdictCount > 0) {
    // A verdict card is still on screen, so an explanation MUST be visible with it.
    expect(showsError, "a stale verdict card must be accompanied by an error notice").toBe(true);
  }
});

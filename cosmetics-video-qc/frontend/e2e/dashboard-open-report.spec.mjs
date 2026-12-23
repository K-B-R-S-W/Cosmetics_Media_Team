/**
 * Dashboard "Recent Video Quality Reports": a row opens its own report in the Analyzer.
 * Fake/mock harness only; no live data.
 */
import { test, expect } from "@playwright/test";
import { installApiMocks } from "./support/mockApi.mjs";

const JOB = "11111111-1111-4111-8111-111111111111";
const WIDTHS = [1440, 820, 390];

const json = (body, status = 200) => ({
  status, contentType: "application/json", body: JSON.stringify(body),
});

const row = (n, jobId) => ({
  id: `r-${n}`, jobId, videoId: `video-${n}`, filename: `clip-${n}.mp4`, verdict: "NEEDS_FIXES",
  status: "completed", mustFix: 1, recommended: 0, date: "2026-12-17T07:10:00Z",
});

const REPORT = {
  success: true, jobId: JOB, videoId: "video-1", filename: "clip-1.mp4", verdict: "NEEDS_FIXES",
  status: "completed", predictionStatus: "LOCKED_MUST_FIX", mustFixCount: 1, recommendedCount: 0,
  strategicCount: 0,
  findings: [{ id: "f1", title: "Website not approved", severity: "MUST_FIX", category: "visual", timestamp: "00:30", description: "Wrong website.", recommendation: "" }],
  classification: { contentType: "product", productCategory: "skincare", confidence: 90, reasoning: "", needsManualReview: false },
  prediction: null, intelligence: {}, audioLoudness: null, audioTruePeak: null, videoEvents: [],
  ctaVerdict: null, runAudit: null, quality: null, qcAiFindings: "off", warnings: [], summary: "",
};

const HISTORY = Array.from({ length: 12 }, (_, n) => ({
  id: `h-${n}`, job_id: JOB, video_id: `video-${n}`, verdict: "NEEDS_FIXES", status: "completed",
  must_fix_count: 1, pdf_key: "k", created_at: "2026-12-17T07:10:00Z",
  videos: { filename: `clip-${n}.mp4` }, analysis_jobs: { created_by_email: "a@b.lk", status: "completed" },
}));

async function mount(page, { reportStatus = 200 } = {}) {
  await installApiMocks(page);
  await page.route(/\/api\/dashboard\/growth(\?.*)?$/, (r) => r.fulfill(json({})));
  await page.route(/\/api\/dashboard(\?.*)?$/, (r) => r.fulfill(json({
    videosAnalyzed: 2, mustFixRate: "1%", avgQcScore: "50%", calibrationMape: "--", asOf: null,
    presenters: [], leaderboard: { rows: [], total: 0, accounts: 0, metric: "followers" },
    recentReports: [row(1, JOB), row(2, null)],
  })));
  await page.route(/\/api\/health(\/detail)?(\?.*)?$/, (r) => r.fulfill(json({ status: "ok", worker: "online", heartbeatFreshness: "fresh" })));
  await page.route(/\/api\/analyze\/active(\?.*)?$/, (r) => r.fulfill(json({ jobs: [] })));
  await page.route(/\/api\/settings\/qc-ai-findings(\?.*)?$/, (r) => r.fulfill(json({ state: "off" })));
  await page.route(/\/api\/analyze\/history(\?.*)?$/, async (r) => {
    await new Promise((done) => setTimeout(done, 400)); // History lands after the report
    await r.fulfill(json({ jobs: HISTORY }));
  });
  await page.route(new RegExp(`/api/analyze/${JOB}/report(\\?.*)?$`), (r) => r.fulfill(
    reportStatus === 200 ? json(REPORT) : json({ error: "Internal server error" }, reportStatus),
  ));
}

for (const width of WIDTHS) {
  test(`a report row opens its report at ${width}`, async ({ page }) => {
    const problems = [];
    page.on("console", (m) => { if (["error", "warning"].includes(m.type())) problems.push(m.text()); });
    page.on("pageerror", (e) => problems.push(e.message));
    await page.setViewportSize({ width, height: 900 });
    await mount(page);
    await page.goto("/");
    const rows = page.getByTestId("dash-report-row");
    await expect(rows).toHaveCount(2);
    await expect(rows.nth(0)).toHaveAttribute("href", `/analyzer?report=${JOB}`);
    expect(await rows.nth(1).evaluate((el) => el.tagName)).toBe("DIV");
    await rows.nth(0).focus();
    await page.screenshot({ path: `test-results/screens/recheck/dashboard-${width}.png` });
    await page.keyboard.press("Enter");

    await expect(page).toHaveURL(new RegExp(`/analyzer\\?report=${JOB}$`));
    await expect(page.getByTestId("overall-verdict")).toContainText("Needs fixes");
    await expect(page.getByTestId("history-table")).toBeAttached();
    await expect(page.getByTestId("overall-verdict")).toBeInViewport();
    await page.screenshot({ path: `test-results/screens/recheck/opened-${width}.png` });
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(1);
    expect(problems.filter((line) => !/favicon|health|net::ERR/i.test(line)), problems.join("\n")).toEqual([]);
  });
}

test("a report that cannot be loaded says so, and a bad link is ignored", async ({ page }) => {
  await mount(page, { reportStatus: 500 });
  await page.goto(`/analyzer?report=${JOB}`);
  await expect(page.getByRole("alert").filter({ hasText: "Internal server error" })).toBeVisible();
  await expect(page.getByTestId("opening-report")).toHaveCount(0);
  await page.goto("/analyzer?report=not-an-id");
  await expect(page.getByText("No Video Analyzed Yet")).toBeVisible();
});

test("opening another report drops the old link from the address", async ({ page }) => {
  await mount(page);
  await page.goto(`/analyzer?report=${JOB}`);
  await expect(page.getByTestId("overall-verdict")).toBeVisible();
  await page.getByTestId("history-file-cell").first().click();
  await expect(page).toHaveURL(/\/analyzer$/);
});

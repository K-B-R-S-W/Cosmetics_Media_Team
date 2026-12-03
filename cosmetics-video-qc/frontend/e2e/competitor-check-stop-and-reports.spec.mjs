import { test, expect } from "@playwright/test";
import { installApiMocks, watchErrors, assertNoErrors } from "./support/mockApi.mjs";
import { CHECK_RESPONSE } from "./support/fixtures.mjs";
import { shot } from "./support/shots.mjs";

const json = (body, status = 200) => ({
  status,
  contentType: "application/json",
  body: JSON.stringify(body),
});

const VIEWPORTS = [
  { name: "desktop-1440", width: 1440, height: 900 },
  { name: "tablet-820", width: 820, height: 900 },
  { name: "mobile-390", width: 390, height: 844 },
];

const SAMPLE_REPORTS = {
  reports: [
    {
      id: "rep-newest",
      createdAt: "2026-12-03T09:29:00Z",
      status: "ready",
      model: "gpt-4o-mini",
      checkRunId: "run-prev",
    },
    {
      id: "rep-older",
      createdAt: "2026-12-01T08:15:00Z",
      status: "ai_unavailable",
      model: null,
      checkRunId: "run-old",
    },
  ],
};

const SAMPLE_REPORT_DETAIL = {
  id: "rep-newest",
  createdAt: "2026-12-03T09:29:00Z",
  status: "ready",
  model: "gpt-4o-mini",
  hasPdf: true,
  pdfAvailable: true,
  facts: {
    first_captured_at: "2026-11-20T00:00:00Z",
    latest_captured_at: "2026-12-03T09:29:00Z",
    capture_count: 3,
    history_state: "comparable",
    competitors: [
      {
        competitor_id: "c1",
        name: "Spa Ceylon",
        capture_count: 3,
        history_state: "comparable",
        followers: {
          instagram: {
            latest: 120500,
            change_previous: { absolute: 450, percent: 4.2 },
            history: [
              { captured_at: "2026-11-20T00:00:00Z", followers: 115000 },
              { captured_at: "2026-12-03T09:29:00Z", followers: 120500 },
            ],
          },
        },
        ads: {
          active: 7,
          new: ["a1", "a2"],
          rotated_out: [],
          stopped: [],
          longest_running: { days_running: 42 },
          variants: 8,
          detail: Array.from({ length: 7 }, (_, i) => ({
            ad_id: `ad-${i + 1}`,
            start_date: "2026-11-01",
            days_running: 32 - i,
            is_active: true,
            platforms: ["meta"],
            text_excerpt: `Festive glow serum ad #${i + 1}`,
          })),
        },
      },
    ],
    ranking: {
      rows: [
        {
          competitor_id: "c1",
          name: "Spa Ceylon",
          rank: 1,
          movement_label: "up",
          values: { followers_growth_pct: 4.2, active_ads: 7, new_ads: 2, avg_days_running_active: 29 },
        },
      ],
    },
  },
  verdict: {
    overall_summary: "Spa Ceylon maintained steady ad volume across the capture window.",
    per_competitor: [
      {
        competitor_id: "c1",
        verdict: "Strong momentum across Instagram and Meta ads.",
        strengths: ["+4.2% follower growth", "42-day evergreen creative"],
        risks: ["High spend concentration on Meta"],
      },
    ],
    recommended_actions: ["Keep monitoring festive launches."],
  },
};

test.describe("Parts A & B: single indicator and cooperative Stop for Ad check", () => {
  test("hides Check progress during queued/capturing, disables at building report, enables at completed", async ({ page }) => {
    const errors = watchErrors(page);
    const ids = ["c1", "c2", "c3"];
    let polls = 0;

    await installApiMocks(page);
    await page.route("**/api/competitors/check", (route) => {
      if (route.request().method() === "GET") {
        return route.fulfill(json({ ...CHECK_RESPONSE, runs: [] }));
      }
      return route.fulfill(json({ runId: "11111111-1111-4111-8111-111111111111", status: "queued" }));
    });
    await page.route("**/api/competitors/check/11111111-1111-4111-8111-111111111111", (route) => {
      polls += 1;
      if (polls === 1) {
        return route.fulfill(json({
          run: {
            id: "11111111-1111-4111-8111-111111111111",
            status: "running",
            started_at: new Date(Date.now() - 20_000).toISOString(),
            competitor_ids: ids,
            per_competitor_results: [{ name: "Spa Ceylon", ads_kept: 2, snapshots: 4, errors: [] }],
          },
          reportId: null,
        }));
      }
      if (polls === 2) {
        return route.fulfill(json({
          run: {
            id: "11111111-1111-4111-8111-111111111111",
            status: "running",
            started_at: new Date(Date.now() - 50_000).toISOString(),
            competitor_ids: ids,
            per_competitor_results: [
              { name: "Spa Ceylon", ads_kept: 2, snapshots: 4, errors: [] },
              { name: "Janet", ads_kept: 1, snapshots: 2, errors: [] },
              { name: "Glow", ads_kept: 3, snapshots: 5, errors: [] },
            ],
          },
          reportId: null,
        }));
      }
      return route.fulfill(json({
        run: {
          id: "11111111-1111-4111-8111-111111111111",
          status: "completed",
          started_at: new Date(Date.now() - 80_000).toISOString(),
          finished_at: new Date().toISOString(),
          cost_usd: 0.021,
          competitor_ids: ids,
          per_competitor_results: [
            { name: "Spa Ceylon", ads_kept: 2, snapshots: 4, errors: [] },
            { name: "Janet", ads_kept: 1, snapshots: 2, errors: [] },
            { name: "Glow", ads_kept: 3, snapshots: 5, errors: [] },
          ],
        },
        reportId: "rep-newest",
      }));
    });

    await page.goto("/competitors");
    await page.getByRole("button", { name: /Ad Intelligence & Creative Library/i }).click();

    await page.getByTestId("check-progress-button").click();
    await page.getByRole("button", { name: /^Start check/i }).click();
    await page.keyboard.press("Escape");

    // (a) While queued/capturing: only progress card shows, no button, no "Checking progress…" anywhere.
    await expect(page.getByTestId("check-run-progress")).toBeVisible();
    await expect(page.getByTestId("check-progress-button")).toHaveCount(0);
    await expect(page.getByText(/Checking progress/i)).toHaveCount(0);

    await expect(page.getByTestId("check-run-progress")).toHaveAttribute("data-state", "capturing", { timeout: 10_000 });
    await expect(page.getByTestId("check-progress-button")).toHaveCount(0);

    for (const vp of VIEWPORTS) {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      await page.getByTestId("check-run-progress").scrollIntoViewIfNeeded();
      await shot(page, "check-stop-reports", `ad-running-${vp.name}`);
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
      expect(overflow).toBe(false);
    }

    // (b) Building report: button returns disabled with explanation title.
    await page.setViewportSize({ width: 1440, height: 900 });
    await expect(page.getByTestId("check-run-progress")).toHaveAttribute("data-state", "building", { timeout: 10_000 });
    const btn = page.getByTestId("check-progress-button");
    await expect(btn).toBeVisible();
    await expect(btn).toBeDisabled();
    await expect(btn).toHaveAttribute("title", "A check is still finishing");

    // (c) Completed: button enabled, progress card gone, outcome card visible.
    await expect(page.getByTestId("check-run-progress")).toHaveCount(0, { timeout: 10_000 });
    await expect(btn).toBeEnabled();
    await expect(page.getByTestId("check-message")).toBeVisible();
    await assertNoErrors(errors.filter((m) => !/status of 404/i.test(m)));
  });

  test("Stop check during capturing and while queued shows cancelled outcome with no View report", async ({ page }) => {
    const errors = watchErrors(page);
    const runRunningId = "22222222-2222-4222-8222-222222222222";
    const runQueuedId = "33333333-3333-4333-8333-333333333333";
    let stopped = false;

    await installApiMocks(page);
    await page.route("**/api/competitors/check", (route) => {
      if (route.request().method() === "GET") {
        return route.fulfill(json({
          ...CHECK_RESPONSE,
          runs: [
            {
              id: runRunningId,
              status: "running",
              started_at: new Date(Date.now() - 40_000).toISOString(),
              competitor_ids: ["c1", "c2", "c3", "c4"],
              per_competitor_results: [{ name: "Spa Ceylon", ads_kept: 2, snapshots: 4, errors: [] }],
              reportId: null,
            },
            {
              id: "run-prev",
              status: "completed",
              started_at: "2026-12-02T10:00:00Z",
              finished_at: "2026-12-02T10:02:00Z",
              reportId: "rep-newest",
              reportCreatedAt: "2026-12-02T10:02:00Z",
            },
          ],
          latestReport: { id: "rep-newest", status: "ready", createdAt: "2026-12-02T10:02:00Z", checkRunId: "run-prev" },
        }));
      }
      return route.fulfill(json({ runId: runQueuedId, status: "queued" }));
    });
    await page.route(`**/api/competitors/check/${runRunningId}/stop`, (route) => {
      stopped = true;
      return route.fulfill(json({ success: true, runId: runRunningId, status: "running", cancelRequested: true }));
    });
    await page.route(`**/api/competitors/check/${runRunningId}`, (route) => route.fulfill(json({
      run: {
        id: runRunningId,
        status: stopped ? "cancelled" : "running",
        started_at: new Date(Date.now() - 40_000).toISOString(),
        finished_at: stopped ? new Date().toISOString() : null,
        cost_usd: 0.012,
        error_message: stopped ? "Stopped by the user" : null,
        competitor_ids: ["c1", "c2", "c3", "c4"],
        per_competitor_results: [{ name: "Spa Ceylon", ads_kept: 2, snapshots: 4, errors: [] }],
      },
      reportId: null,
    })));
    await page.route(`**/api/competitors/check/${runQueuedId}/stop`, (route) => route.fulfill(json({
      success: true,
      runId: runQueuedId,
      status: "cancelled",
      cancelRequested: true,
    })));
    await page.route(`**/api/competitors/check/${runQueuedId}`, (route) => route.fulfill(json({
      run: {
        id: runQueuedId,
        status: "queued",
        started_at: new Date().toISOString(),
        competitor_ids: ["c1", "c2"],
        per_competitor_results: [],
      },
      reportId: null,
    })));

    await page.goto("/competitors");
    await page.getByRole("button", { name: /Ad Intelligence & Creative Library/i }).click();

    // (d) Stop during capturing.
    await expect(page.getByTestId("stop-check-button")).toBeVisible();
    await page.getByTestId("stop-check-button").click();
    await expect(page.getByTestId("stop-check-dialog")).toBeVisible();
    await expect(page.getByTestId("stop-check-dialog")).toContainText("No report is built");
    await page.getByTestId("stop-check-confirm").click();
    await expect(page.getByTestId("stop-check-state")).toContainText("Stopping after the current competitors");

    const outcome = page.getByTestId("check-message");
    await expect(outcome).toBeVisible({ timeout: 10_000 });
    await expect(outcome).toHaveAttribute("data-tone", "cancelled");
    await expect(page.getByTestId("check-outcome-title")).toHaveText("Check stopped");
    await expect(page.getByTestId("check-outcome-sentence")).toContainText("1 of 4 competitors were captured before it stopped.");
    await expect(page.getByTestId("check-outcome-report")).toHaveCount(0);
    await expect(page.getByTestId("view-latest-report")).toHaveAttribute("href", "/competitors/report/rep-newest");
    await expect(page.getByTestId("check-progress-button")).toBeEnabled();

    // (e) Stop while queued.
    await page.getByTestId("check-progress-button").click();
    await page.getByRole("button", { name: /^Start check/i }).click();
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("check-run-progress")).toHaveAttribute("data-state", "queued");
    await page.getByTestId("stop-check-button").click();
    await page.getByTestId("stop-check-confirm").click();
    await expect(page.getByTestId("check-message")).toHaveAttribute("data-tone", "cancelled");
    await expect(page.getByTestId("check-outcome-sentence")).toContainText("Stopped before it started.");
    await assertNoErrors(errors.filter((m) => !/status of 404/i.test(m)));
  });
});

test.describe("Part C: report pages proper buttons and responsive layout", () => {
  test("reports list and report detail buttons have no underline, match neighbour height/radius, and scroll cleanly at 390px", async ({ page }) => {
    const errors = watchErrors(page);
    await installApiMocks(page, {
      reports: SAMPLE_REPORTS,
      report: SAMPLE_REPORT_DETAIL,
    });

    await page.goto("/competitors/reports");
    await expect(page.getByTestId("reports-back")).toBeVisible();
    await expect(page.getByTestId("report-latest-badge")).toHaveText("Latest");
    const openNewest = page.getByTestId("report-open-rep-newest");
    await expect(openNewest).toBeVisible();

    // No underline on any link or button on /competitors/reports.
    for (const testId of ["reports-back", "report-open-rep-newest", "report-open-rep-older"]) {
      const dec = await page.getByTestId(testId).evaluate((el) => getComputedStyle(el).textDecorationLine);
      expect(dec).toBe("none");
    }

    for (const vp of VIEWPORTS) {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      await shot(page, "check-stop-reports", `reports-list-${vp.name}`);
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
      expect(overflow).toBe(false);
    }

    // Open report navigates to /competitors/report/rep-newest.
    await page.setViewportSize({ width: 1440, height: 900 });
    await openNewest.click();
    await expect(page).toHaveURL(/\/competitors\/report\/rep-newest/);
    await expect(page.getByTestId("reports-all")).toBeVisible();
    await expect(page.getByTestId("report-download-pdf")).toBeVisible();
    await expect(page.getByTestId("report-kpi-strip")).toContainText("+4.2%");
    await expect(page.getByTestId("report-ads-toggle-c1")).toContainText("Show all (7)");
    await page.getByTestId("report-ads-toggle-c1").click();
    await expect(page.getByTestId("report-ads-toggle-c1")).toContainText("Show fewer");

    // No underline + matching height and radius with PDF button.
    const metrics = await page.evaluate(() => {
      const allBtn = document.querySelector('[data-testid="reports-all"]');
      const pdfBtn = document.querySelector('[data-testid="report-download-pdf"]');
      const sAll = getComputedStyle(allBtn);
      const sPdf = getComputedStyle(pdfBtn);
      return {
        allDec: sAll.textDecorationLine,
        pdfDec: sPdf.textDecorationLine,
        allHeight: Math.round(allBtn.getBoundingClientRect().height),
        pdfHeight: Math.round(pdfBtn.getBoundingClientRect().height),
        allRadius: sAll.borderRadius,
        pdfRadius: sPdf.borderRadius,
      };
    });
    expect(metrics.allDec).toBe("none");
    expect(metrics.pdfDec).toBe("none");
    expect(Math.abs(metrics.allHeight - metrics.pdfHeight)).toBeLessThanOrEqual(2);
    expect(metrics.allRadius).toBe(metrics.pdfRadius);

    // Download PDF requests presigned URL, shows busy state, and handles errors.
    let pdfCalls = 0;
    await page.route("**/api/competitors/reports/rep-newest/pdf", async (route) => {
      pdfCalls += 1;
      await new Promise((r) => setTimeout(r, 150));
      if (pdfCalls === 1) {
        return route.fulfill(json({
          pdfAvailable: true,
          url: "https://r2.example/competitor-reports/rep-newest.pdf",
          downloadName: "competitor-report-2026-12-03.pdf",
          expiresIn: 600,
        }));
      }
      return route.fulfill(json({ pdfAvailable: false, error: "This PDF has expired" }, 409));
    });
    await page.getByTestId("report-download-pdf").click();
    await expect(page.getByTestId("report-download-pdf")).toContainText("Preparing");
    await expect(page.getByTestId("report-download-pdf")).toContainText("Download PDF");
    expect(pdfCalls).toBe(1);

    await page.getByTestId("report-download-pdf").click();
    await expect(page.getByTestId("report-pdf-error")).toContainText("This PDF has expired");

    for (const vp of VIEWPORTS) {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      await shot(page, "check-stop-reports", `report-detail-${vp.name}`);
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
      expect(overflow).toBe(false);
    }

    // No-PDF state renders disabled ghost button with truthful title.
    await page.route("**/api/competitors/reports/rep-older", (route) => route.fulfill(json({
      ...SAMPLE_REPORT_DETAIL,
      id: "rep-older",
      hasPdf: false,
      pdfAvailable: false,
      pdfUnavailableReason: "No PDF was generated for this report",
    })));
    await page.goto("/competitors/report/rep-older");
    const noPdfBtn = page.getByTestId("competitor-pdf-unavailable");
    await expect(noPdfBtn).toBeDisabled();
    await expect(noPdfBtn).toHaveText(/No PDF for this report/);
    await expect(noPdfBtn).toHaveAttribute("title", "No PDF was generated for this report");

    await assertNoErrors(errors.filter((m) => !/status of 409/i.test(m)));
  });

  test("Ad toolbar has three controls with equal height and border-radius and responsive layout", async ({ page }) => {
    const errors = watchErrors(page);
    await installApiMocks(page);
    await page.route("**/api/competitors/check", (route) => route.fulfill(json({
      ...CHECK_RESPONSE,
      runs: [{
        id: "run-prev",
        status: "completed",
        started_at: "2026-12-03T08:00:00Z",
        finished_at: "2026-12-03T08:02:00Z",
        reportId: "rep-newest",
        reportCreatedAt: "2026-12-03T09:29:00Z",
      }],
      reportId: "rep-newest",
      latestReport: { id: "rep-newest", status: "ready", createdAt: "2026-12-03T09:29:00Z", checkRunId: "run-prev" },
    })));

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/competitors");
    await page.getByRole("button", { name: /Ad Intelligence & Creative Library/i }).click();

    await expect(page.getByTestId("check-progress-button")).toBeVisible();
    await expect(page.getByTestId("view-latest-report")).toBeVisible();
    await expect(page.getByTestId("all-reports-link")).toBeVisible();

    const boxes = await page.evaluate(() => {
      const ids = ["check-progress-button", "view-latest-report", "all-reports-link"];
      return ids.map((id) => {
        const el = document.querySelector(`[data-testid="${id}"]`);
        const style = getComputedStyle(el);
        return {
          id,
          height: Math.round(el.getBoundingClientRect().height),
          radius: style.borderRadius,
          dec: style.textDecorationLine,
        };
      });
    });
    expect(boxes[0].height).toBe(40);
    expect(boxes[1].height).toBe(40);
    expect(boxes[2].height).toBe(40);
    expect(boxes[0].radius).toBe("10px");
    expect(boxes[1].radius).toBe("10px");
    expect(boxes[2].radius).toBe("10px");
    expect(boxes[1].dec).toBe("none");
    expect(boxes[2].dec).toBe("none");

    for (const vp of VIEWPORTS) {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      await page.getByTestId("ad-action-toolbar").scrollIntoViewIfNeeded();
      await shot(page, "check-stop-reports", `ad-toolbar-${vp.name}`);
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
      expect(overflow).toBe(false);
    }

    await assertNoErrors(errors.filter((m) => !/status of 404/i.test(m)));
  });
});

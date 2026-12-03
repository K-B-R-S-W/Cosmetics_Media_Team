import { test, expect } from "@playwright/test";
import { installApiMocks, watchErrors, assertNoErrors } from "./support/mockApi.mjs";
import { CHECK_RESPONSE, POSTS_RESPONSE } from "./support/fixtures.mjs";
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

function build61ProfileResults() {
  const brands = [
    "Spa Ceylon", "Janet", "Nature's Secrets", "British Cosmetics",
    "Glow Beauty", "Kiki Beauty", "Dreamron", "LuvEsence",
    "Chandanalepa", "Viana", "Prevense", "Ayu",
    "Ceylon Botanics", "Pure Skin", "Velvet", "Oriflame LK",
  ];
  const platforms = ["instagram", "tiktok", "youtube", "facebook"];
  const rows = [];
  for (let i = 0; i < 61; i += 1) {
    const brand = i === 1 ? "spa  ceylon" : brands[i % brands.length];
    const platform = platforms[i % platforms.length];
    if (i === 0) {
      rows.push({
        competitor: brand,
        platform,
        kind: "profile",
        status: "error",
        followers: null,
        error: "Actor failed Bearer tok_99999 see https://apify.com/billing",
      });
    } else if (i === 1) {
      rows.push({
        competitor: brand,
        platform: "tiktok",
        kind: "profile",
        status: "ok",
        followers: 125400,
      });
    } else if (i < 6) {
      rows.push({
        competitor: brand,
        platform,
        kind: "profile",
        status: "empty",
        followers: null,
        reason: "No public count",
      });
    } else {
      rows.push({
        competitor: brand,
        platform,
        kind: "profile",
        status: "ok",
        followers: 10000 + i * 320,
      });
    }
  }
  return rows;
}

test.describe("Part 1: finished scan outcome card and grouped details popup", () => {
  test("followers refresh (61 rows): card, popup filter tabs, collapse, copy, keyboard Esc and focus return", async ({ page }) => {
    const errors = watchErrors(page);
    const posts = {
      ...POSTS_RESPONSE,
      status: "PARTIAL",
      scan: {
        runId: "profiles-61",
        runType: "competitor_profiles",
        status: "partial",
        startedAt: "2026-12-03T10:00:00Z",
        finishedAt: "2026-12-03T10:01:42Z",
        costUsd: 0.3912,
        results: build61ProfileResults(),
      },
    };
    await installApiMocks(page, { posts });
    await page.goto("/competitors");

    const card = page.getByTestId("scan-summary");
    await expect(card).toBeVisible();
    await expect(card).toHaveAttribute("data-tone", "partial");
    await expect(page.getByTestId("scan-summary-line")).toContainText("Followers refreshed: 56 updated");

    for (const vp of VIEWPORTS) {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      await card.scrollIntoViewIfNeeded();
      await shot(page, "ui-polish-p1", `profiles-card-${vp.name}`);
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
      expect(overflow).toBe(false);
    }

    await page.setViewportSize({ width: 1440, height: 900 });
    const trigger = page.getByTestId("scan-details-toggle");
    await trigger.focus();
    await trigger.click();

    const dialog = page.getByTestId("scan-details");
    await expect(dialog).toBeVisible();
    // Defaults to Problems tab when problems exist.
    await expect(page.getByTestId("scan-details-tab-problems")).toHaveAttribute("aria-selected", "true");
    await expect(dialog.getByTestId("scan-details-row")).toHaveCount(1);

    // Raw error is behind expandable disclosure and redacted.
    await expect(page.getByTestId("scan-details-raw-error")).toHaveCount(0);
    await page.getByTestId("scan-details-error-toggle").click();
    const raw = page.getByTestId("scan-details-raw-error");
    await expect(raw).toBeVisible();
    await expect(raw).toContainText("[link]");
    await expect(raw).toContainText("Bearer [redacted]");
    await expect(raw).not.toContainText("tok_99999");

    // Switch to All tab: merged brand, collapsed no-change rows.
    await page.getByTestId("scan-details-tab-all").click();
    await expect(page.getByTestId("scan-details-collapsed-toggle")).toContainText("4 profiles with no change");
    await page.getByTestId("scan-details-collapsed-toggle").click();

    for (const vp of VIEWPORTS) {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      await shot(page, "ui-polish-p1", `profiles-popup-${vp.name}`);
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
      expect(overflow).toBe(false);
    }

    // Copy as text works without errors.
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.getByTestId("scan-details-copy").click();

    // Esc closes popup and returns focus to trigger.
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(trigger).toBeFocused();
    await assertNoErrors(errors);
  });

  test("organic scan with failures and credit-exhausted tone render correctly", async ({ page }) => {
    const errors = watchErrors(page);
    await installApiMocks(page, {
      posts: {
        ...POSTS_RESPONSE,
        status: "PARTIAL",
        scan: {
          runId: "posts-quota",
          runType: "competitor_posts",
          status: "partial",
          stoppedReason: "apify_credit_exhausted",
          costUsd: 0.0825,
          results: [
            { competitor: "Spa Ceylon", platform: "instagram", posts_added: 12, error: null },
            { competitor: "Janet", platform: "tiktok", posts_added: 0, error: "quota exceeded https://apify.com/billing" },
            { competitor: "Dreamron", platform: "youtube", posts_added: 0, error: null },
          ],
        },
      },
    });
    await page.goto("/competitors");

    const card = page.getByTestId("scan-summary");
    await expect(card).toBeVisible();
    await expect(card).toHaveAttribute("data-tone", "partial");
    await expect(page.getByTestId("scan-summary-title")).toHaveText("Apify credit exhausted");
    await expect(page.getByTestId("scan-summary-line")).toContainText("Apify credit is used up");

    await page.getByTestId("scan-details-toggle").click();
    await expect(page.getByTestId("scan-details-tab-problems")).toHaveAttribute("aria-selected", "true");
    await page.getByTestId("scan-details-tab-all").click();
    await expect(page.getByTestId("scan-details-collapsed-toggle")).toContainText("1 profile with no new posts");
    await page.keyboard.press("Escape");
    await assertNoErrors(errors);
  });
});

test.describe("Part 2: Ad Intelligence Check progress live and finished cards", () => {
  test("live progress: queued -> capturing 7 of 13 -> building report -> completed with report and details popup", async ({ page }) => {
    const errors = watchErrors(page);
    const ids13 = Array.from({ length: 13 }, (_, i) => `comp-${i + 1}`);
    const results7 = Array.from({ length: 7 }, (_, i) => ({
      name: `Brand ${i + 1}`,
      ads_kept: i + 1,
      snapshots: (i + 1) * 2,
      errors: [],
    }));
    const results13 = Array.from({ length: 13 }, (_, i) => ({
      name: `Brand ${i + 1}`,
      ads_kept: 2,
      snapshots: 4,
      errors: [],
      ...(i === 0 ? { tiktok_ads: { lines: ["TikTok Creative Center: 3 ads kept"] } } : {}),
      ...(i === 1 ? { google_ads: { lines: ["Google Ads Transparency: 2 ads kept"] } } : {}),
    }));

    let pollCount = 0;
    await installApiMocks(page);
    await page.route("**/api/competitors/check", (route) => {
      if (route.request().method() === "GET") {
        return route.fulfill(json({
          ...CHECK_RESPONSE,
          runs: [{
            id: "run-live",
            status: "queued",
            started_at: new Date(Date.now() - 10_000).toISOString(),
            competitor_ids: ids13,
            per_competitor_results: [],
          }],
        }));
      }
      return route.fulfill(json({
        runId: "run-live",
        status: "queued",
        competitorCount: 13,
        adsPerCompetitor: 2,
      }));
    });
    await page.route("**/api/competitors/check/run-live", (route) => {
      pollCount += 1;
      if (pollCount === 1) {
        return route.fulfill(json({
          run: {
            id: "run-live",
            status: "running",
            started_at: new Date(Date.now() - 45_000).toISOString(),
            competitor_ids: ids13,
            per_competitor_results: results7,
          },
          reportId: null,
        }));
      }
      if (pollCount === 2) {
        return route.fulfill(json({
          run: {
            id: "run-live",
            status: "running",
            started_at: new Date(Date.now() - 95_000).toISOString(),
            competitor_ids: ids13,
            per_competitor_results: results13,
          },
          reportId: null,
        }));
      }
      return route.fulfill(json({
        run: {
          id: "run-live",
          status: "completed",
          started_at: "2026-12-03T10:00:00Z",
          finished_at: "2026-12-03T10:02:10Z",
          cost_usd: 0.0525,
          competitor_ids: ids13,
          per_competitor_results: results13,
        },
        reportId: "rep-13",
      }));
    });

    await page.goto("/competitors");
    await page.getByRole("button", { name: /Ad Intelligence & Creative Library/i }).click();

    // Initial queued card from latest run on load.
    const progressCard = page.getByTestId("check-run-progress");
    await expect(progressCard).toBeVisible();
    await expect(progressCard).toHaveAttribute("data-state", "queued");
    await expect(progressCard).toHaveAttribute("data-indeterminate", "true");

    // Start check to trigger live polling through capturing -> building -> completed.
    await page.getByRole("button", { name: /^Check progress/i }).click();
    await page.getByRole("button", { name: /^Start check/i }).click();
    await page.keyboard.press("Escape");

    // Capturing 7 of 13 -> 48% and compact 3-row list with Show all.
    await expect(progressCard).toHaveAttribute("data-state", "capturing", { timeout: 10_000 });
    await expect(page.getByTestId("check-progress-count")).toContainText("Checked 7 of 13 competitors");
    await expect(page.getByTestId("check-progress-percent")).toHaveText("48%");
    await expect(page.getByTestId("check-progress-row")).toHaveCount(3);
    await page.getByTestId("check-progress-rows-toggle").click();
    await expect(page.getByTestId("check-progress-row")).toHaveCount(7);
    await shot(page, "ui-polish-p2", "check-capturing-1440");

    // Building report -> 90% cap (never 100% before completed).
    await expect(progressCard).toHaveAttribute("data-state", "building", { timeout: 10_000 });
    await expect(page.getByTestId("check-progress-percent")).toHaveText("90%");
    await expect(page.getByTestId("check-progress-phase")).toHaveText("Building report");

    // Completed outcome card with View report and View details.
    const outcomeCard = page.getByTestId("check-message");
    await expect(outcomeCard).toBeVisible({ timeout: 10_000 });
    await expect(outcomeCard).toHaveAttribute("data-tone", "succeeded");
    await expect(page.getByTestId("check-outcome-report")).toHaveAttribute("href", "/competitors/report/rep-13");

    for (const vp of VIEWPORTS) {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      await outcomeCard.scrollIntoViewIfNeeded();
      await shot(page, "ui-polish-p2", `check-completed-${vp.name}`);
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
      expect(overflow).toBe(false);
    }

    await page.setViewportSize({ width: 1440, height: 900 });
    const detailsBtn = page.getByTestId("check-details-toggle");
    await detailsBtn.focus();
    await detailsBtn.click();
    const detailsDialog = page.getByTestId("check-details-dialog");
    await expect(detailsDialog).toBeVisible();
    await expect(page.getByTestId("check-details-step-lines")).toContainText("TikTok Creative Center: 3 ads kept");
    await expect(page.getByTestId("check-details-step-lines")).toContainText("Google Ads Transparency: 2 ads kept");
    await shot(page, "ui-polish-p2", "check-details-popup-1440");

    await page.keyboard.press("Escape");
    await expect(detailsDialog).toHaveCount(0);
    await expect(detailsBtn).toBeFocused();
    await assertNoErrors(errors.filter((message) => !/status of 404/i.test(message)));
  });

  test("partial failure and failed check runs show amber/red cards with redacted error behind details", async ({ page }) => {
    const errors = watchErrors(page);
    await installApiMocks(page);
    await page.route("**/api/competitors/check", (route) => {
      if (route.request().method() === "GET") {
        return route.fulfill(json({
          ...CHECK_RESPONSE,
          runs: [{
            id: "run-partial",
            status: "completed",
            started_at: "2026-12-03T10:00:00Z",
            finished_at: "2026-12-03T10:01:30Z",
            cost_usd: 0.031,
            competitor_ids: ["a", "b", "c"],
            per_competitor_results: [
              { name: "Zeta", ads_kept: 3, snapshots: 4, errors: [] },
              { name: "Alpha", ads_kept: 0, snapshots: 0, errors: ["TOKEN=secret_xyz https://apify.com/run/9"] },
              { name: "Beta", ads_kept: 2, snapshots: 2, errors: [] },
            ],
          }],
        }));
      }
      return route.fulfill(json({ runId: "run-fail", status: "queued" }));
    });
    await page.route("**/api/competitors/check/run-fail", (route) => route.fulfill(json({
      run: {
        id: "run-fail",
        status: "failed",
        error_message: "Bearer secret_bearer_123 https://apify.com/billing",
        per_competitor_results: [],
      },
      reportId: null,
    })));

    await page.goto("/competitors");
    await page.getByRole("button", { name: /Ad Intelligence & Creative Library/i }).click();

    const outcome = page.getByTestId("check-message");
    await expect(outcome).toBeVisible();
    await expect(outcome).toHaveAttribute("data-tone", "partial");
    await expect(page.getByTestId("check-outcome-sentence")).toContainText("2 of 3 competitors checked, 1 failed.");
    await page.getByTestId("check-details-toggle").click();
    const firstRow = page.getByTestId("check-details-row").first();
    await expect(firstRow).toContainText("Alpha");
    await expect(firstRow).toHaveAttribute("data-state", "failed");
    await page.keyboard.press("Escape");

    // Trigger failed run.
    await page.getByRole("button", { name: /^Check progress/i }).click();
    await page.getByRole("button", { name: /^Start check/i }).click();
    await expect(outcome).toHaveAttribute("data-tone", "failed", { timeout: 10_000 });
    await expect(outcome).not.toContainText("secret_bearer_123");
    await page.getByTestId("check-details-toggle").click();
    await page.getByTestId("check-details-raw-error-toggle").click();
    await expect(page.getByTestId("check-details-raw-error")).toContainText("Bearer [redacted]");
    await expect(page.getByTestId("check-details-raw-error")).toContainText("[link]");
    await page.keyboard.press("Escape");
    await assertNoErrors(errors.filter((message) => !/status of 404/i.test(message)));
  });

  test("persistent View latest report button survives navigation, reload, active check, dismiss and 390px wrap", async ({ page }) => {
    const errors = watchErrors(page);
    const recentFinished = new Date(Date.now() - 10 * 60 * 1000).toISOString();
    const recentCreated = "2026-12-03T08:30:00Z";
    const completedRun = {
      id: "run-persisted",
      status: "completed",
      started_at: new Date(Date.now() - 12 * 60 * 1000).toISOString(),
      finished_at: recentFinished,
      cost_usd: 0.0412,
      competitor_ids: ["a", "b"],
      per_competitor_results: [
        { name: "Spa Ceylon", ads_kept: 3, snapshots: 6, errors: [] },
        { name: "Janet", ads_kept: 2, snapshots: 4, errors: [] },
      ],
      reportId: "rep-persisted",
      reportStatus: "ready",
      reportCreatedAt: recentCreated,
    };

    let checkMode = "empty";
    await installApiMocks(page, {
      report: {
        report: {
          id: "rep-persisted",
          created_at: recentCreated,
          status: "ready",
          model: "gpt-test",
          facts: { competitors: [] },
          markdown: "## Summary\nTest report",
        },
      },
    });
    await page.route("**/api/competitors/check", (route) => {
      if (route.request().method() === "POST") {
        return route.fulfill(json({ runId: "run-persisted", status: "queued" }));
      }
      if (checkMode === "empty") {
        return route.fulfill(json({ ...CHECK_RESPONSE, runs: [], reportId: null, latestReport: null }));
      }
      if (checkMode === "running-over-old") {
        return route.fulfill(json({
          ...CHECK_RESPONSE,
          runs: [
            {
              id: "run-new-active",
              status: "running",
              started_at: new Date(Date.now() - 30_000).toISOString(),
              competitor_ids: ["a", "b"],
              per_competitor_results: [{ name: "Spa Ceylon", ads_kept: 1, snapshots: 2, errors: [] }],
              reportId: null,
            },
            completedRun,
          ],
          reportId: null,
          latestReport: { id: "rep-persisted", status: "ready", createdAt: recentCreated, checkRunId: "run-persisted" },
        }));
      }
      if (checkMode === "stale") {
        const oldFinished = new Date(Date.now() - 30 * 60 * 60 * 1000).toISOString();
        return route.fulfill(json({
          ...CHECK_RESPONSE,
          runs: [{ ...completedRun, id: "run-old", finished_at: oldFinished, started_at: oldFinished }],
          reportId: "rep-persisted",
          latestReport: { id: "rep-persisted", status: "ready", createdAt: recentCreated, checkRunId: "run-old" },
        }));
      }
      return route.fulfill(json({
        ...CHECK_RESPONSE,
        runs: [completedRun],
        reportId: "rep-persisted",
        latestReport: { id: "rep-persisted", status: "ready", createdAt: recentCreated, checkRunId: "run-persisted" },
      }));
    });
    await page.route("**/api/competitors/check/run-persisted", (route) => route.fulfill(json({
      run: completedRun,
      reportId: "rep-persisted",
      reportStatus: "ready",
    })));

    // (c) No report yet -> button hidden; All reports link visible.
    await page.goto("/competitors");
    await page.getByRole("button", { name: /Ad Intelligence & Creative Library/i }).click();
    await expect(page.getByTestId("view-latest-report")).toHaveCount(0);
    await expect(page.getByTestId("all-reports-link")).toHaveAttribute("href", "/competitors/reports");

    // (a) Run completes -> persistent button and outcome card View report both show.
    checkMode = "completed";
    await page.getByRole("button", { name: /^Check progress/i }).click();
    await page.getByRole("button", { name: /^Start check/i }).click();
    const reportBtn = page.getByTestId("view-latest-report");
    await expect(reportBtn).toBeVisible({ timeout: 10_000 });
    await expect(reportBtn).toHaveAttribute("href", "/competitors/report/rep-persisted");
    await expect(page.getByTestId("check-outcome-report")).toHaveAttribute("href", "/competitors/report/rep-persisted");

    // (b) Navigate to report page and come back via goBack AND full reload.
    await reportBtn.click();
    await expect(page).toHaveURL(/\/competitors\/report\/rep-persisted/);
    await page.goBack();
    await page.getByRole("button", { name: /Ad Intelligence & Creative Library/i }).click();
    await expect(page.getByTestId("view-latest-report")).toHaveAttribute("href", "/competitors/report/rep-persisted");
    await expect(page.getByTestId("view-latest-report-date")).toContainText("Sri Lanka time");

    await page.reload();
    await page.getByRole("button", { name: /Ad Intelligence & Creative Library/i }).click();
    await expect(page.getByTestId("view-latest-report")).toHaveAttribute("href", "/competitors/report/rep-persisted");
    await expect(page.getByTestId("check-outcome-report")).toHaveAttribute("href", "/competitors/report/rep-persisted");

    // (f) Screenshots at 1440 / 820 / 390 with zero horizontal overflow.
    for (const vp of VIEWPORTS) {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      await page.getByTestId("view-latest-report").scrollIntoViewIfNeeded();
      await shot(page, "persistent-report", `controls-${vp.name}`);
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
      expect(overflow).toBe(false);
    }

    // (e) Dismiss outcome card -> persistent button remains.
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.getByTestId("check-outcome-dismiss").click();
    await expect(page.getByTestId("check-message")).toHaveCount(0);
    await expect(page.getByTestId("view-latest-report")).toBeVisible();

    // (d) New check running -> button still points at the previous completed report.
    checkMode = "running-over-old";
    await page.reload();
    await page.getByRole("button", { name: /Ad Intelligence & Creative Library/i }).click();
    await expect(page.getByTestId("check-run-progress")).toBeVisible();
    await expect(page.getByTestId("view-latest-report")).toHaveAttribute("href", "/competitors/report/rep-persisted");

    // Stale (>24h) run does not auto-show outcome card, but persistent button still shows.
    checkMode = "stale";
    await page.reload();
    await page.getByRole("button", { name: /Ad Intelligence & Creative Library/i }).click();
    await expect(page.getByTestId("check-message")).toHaveCount(0);
    await expect(page.getByTestId("view-latest-report")).toHaveAttribute("href", "/competitors/report/rep-persisted");

    await assertNoErrors(errors.filter((message) => !/status of 404/i.test(message)));
  });
});

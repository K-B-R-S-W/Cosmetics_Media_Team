/**
 * P13 — the two dashboard cards (rule 15).
 *
 * The forecast card shows the post growth tracker (no post actuals yet) and the talent
 * board ranks accounts. One post goes 100 -> 1,000,000 likes across four snapshots.
 */
import { test, expect } from "@playwright/test";
import { installApiMocks, watchErrors, assertNoErrors } from "./support/mockApi.mjs";
import { P13_DASHBOARD_RESPONSE, P13_GROWTH_RESPONSE, P13_SNAPSHOTS } from "./support/fixtures.mjs";
import { shot } from "./support/shots.mjs";

const json = (body) => ({ status: 200, contentType: "application/json", body: JSON.stringify(body) });

async function openDashboard(page) {
  await installApiMocks(page);
  // Playwright uses the LAST matching handler, so these must come after installApiMocks.
  await page.route(/\/api\/dashboard\/growth(\?.*)?$/, (route) => route.fulfill(json(P13_GROWTH_RESPONSE)));
  await page.route(/\/api\/dashboard(\?.*)?$/, (route) => route.fulfill(json(P13_DASHBOARD_RESPONSE)));
  await page.route(/\/api\/competitors\/posts\/[^/]+\/history(\?.*)?$/, (route) =>
    route.fulfill(json({ post: { id: "p13-post" }, snapshots: P13_SNAPSHOTS, count: P13_SNAPSHOTS.length })));
  await page.route(/\/api\/competitors\/posts\/refresh(\?.*)?$/, (route) => {
    if (route.request().method() === "POST") {
      return route.fulfill(json({ runId: "run-p13", status: "queued", maxItems: 30, maxUsd: 0.25 }));
    }
    return route.fulfill(json({ maxItems: 30, maxUsd: 0.25 }));
  });
  await page.route(/\/api\/competitors\/check\/[^/]+(\?.*)?$/, (route) =>
    route.fulfill(json({ run: { status: "completed" } })));
  await page.goto("/");
  await expect(page.getByTestId("growth-tracker")).toBeVisible();
}

test.describe("P13 dashboard cards", () => {
  test("the growth tracker shows 100 -> 1,000,000 with chips, sparkline and per-day rate", async ({ page }) => {
    const errors = watchErrors(page);
    await openDashboard(page);

    const row = page.getByTestId("growth-row").first();
    await expect(row).toContainText("Janet");
    await expect(row).toContainText("100");
    await expect(row).toContainText("1M");
    await expect(row).toContainText("+999,900");
    await expect(row).toContainText("x10,000");
    await expect(page.getByTestId("sparkline").first()).toBeVisible();

    // The four checkpoint chips, with "--" where nothing was captured.
    await expect(page.getByTestId("growth-row-chip-24h")).toContainText("2.5K");
    await expect(page.getByTestId("growth-row-chip-72h")).toContainText("--");
    await expect(page.getByTestId("growth-row-chip-7d")).toContainText("250K");
    await expect(page.getByTestId("growth-row-chip-30d")).toContainText("--");

    // Nobody prints a 0-lookalike for a missing reading.
    await expect(page.getByTestId("growth-tracker")).not.toContainText("undefined");
    await assertNoErrors(errors, "the growth tracker");
  });

  test("clicking a row opens the chart and the snapshot table", async ({ page }) => {
    await openDashboard(page);
    await page.getByTestId("growth-row").first().click();
    const dialog = page.getByTestId("growth-dialog");
    await expect(dialog).toBeVisible();
    await expect(page.getByTestId("growth-chart")).toBeVisible();
    await expect(page.getByTestId("growth-snapshot-table")).toBeVisible();
    await expect(page.getByTestId("growth-dialog-rows")).toContainText("4 readings");
    await expect(dialog).toContainText("1,000,000");
    await page.getByRole("button", { name: "Close" }).click();
    await expect(dialog).toHaveCount(0);
  });

  test("Refresh metrics asks first and states the cap", async ({ page }) => {
    await openDashboard(page);
    await page.getByTestId("refresh-metrics").click();
    const confirm = page.getByTestId("refresh-confirm");
    await expect(confirm).toBeVisible();
    await expect(confirm).toContainText("Re-checks 30 watched posts");
    await expect(confirm).toContainText("up to ~2 min");
    await expect(confirm).toContainText("$0.25");
    await page.getByTestId("refresh-confirm-yes").click();
    await expect(page.getByTestId("refresh-metrics")).toBeDisabled();
    await expect(page.getByTestId("growth-last-refreshed")).toContainText("Refreshing");
  });

  test("the talent board ranks accounts and puts unknown values last", async ({ page }) => {
    const errors = watchErrors(page);
    await openDashboard(page);

    const rows = page.getByTestId("leaderboard-row");
    await expect(rows).toHaveCount(3);
    // Ranked by followers: Janet 50K, Kiki 80K -> Kiki is first.
    await expect(rows.nth(0)).toContainText("Kiki beauty");
    await expect(rows.nth(0)).toContainText("80K");
    await expect(rows.nth(2)).toContainText("Cosmetics.lk");

    // P15: the Rank by control is a listbox now. Ranking by median views keeps "our"
    // unknown account last with "--".
    await page.getByTestId("leaderboard-metric").click();
    await page.getByTestId("rank-option").filter({ hasText: "Median views" }).click();
    await expect(rows.nth(0)).toContainText("Janet");
    await expect(rows.nth(1)).toContainText("Kiki beauty");
    await expect(rows.nth(2)).toContainText("--");

    // A row expands to the stat grid and the top reels (P15 replaced the run-on text).
    await rows.first().click();
    await expect(page.getByTestId("leaderboard-detail")).toBeVisible();
    await expect(page.getByTestId("leaderboard-stats")).toContainText("Median views");
    await expect(page.getByTestId("leaderboard-top-reels")).toBeVisible();

    // The platform filter narrows to one platform.
    await page.getByTestId("leaderboard-platform-instagram").click();
    await expect(rows).toHaveCount(1);
    await expect(rows.first()).toContainText("Kiki beauty");

    await expect(page.getByText("Creator / Account")).toBeVisible();
    await expect(page.getByText(/as of .*Sri Lanka time/)).toBeVisible();
    await assertNoErrors(errors, "the talent board");
  });

  test("the QC stat is labelled as a pass rate", async ({ page }) => {
    await openDashboard(page);
    await expect(page.getByText("QC PASS RATE")).toBeVisible();
    await expect(page.getByText("Reports with a PASS verdict")).toBeVisible();
    await expect(page.getByText("AVG QC SCORE")).toHaveCount(0);
  });

  test("screenshots at 1918 and 1366", async ({ page }) => {
    for (const viewport of [{ width: 1918, height: 1080 }, { width: 1366, height: 900 }]) {
      await page.setViewportSize(viewport);
      await openDashboard(page);
      // Wait for the real numbers, so the shot never catches the empty skeleton.
      await expect(page.getByTestId("growth-row").first()).toBeVisible();
      await expect(page.getByTestId("leaderboard-row").first()).toBeVisible();
      await shot(page, "p13", "dashboard-cards");
    }
  });
});

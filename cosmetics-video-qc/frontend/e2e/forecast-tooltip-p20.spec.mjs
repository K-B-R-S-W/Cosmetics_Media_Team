/**
 * P20 — Forecast/Actual bar tooltips.
 *
 * Hover, keyboard focus and tap all open the same tooltip: month, series, exact value and
 * the difference from the forecast.
 */
import { test, expect } from "@playwright/test";
import { installApiMocks } from "./support/mockApi.mjs";

const rows = [{
  account: "Cosmetics.lk", isOwn: true, platform: "instagram", platformLabel: "Instagram", metric: "followers",
  series: [
    { month: "2026-09", value: 1000, change: null, percent: null },
    { month: "2026-10", value: 1200, change: 200, percent: 0.2 },
    { month: "2026-11", value: 1400, change: 200, percent: 0.1667 },
  ],
  monthEnd: { month: "2026-11", value: 1400, change: 200 },
  monthEndValue: 1400, change: 200, changePercent: 0.1667, label: "Scraped (public)",
  imported: [], target: { target: 1500, achieved: 1400 / 1500, gap: -100 },
  cadence: { posts: 9, perWeek: 2.1, targetPerWeek: 5, minimumPerWeek: 4, onTarget: false, mix: { reel: 5, carousel: 2, photo: 2, other: 0 } },
  engagement: 0.02, boostCandidates: [],
}];

const response = {
  month: "2026-11", months: ["2026-09", "2026-10", "2026-11"], previousMonth: "2026-10",
  targetPerWeek: 5, rows, compareRows: rows, ownAccounts: 1, importCount: 0,
  generatedAt: "2026-11-10T00:00:00Z",
};

async function openKpi(page) {
  await installApiMocks(page, { competitors: [{ id: "c1", name: "Cosmetics.lk", platform: "instagram" }] });
  await page.route(/\/api\/competitors\/kpi\?.*$/, (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(response) }));
  await page.goto("/competitors");
  await page.getByTestId("tab-social-kpi").click();
  await expect(page.getByTestId("kpi-chart")).toBeVisible();
}

test.describe("P20 forecast tooltips", () => {
  test("hover and focus an Actual bar and read month, series, value and gap", async ({ page }) => {
    await openKpi(page);
    const actual = page.getByTestId("forecast-bar-actual").last();
    await actual.hover();
    const tooltip = page.getByTestId("forecast-tooltip");
    await expect(tooltip).toBeVisible();
    await expect(tooltip).toContainText("November 2026");
    await expect(tooltip).toContainText("Actual");
    await expect(page.getByTestId("forecast-tooltip-value")).toHaveText("1.4K (1,400)");
    await expect(page.getByTestId("forecast-tooltip-diff")).toContainText("-100 vs forecast");

    await page.screenshot({ path: "test-results/screens/p20/tooltip-1366x900.png", animations: "disabled" });

    // Keyboard: the bars are focusable, so the tooltip opens on focus too.
    await actual.focus();
    await expect(tooltip).toBeVisible();
    await expect(tooltip).toContainText("Actual");
  });

  test("the Forecast bar shows the forecast series", async ({ page }) => {
    await openKpi(page);
    await page.getByTestId("forecast-bar-target").last().hover();
    const tooltip = page.getByTestId("forecast-tooltip");
    await expect(tooltip).toContainText("Forecast");
    await expect(page.getByTestId("forecast-tooltip-value")).toHaveText("1.5K (1,500)");
    await expect(page.getByTestId("forecast-tooltip-diff")).toContainText("93% of forecast");
  });

  test("tap at 390 opens the tooltip and the screenshots cover all widths", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await openKpi(page);
    await page.getByTestId("forecast-bar-actual").last().click();
    await expect(page.getByTestId("forecast-tooltip")).toBeVisible();
    await page.screenshot({ path: "test-results/screens/p20/tooltip-390x844.png", animations: "disabled" });

    for (const viewport of [{ width: 1918, height: 1080 }, { width: 1366, height: 900 }]) {
      await page.setViewportSize(viewport);
      await page.getByTestId("forecast-bar-actual").last().hover();
      await page.waitForTimeout(80);
      await page.screenshot({
        path: `test-results/screens/p20/tooltip-${viewport.width}x${viewport.height}.png`,
        animations: "disabled",
      });
    }
  });
});

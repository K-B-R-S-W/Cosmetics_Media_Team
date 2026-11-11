/**
 * P20 — Social KPI "Compare with competitors".
 *
 * The API response carries both view models (`rows` = own, `compareRows` = all brands).
 * The test checks the visible-row ranking, the own highlight, the platform filter, the
 * sort buttons and the per-platform followers bars.
 */
import { test, expect } from "@playwright/test";
import { installApiMocks } from "./support/mockApi.mjs";

const accounts = [{ id: "c1", name: "Cosmetics.lk", platform: "instagram" }];

const cadence = (perWeek, reel, carousel, photo) => ({
  posts: Math.round(perWeek * 4),
  perWeek,
  targetPerWeek: 5,
  minimumPerWeek: 4,
  onTarget: perWeek >= 4,
  mix: { reel, carousel, photo, other: 0 },
});

const row = (account, platform, isOwn, monthEndValue, change, engagement, cad) => ({
  account, platform, isOwn,
  platformLabel: platform.charAt(0).toUpperCase() + platform.slice(1),
  metric: "followers",
  monthEndValue, change, changePercent: change ? change / (monthEndValue - change) : null,
  series: [], imported: [], target: { target: 10000, achieved: 1, gap: 0 },
  cadence: cad, engagement, boostCandidates: [],
});

const COMPARE = [
  row("Spa Ceylon", "instagram", false, 20000, 500, 0.021, cadence(3.2, 4, 1, 2)),
  row("Cosmetics.lk", "instagram", true, 12000, 900, 0.035, cadence(5.1, 6, 1, 1)),
  row("Janet", "instagram", false, 8000, 120, 0.012, cadence(2.4, 2, 0, 3)),
  row("Blushme", "instagram", false, 5000, -80, 0.008, cadence(1.1, 1, 0, 1)),
  row("Blushme", "tiktok", false, 9000, 300, 0.018, cadence(4.0, 3, 1, 0)),
];

const response = {
  month: "2026-11", months: ["2026-09", "2026-10", "2026-11"], previousMonth: "2026-10",
  targetPerWeek: 5, rows: [COMPARE[1]], compareRows: COMPARE, ownAccounts: 1,
  importCount: 0, generatedAt: "2026-11-10T00:00:00Z",
};

async function openCompare(page) {
  await installApiMocks(page, { competitors: accounts });
  await page.route(/\/api\/competitors\/kpi\?.*$/, (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(response) }));
  await page.goto("/competitors");
  await page.getByTestId("tab-social-kpi").click();
  await expect(page.getByTestId("social-kpi")).toBeVisible();
  await page.getByTestId("kpi-view-compare").click();
  await expect(page.getByTestId("compare-view")).toBeVisible();
}

const ranks = async (page) => page.getByTestId("compare-row").evaluateAll((nodes) =>
  nodes.map((node) => [node.getAttribute("data-rank"), node.getAttribute("data-own")]));

test.describe("P20 Social KPI compare", () => {
  test("ranks the visible rows, highlights ours and filters by platform", async ({ page }) => {
    await openCompare(page);

    expect(await ranks(page)).toEqual([
      ["1", "false"], ["2", "true"], ["3", "false"], ["4", "false"], ["5", "false"],
    ]);
    const ownRow = page.locator('[data-testid="compare-row"][data-own="true"]');
    await expect(ownRow).toContainText("Cosmetics.lk (us)");
    const ownBar = page.getByTestId("compare-bar-own").first();
    await expect(ownBar).toBeVisible();

    // Instagram only: Janet drops out of the TikTok group, ranks are recomputed.
    await page.getByTestId("compare-platform").selectOption("instagram");
    expect(await ranks(page)).toEqual([
      ["1", "false"], ["2", "true"], ["3", "false"], ["4", "false"],
    ]);
    await expect(page.getByTestId("compare-chart-tiktok")).toHaveCount(0);

    // Sorting by engagement reorders the display but not the followers rank.
    await page.getByTestId("compare-sort-engagement").click();
    const firstAccount = await page.getByTestId("compare-row").first().innerText();
    expect(firstAccount).toContain("Cosmetics.lk");
    expect(await ranks(page)).toEqual([
      ["2", "true"], ["1", "false"], ["3", "false"], ["4", "false"],
    ]);
  });

  test("has the message when there is no own brand", async ({ page }) => {
    await installApiMocks(page, { competitors: [] });
    await page.route(/\/api\/competitors\/kpi\?.*$/, (route) =>
      route.fulfill({
        status: 200, contentType: "application/json",
        body: JSON.stringify({ ...response, compareRows: COMPARE.map((entry) => ({ ...entry, isOwn: false })), ownAccounts: 0 }),
      }));
    await page.goto("/competitors");
    await page.getByTestId("tab-social-kpi").click();
    await page.getByTestId("kpi-view-compare").click();
    await expect(page.getByTestId("compare-no-own")).toContainText("Add our brands in Settings > Our brands.");
  });

  test("screenshots of the compare view at 1366, 1918 and 390", async ({ page }) => {
    await openCompare(page);
    await expect(page.getByTestId("compare-table")).toBeVisible();
    for (const viewport of [{ width: 1366, height: 950 }, { width: 1918, height: 1080 }, { width: 390, height: 844 }]) {
      await page.setViewportSize(viewport);
      await page.waitForTimeout(100);
      await page.screenshot({
        path: `test-results/screens/p20/compare-${viewport.width}x${viewport.height}.png`,
        animations: "disabled",
      });
    }
  });
});

/**
 * P23 — screenshots of the Social KPI tab without the admin-key row, both views.
 */
import { test, expect } from "@playwright/test";
import { installApiMocks } from "./support/mockApi.mjs";

const cadence = (perWeek, reel, carousel, photo) => ({
  posts: Math.round(perWeek * 4), perWeek, targetPerWeek: 5, minimumPerWeek: 4,
  onTarget: perWeek >= 4, mix: { reel, carousel, photo, other: 0 },
});

const row = (account, platform, isOwn, value, change, engagement, cad) => ({
  account, platform, isOwn,
  platformLabel: platform.charAt(0).toUpperCase() + platform.slice(1),
  metric: "followers", monthEndValue: value, change, changePercent: change ? 0.05 : null,
  series: [
    { month: "2026-09", value: value - 200, change: null, percent: null },
    { month: "2026-10", value: value - 100, change: 100, percent: 0.01 },
    { month: "2026-11", value, change, percent: 0.02 },
  ],
  monthEnd: { month: "2026-11", value, change },
  imported: [], target: { target: 16000, achieved: value / 16000, gap: value - 16000 },
  cadence: cad, engagement, boostCandidates: [],
});

const ROWS = [
  row("Cosmetics.lk", "instagram", true, 14000, 900, 0.035, cadence(5.1, 6, 1, 1)),
  row("Spa Ceylon", "instagram", false, 20000, 500, 0.021, cadence(3.2, 4, 1, 2)),
  row("Janet", "tiktok", false, 8000, 120, 0.012, cadence(2.4, 2, 0, 3)),
];

const RESPONSE = {
  month: "2026-11", months: ["2026-09", "2026-10", "2026-11"], previousMonth: "2026-10",
  targetPerWeek: 5, rows: [ROWS[0]], compareRows: ROWS, ownAccounts: 1, importCount: 0,
  generatedAt: "2026-11-10T00:00:00Z",
};

test("P23 Social KPI screenshots without an admin-key row", async ({ page }) => {
  await installApiMocks(page, { competitors: [{ id: "c1", name: "Cosmetics.lk", platform: "instagram" }] });
  await page.route(/\/api\/competitors\/kpi\?.*$/, (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(RESPONSE) }));

  for (const viewport of [{ width: 1366, height: 950 }, { width: 390, height: 844 }]) {
    await page.setViewportSize(viewport);
    await page.goto("/competitors");
    await page.getByTestId("tab-social-kpi").click();
    await expect(page.getByTestId("kpi-row").first()).toBeVisible();
    await expect(page.getByTestId("admin-key-field")).toHaveCount(0);
    await page.screenshot({
      path: `test-results/screens/p23/social-kpi-own-${viewport.width}x${viewport.height}.png`,
      animations: "disabled",
    });

    await page.getByTestId("kpi-view-compare").click();
    await expect(page.getByTestId("compare-table")).toBeVisible();
    await page.getByTestId("compare-view").scrollIntoViewIfNeeded();
    await page.screenshot({
      path: `test-results/screens/p23/social-kpi-compare-${viewport.width}x${viewport.height}.png`,
      animations: "disabled",
    });
  }
});

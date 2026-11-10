/**
 * P15 — re-baseline labels in the growth dialog.
 *
 * A rounded baseline from the old Facebook scraper must not be compared with an exact
 * reading: the dialog says "approx." and "re-baselined on <date>" instead of a growth
 * number, and only a second comparable capture produces real growth.
 */
import { test, expect } from "@playwright/test";
import { installApiMocks, watchErrors, assertNoErrors } from "./support/mockApi.mjs";
import { P13_DASHBOARD_RESPONSE, P13_GROWTH_RESPONSE } from "./support/fixtures.mjs";

const json = (body) => ({ status: 200, contentType: "application/json", body: JSON.stringify(body) });

const MOVER = P13_GROWTH_RESPONSE.windows[7][0];
const GROWTH = { ...P13_GROWTH_RESPONSE, windows: { 7: [MOVER], 30: [MOVER] }, metric: "views" };

const HISTORY = [
  { id: "a", captured_at: "2026-10-01T00:00:00Z", source: "baseline", views: 9300, precision: { views: "compact_rounded" }, source_actor: null },
  { id: "b", captured_at: "2026-11-01T00:00:00Z", source: "manual_refresh", views: 9597, precision: { views: "exact" }, source_actor: "chronometrica/facebook-metrics-scraper" },
];

async function openDialog(page, snapshots) {
  await installApiMocks(page);
  await page.route(/\/api\/dashboard\/growth(\?.*)?$/, (route) => route.fulfill(json(GROWTH)));
  await page.route(/\/api\/dashboard(\?.*)?$/, (route) => route.fulfill(json(P13_DASHBOARD_RESPONSE)));
  await page.route(/\/api\/competitors\/posts\/[^/]+\/history(\?.*)?$/, (route) =>
    route.fulfill(json({ post: { id: "p" }, snapshots, count: snapshots.length })));
  await page.goto("/");
  await expect(page.getByTestId("growth-tracker")).toBeVisible();
  await page.getByTestId("growth-row").first().click();
  await expect(page.getByTestId("growth-dialog")).toBeVisible();
  // The dialog defaults to Likes; the re-baseline fixture is for Views.
  await page.getByTestId("growth-dialog").getByRole("button", { name: "views" }).click();
}

test.describe("P15 growth re-baseline", () => {
  test("a rounded baseline is a boundary: no growth, and it says where growth restarts", async ({ page }) => {
    const errors = watchErrors(page);
    await openDialog(page, HISTORY);
    await expect(page.getByTestId("growth-rebaselined")).toContainText("re-baselined on 01/10/2026");
    await expect(page.getByTestId("growth-dialog-summary")).toContainText("--");
    await assertNoErrors(errors, "the re-baseline dialog");
  });

  test("a second comparable capture reports growth, and keeps the boundary date", async ({ page }) => {
    await openDialog(page, [
      ...HISTORY,
      { id: "c", captured_at: "2026-11-10T00:00:00Z", source: "manual_refresh", views: 12000, precision: { views: "exact" }, source_actor: "chronometrica/facebook-metrics-scraper" },
    ]);
    const summary = page.getByTestId("growth-dialog-summary");
    await expect(summary).toContainText("9.6K");
    await expect(summary).toContainText("12K");
    await expect(summary).toContainText("+2,403");
    await expect(page.getByTestId("growth-rebaselined")).toBeVisible();
  });

  test("a baseline-only post asks for a second capture", async ({ page }) => {
    await openDialog(page, [HISTORY[0]]);
    await expect(page.getByTestId("growth-dialog-summary")).toContainText("needs a second capture");
  });
});

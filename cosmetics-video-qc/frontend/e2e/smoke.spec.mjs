/**
 * P4.2 STEP 5 — regression smoke for the rest of the app.
 *
 * The other tabs of /competitors (Organic Feed & Trends and the TikTok empty state) and
 * the report pages must keep working, and NO test may log a console.error or throw an
 * uncaught pageerror.
 */
import { test, expect } from "@playwright/test";
import { installApiMocks, watchErrors, assertNoErrors } from "./support/mockApi.mjs";
import { REPORT_RESPONSE, REPORTS_LIST_RESPONSE } from "./support/fixtures.mjs";
import { shotAtAllViewports } from "./support/shots.mjs";

test.describe("regression smoke", () => {
  test("the Organic Feed & Trends tab renders", async ({ page }) => {
    const errors = watchErrors(page);
    await installApiMocks(page);
    await page.goto("/competitors");
    await expect(page.getByText("New turmeric glow serum for the festive season")).toBeVisible();
    await expect(page.getByText(/SOCIAL FEED MONITOR/i)).toBeVisible();
    await expect(page.getByTestId("post-media-type").first()).toBeVisible();
    await shotAtAllViewports(page, "step5", "organic-tab");
    await assertNoErrors(errors);
  });

  test("the TikTok empty state explains itself", async ({ page }) => {
    const errors = watchErrors(page);
    await installApiMocks(page);
    await page.goto("/competitors");
    await page.getByRole("button", { name: /Ad Intelligence & Creative Library/i }).click();
    await page.getByRole("button", { name: /TikTok ads \(partial\)/i }).click();
    await expect(page.getByText(/No TikTok ads found for our competitors/i)).toBeVisible();
    await shotAtAllViewports(page, "step5", "tiktok-empty");
    // The ads tab renders one deliberately expired fixture image (a 404); nothing else.
    await assertNoErrors(errors.filter((message) => !/status of 404/i.test(message)));
  });

  test("a saved report renders", async ({ page }) => {
    const errors = watchErrors(page);
    await installApiMocks(page, { report: REPORT_RESPONSE });
    await page.goto("/competitors/report/720171ee-0000-4000-8000-000000000000");
    await expect(page.getByRole("heading", { name: /Competitor progress report/i })).toBeVisible();
    await expect(page.getByText(/Spa Ceylon grew its Instagram audience/i)).toBeVisible();
    await expect(page.getByText(/Recommended actions/i)).toBeVisible();
    await shotAtAllViewports(page, "step5", "report-page");
    await assertNoErrors(errors);
  });

  test("the past-reports list renders", async ({ page }) => {
    const errors = watchErrors(page);
    await installApiMocks(page, { reports: REPORTS_LIST_RESPONSE });
    await page.goto("/competitors/reports");
    await expect(page.getByRole("heading", { name: /Competitor reports/i })).toBeVisible();
    await expect(page.getByText(/Open report/i).first()).toBeVisible();
    await shotAtAllViewports(page, "step5", "reports-list");
    await assertNoErrors(errors);
  });
});

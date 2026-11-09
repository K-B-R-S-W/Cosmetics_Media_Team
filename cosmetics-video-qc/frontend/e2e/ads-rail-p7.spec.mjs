/**
 * P7 — the competitor ad rail (rule 15).
 *
 * 25 ads must stay on a horizontal, scroll-snapped rail with arrows/keyboard/swipe,
 * a "3 / 12" indicator and a Show all toggle; one ad must not show controls; the page
 * must still scroll vertically at every viewport.
 */
import { test, expect } from "@playwright/test";
import { installApiMocks, watchErrors, assertNoErrors } from "./support/mockApi.mjs";
import { MANY_ADS_RESPONSE, ONE_AD_RESPONSE } from "./support/fixtures.mjs";
import { VIEWPORTS, shot } from "./support/shots.mjs";

async function openAds(page, ads) {
  await installApiMocks(page, { ads });
  await page.goto("/competitors");
  await page.getByRole("button", { name: /Ad Intelligence & Creative Library/i }).click();
  await page.getByRole("button", { name: /All Ad Networks/i }).click();
  await expect(page.getByTestId("ad-rail")).toBeVisible();
}

async function captureViewports(page, name) {
  for (const viewport of VIEWPORTS) {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await shot(page, "p7", name);
  }
}

test.describe("P7 ad rail", () => {
  test("25 ads scroll in a rail, keep the page vertical scroll, and Show all works", async ({ page }) => {
    const errors = watchErrors(page);
    await openAds(page, MANY_ADS_RESPONSE);
    await expect(page.getByTestId("ad-rail-index")).toHaveText("1 / 25");
    await captureViewports(page, "p7-ads-rail-25");

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.getByTestId("ad-rail-next").click();
    await page.waitForTimeout(650);
    await expect(page.getByTestId("ad-rail-index")).toHaveText("2 / 25");

    await page.mouse.wheel(0, 1200);
    await page.waitForTimeout(200);
    expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(0);

    await page.getByTestId("ad-rail-show-all").click();
    await expect(page.getByTestId("ad-rail-all")).toBeVisible();
    await expect(page.locator('[data-testid="ad-media"]')).toHaveCount(25);
    await captureViewports(page, "p7-ads-show-all");

    await page.getByRole("button", { name: /Show slider/i }).click();
    await expect(page.getByTestId("ad-rail")).toBeVisible();
    await assertNoErrors(errors, "the 25-ad rail");
  });

  test("one ad shows 1 / 1 and no rail controls", async ({ page }) => {
    const errors = watchErrors(page);
    await openAds(page, ONE_AD_RESPONSE);
    await expect(page.getByTestId("ad-rail-index")).toHaveText("1 / 1");
    await expect(page.getByTestId("ad-rail-next")).toHaveCount(0);
    await expect(page.getByTestId("ad-rail-show-all")).toHaveCount(0);
    await captureViewports(page, "p7-ads-rail-1");
    await assertNoErrors(errors, "the one-ad rail");
  });

  test("the rail is usable at 390 without blocking the page", async ({ page }) => {
    const errors = watchErrors(page);
    await openAds(page, MANY_ADS_RESPONSE);
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(page.getByTestId("ad-rail")).toBeVisible();
    await page.getByTestId("ad-rail-next").click();
    await page.waitForTimeout(650);
    await page.mouse.wheel(0, 900);
    await page.waitForTimeout(200);
    expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(0);
    await shot(page, "p7", "p7-ads-rail-390");
    await assertNoErrors(errors, "the 390 rail");
  });
});

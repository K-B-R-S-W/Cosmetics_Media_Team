/** The schedule dialog's "Product Intel" checkbox: shown, off by default, saved, and it fits at 1440/820/390. */
import { test, expect } from "@playwright/test";
import { installApiMocks, watchErrors, assertNoErrors } from "./support/mockApi.mjs";
import { POSTS_RESPONSE } from "./support/fixtures.mjs";
import { shot } from "./support/shots.mjs";
import { scheduleStatus } from "../src/lib/competitorSchedule.js";

const json = (body) => ({ status: 200, contentType: "application/json", body: JSON.stringify(body) });
const VIEWPORTS = [{ width: 1440, height: 900 }, { width: 820, height: 1100 }, { width: 390, height: 844 }];

for (const viewport of VIEWPORTS) {
  test(`Product Intel checkbox at ${viewport.width}px`, async ({ page }) => {
    const errors = watchErrors(page);
    const saved = [];
    const initial = scheduleStatus(null);
    await page.setViewportSize(viewport);
    await installApiMocks(page);
    await page.route(/\/api\/competitors(\?.*)?$/, (route) => route.fulfill(json({ ...POSTS_RESPONSE, schedule: initial })));
    await page.route(/\/api\/competitors\/schedule(\?.*)?$/, (route) => {
      if (route.request().method() === "GET") return route.fulfill(json({ schedule: initial, saved: false }));
      const body = JSON.parse(route.request().postData() || "{}");
      saved.push(body);
      return route.fulfill(json({
        success: true, saved: true,
        schedule: scheduleStatus({ enabled: body.enabled, weekday: body.weekday, scan_product_intel: body.scanProductIntel }),
      }));
    });
    await page.goto("/competitors");
    await page.getByTestId("schedule-control").click();
    const box = page.getByTestId("schedule-product-intel");
    await expect(box).toBeVisible();
    await expect(box).not.toBeChecked();
    await page.getByTestId("schedule-enabled").check();
    await box.check();
    await box.scrollIntoViewIfNeeded();
    await shot(page, "schedule-product-intel", "dialog");
    const panel = page.getByTestId("schedule-dialog");
    const panelBox = await panel.boundingBox();
    expect(panelBox.x).toBeGreaterThanOrEqual(0);
    expect(panelBox.x + panelBox.width).toBeLessThanOrEqual(viewport.width + 1);
    await page.getByRole("button", { name: /^Save/ }).click();
    await expect.poll(() => saved.length).toBeGreaterThan(0);
    expect(saved[0].scanProductIntel).toBe(true);
    await assertNoErrors(errors, "schedule dialog");
  });
}

/**
 * The shared "Running now" list failing must say so (no silent blank) and recover.
 */
import { test, expect } from "@playwright/test";

const json = (body, status = 200) => ({ status, contentType: "application/json", body: JSON.stringify(body) });

test("a failing live job list shows a note and clears when it recovers", async ({ page }) => {
  let healthy = false;
  await page.route(/\/api\/analyze\/active(\?.*)?$/, (route) => (
    healthy ? route.fulfill(json({ jobs: [] })) : route.fulfill(json({ error: "Internal server error" }, 500))
  ));
  await page.route(/\/api\/analyze\/history(\?.*)?$/, (route) => route.fulfill(json({ jobs: [] })));
  await page.route(/\/api\/settings\/qc-ai-findings(\?.*)?$/, (route) => route.fulfill(json({ state: "off" })));
  await page.route(/\/api\/health(\?.*)?$/, (route) => route.fulfill(json({ status: "ok", worker: "online", heartbeatFreshness: "fresh", onDemandWorker: false })));

  await page.goto("/analyzer");
  await expect(page.getByTestId("active-jobs-error")).toBeVisible();
  for (const width of [1440, 820, 390]) {
    await page.setViewportSize({ width, height: 900 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(1);
    await page.screenshot({ path: `test-results/screens/active-jobs-error/error-${width}.png`, animations: "disabled" });
  }
  healthy = true;
  await expect(page.getByTestId("active-jobs-error")).toBeHidden({ timeout: 12_000 });
});

/** Dashboard forecast error wording, and the four length limits in Settings. */
import { test, expect } from "@playwright/test";
import { installApiMocks } from "./support/mockApi.mjs";

const json = (body) => ({ status: 200, contentType: "application/json", body: JSON.stringify(body) });
const dashboard = {
  videosAnalyzed: 69, mustFixRate: "40.6%", avgQcScore: "16%", calibrationMape: "167.7%", actualsCount: 9, linkedCount: 9,
  checkpointCount: 17, presenters: [], leaderboard: { rows: [], total: 0, accounts: 0, metric: "followers" },
  asOf: "2026-12-23T00:00:00Z", recentReports: [],
};
const SIZES = [{ width: 1440, height: 900 }, { width: 820, height: 1100 }, { width: 390, height: 844 }];
const noSideScroll = (page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);

test("the Dashboard calls the forecast number an error, not an accuracy", async ({ page }) => {
  await installApiMocks(page);
  await page.route(/\/api\/dashboard(\?.*)?$/, (route) => route.fulfill(json(dashboard)));
  for (const size of SIZES) {
    await page.setViewportSize(size);
    await page.goto("/");
    await expect(page.getByText("FORECAST ERROR", { exact: true })).toBeVisible();
    await expect(page.getByText("Average miss, lower is better")).toBeVisible();
    await expect(page.getByTestId("forecast-card")).toContainText("Average forecast error");
    await expect(page.getByTestId("forecast-card")).toContainText("Measured on 9 analyzed videos with actual views. Lower is better.");
    await expect(page.getByText(/MAPE|Prediction accuracy score/)).toHaveCount(0);
    expect(await noSideScroll(page)).toBe(true);
    await page.screenshot({ path: `test-results/screens/older/dashboard-${size.width}.png`, animations: "disabled" });
    await page.getByTestId("forecast-card").screenshot({ path: `test-results/screens/older/card-${size.width}.png`, animations: "disabled" });
  }
});

test("Settings has a length limit for all four platforms and saves it", async ({ page }) => {
  await installApiMocks(page);
  let saved = null;
  await page.route(/\/api\/settings(\?.*)?$/, async (route) => {
    if (route.request().method() === "POST") {
      saved = route.request().postDataJSON();
      return route.fulfill(json({ success: true }));
    }
    return route.fulfill(json({
      brand: { prohibitedClaims: "cure", mandatoryCta: "Shop", transformationDisclaimer: "Results vary" },
      // A row saved before Facebook had its own limit.
      platforms: { hookWindowSec: 3, minSceneChanges: 2, targetLufs: "-14.0 LUFS", voiceMusicHeadroom: "+6.0 dB",
        tiktokMaxDuration: "60s max", reelsMaxDuration: "90s max", shortsMaxDuration: "60s max" },
      cost: { dailySpendCap: 5, monthlyBudgetCeiling: 50, primaryVisionModel: "gemini-3.1-pro-preview", transcriptionProvider: "Gemini", fallbackPolicy: "Single key" },
    }));
  });
  await page.goto("/settings");
  await page.getByRole("button", { name: /Platform Thresholds/i }).click();
  const facebook = page.getByLabel("Facebook Reels");
  await expect(facebook).toHaveValue("180s max");
  await expect(page.getByLabel(/^TikTok \(optimal/)).toHaveValue("60s max");
  await page.getByLabel(/^TikTok \(optimal/).fill("3 min");
  for (const size of SIZES) {
    await page.setViewportSize(size);
    await facebook.scrollIntoViewIfNeeded();
    expect(await noSideScroll(page)).toBe(true);
    await page.screenshot({ path: `test-results/screens/older/settings-${size.width}.png`, animations: "disabled" });
  }
  await page.getByRole("button", { name: /Save Changes/i }).click();
  await expect.poll(() => saved?.platforms?.facebookMaxDuration).toBe("180s max");
  expect(saved.platforms.tiktokMaxDuration).toBe("3 min");
});

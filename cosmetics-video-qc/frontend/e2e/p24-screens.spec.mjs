/**
 * P24 — screenshots: tracked table with an active (re-enabled) brand, ads loading
 * skeleton, and the ads error state with Retry, at 1366 and 390.
 */
import { test, expect } from "@playwright/test";

const SETTINGS = {
  brand: { prohibitedClaims: "cure", mandatoryCta: "Shop", transformationDisclaimer: "Results vary." },
  platforms: { hookWindowSec: 3, minSceneChanges: 2, targetLufs: "-14.0 LUFS", voiceMusicHeadroom: "+6.0 dB", tiktokMaxDuration: "60s max", reelsMaxDuration: "90s max", shortsMaxDuration: "60s max" },
  cost: { dailySpendCap: 20, monthlyBudgetCeiling: 50, primaryVisionModel: "g", transcriptionProvider: "t", fallbackPolicy: "Single key" },
  modelRouting: { visionModel: "g", transcribeModel: "t", fallbackPolicy: "Single key", monthlyBudgetEnforced: false },
};

const ROWS = [{
  id: "s-1", name: "Spa Ceylon", instagram_handle: "https://www.instagram.com/spaceylonofficial",
  tiktok_handle: "https://www.tiktok.com/@spaceylonofficial", facebook_url: "https://www.facebook.com/SpaCeylonAyurveda",
  youtube_url: "https://www.youtube.com/@SpaCeylonAyurvedaWellness", website_domain: "spaceylon.com",
  search_keywords: [], active: 1, is_own: false,
}];

const ORGANIC = {
  status: "STANDBY", postsIngested: 0, platformCounts: {}, platformRows: {}, youtube: { rows: 0, token: false, dataApiKey: false },
  schedule: { weekday: "sunday", hour: 3, text: "" }, scan: { runId: null, status: null, results: [] },
  total: 0, offset: 0, limit: 50, sort: "newest", posts: [],
};

async function openSettings(page) {
  await page.route(/\/api\/settings$/, (r) => r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(SETTINGS) }));
  await page.route(/\/api\/settings\/costs(\?.*)?$/, (r) => r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ todayTotalUsd: 0, monthTotalUsd: 0, dailyBudgetUsd: 20, remainingUsd: 20, budgetReached: false, perVideo: [], total: 0, rows: [] }) }));
  await page.route(/\/api\/settings\/competitors(\?.*)?$/, (r) => {
    const scope = new URL(r.request().url()).searchParams.get("scope");
    r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(scope === "own" ? [] : ROWS) });
  });
  await page.addInitScript(() => { window.__qc_admin_unlocked = true; });
  await page.goto("/settings");
  await page.getByRole("button", { name: /API Keys & Secrets/i }).click();
  await expect(page.getByTestId("competitor-row").first()).toBeVisible();
}

async function mountCompetitors(page, mode) {
  await page.route(/\/api\/competitors(\?.*)?$/, (r) => {
    if (r.request().method() !== "GET") return r.fulfill({ status: 200, body: "{}" });
    r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(ORGANIC) });
  });
  await page.route(/\/api\/competitors\/ads\?.*$/, async (r) => {
    const url = new URL(r.request().url());
    if (url.searchParams.get("countsOnly") === "1") {
      return r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ countsOnly: true, counts: { active: 0, inactive: 0, total: 0 }, totalAds: 0, platforms: [], ads: [] }) });
    }
    if (mode === "error") {
      return r.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ error: "Ads service unavailable" }) });
    }
    await new Promise((resolve) => setTimeout(resolve, 4000));
    return r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ counts: { active: 0, inactive: 0, total: 0 }, totalAds: 0, platforms: [], ads: [] }) });
  });
  await page.goto("/competitors");
}

test.describe("P24 screenshots", () => {
  test("tracked table with an active brand", async ({ page }) => {
    await openSettings(page);
    for (const viewport of [{ width: 1366, height: 900 }, { width: 390, height: 844 }]) {
      await page.setViewportSize(viewport);
      await page.getByTestId("competitor-row").first().scrollIntoViewIfNeeded();
      await page.waitForTimeout(80);
      await page.screenshot({ path: `test-results/screens/p24/tracked-${viewport.width}x${viewport.height}.png`, animations: "disabled" });
    }
  });

  test("ads loading skeleton", async ({ page }) => {
    await mountCompetitors(page, "slow");
    await page.getByTestId("tab-ads").click();
    await expect(page.getByTestId("ads-loading")).toBeVisible();
    for (const viewport of [{ width: 1366, height: 900 }, { width: 390, height: 844 }]) {
      await page.setViewportSize(viewport);
      await page.waitForTimeout(80);
      await page.screenshot({ path: `test-results/screens/p24/loading-${viewport.width}x${viewport.height}.png`, animations: "disabled" });
    }
  });

  test("ads error with Retry", async ({ page }) => {
    await mountCompetitors(page, "error");
    await page.getByTestId("tab-ads").click();
    await expect(page.getByTestId("ads-error")).toBeVisible();
    for (const viewport of [{ width: 1366, height: 900 }, { width: 390, height: 844 }]) {
      await page.setViewportSize(viewport);
      await page.waitForTimeout(80);
      await page.screenshot({ path: `test-results/screens/p24/error-${viewport.width}x${viewport.height}.png`, animations: "disabled" });
    }
  });
});

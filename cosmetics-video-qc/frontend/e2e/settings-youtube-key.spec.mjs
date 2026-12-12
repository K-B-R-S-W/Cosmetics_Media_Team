/**
 * Settings > API Keys & Secrets: the dedicated "YouTube Data API v3" card.
 * Every endpoint is mocked; the key itself never appears in a response or the page text
 * once masked. Checks locked/unlocked, Configured / Not configured, Test key outcomes.
 */
import { test, expect } from "@playwright/test";
import { installApiMocks, watchErrors, assertNoErrors } from "./support/mockApi.mjs";
import { shot } from "./support/shots.mjs";

const SETTINGS = {
  brand: { prohibitedClaims: "", mandatoryCta: "", transformationDisclaimer: "" },
  platforms: { hookWindowSec: 3, minSceneChanges: 2, targetLufs: "-14.0 LUFS", voiceMusicHeadroom: "+6.0 dB", tiktokMaxDuration: "60s", reelsMaxDuration: "90s", shortsMaxDuration: "60s" },
  cost: { dailySpendCap: 20, monthlyBudgetCeiling: 50, primaryVisionModel: "m", transcriptionProvider: "t", fallbackPolicy: "f" },
  modelRouting: { visionModel: "m", transcribeModel: "t", fallbackPolicy: "f", monthlyBudgetEnforced: false },
};

async function openKeys(page, { youtubeConfigured }) {
  await installApiMocks(page);
  await page.route(/\/api\/settings(\?.*)?$/, (route) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(SETTINGS) }));
  await page.route(/\/api\/settings\/competitors(\?.*)?$/, (route) => route.fulfill({ status: 200, contentType: "application/json", body: "[]" }));
  await page.route(/\/api\/settings\/costs(\?.*)?$/, (route) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ todayTotalUsd: 0, monthTotalUsd: 0, dailyBudgetUsd: 20, remainingUsd: 20, budgetReached: false, perVideo: [], total: 0, rows: [] }) }));
  await page.route(/\/api\/settings\/keys(\?.*)?$/, (route) => route.fulfill({
    status: 200, contentType: "application/json",
    body: JSON.stringify({
      unlocked: true,
      gemini: { GEMINI_API_KEY_VIDEO: "" }, acrcloud: {}, rapidapi: { RAPIDAPI_KEY: "" },
      youtube: { YOUTUBE_API_KEY: youtubeConfigured ? "••••••••" : "" }, apify: {},
    }),
  }));
  await page.addInitScript(() => { window.__qc_admin_unlocked = true; });
  await page.goto("/settings");
  await page.getByRole("button", { name: /API Keys & Secrets/i }).click();
  await page.getByPlaceholder("Enter admin password...").fill("a-long-admin-password");
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("youtube-api-card")).toBeVisible();
}

const VIEWPORTS = [{ width: 1440, height: 900 }, { width: 820, height: 1000 }, { width: 390, height: 844 }];

test.describe("Settings YouTube Data API v3 card", () => {
  test("shows Not configured, then Configured, with its own card and no overflow", async ({ page }) => {
    const errors = watchErrors(page);
    await openKeys(page, { youtubeConfigured: false });
    await expect(page.getByTestId("youtube-key-status")).toHaveText("Not configured");
    await expect(page.getByTestId("youtube-api-card")).toContainText("YOUTUBE DATA API V3");
    await expect(page.getByTestId("youtube-api-card")).toContainText("10,000 units per day");
    for (const viewport of VIEWPORTS) {
      await page.setViewportSize(viewport);
      const o = await page.evaluate(() => ({ s: document.documentElement.scrollWidth, c: document.documentElement.clientWidth }));
      expect(o.s).toBeLessThanOrEqual(o.c + 1);
      await page.getByTestId("youtube-api-card").scrollIntoViewIfNeeded();
      await shot(page, "youtube-key", "not-configured");
    }
    await page.getByLabel("Google Cloud API Key (YouTube Data API v3)").or(page.locator("#settings-key-youtube")).fill("AIza-typed-key");
    await expect(page.getByTestId("youtube-key-status")).toHaveText("Configured");
    await assertNoErrors(errors, "the YouTube key card");
  });

  test("Test key needs the admin key, then reports ok, invalid and quota without echoing the key", async ({ page }) => {
    const errors = watchErrors(page);
    await openKeys(page, { youtubeConfigured: true });
    const outcomes = [
      { ok: true, status: "ok", message: "Key works (1 quota unit used)." },
      { ok: false, status: "invalid", message: "YouTube rejected the key (invalid, restricted, or API not enabled)." },
      { ok: false, status: "quota", message: "Key is valid but today's quota is used up." },
    ];
    let call = 0;
    let sentHeaders = null;
    await page.route(/\/api\/settings\/keys\/test-youtube$/, (route) => {
      sentHeaders = route.request().headers();
      const body = outcomes[Math.min(call, outcomes.length - 1)];
      call += 1;
      return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(body) });
    });

    await page.getByTestId("youtube-key-test").click();
    await expect(page.getByTestId("youtube-key-result")).toContainText("Enter the admin authorization key");
    expect(call).toBe(0);

    await page.locator("#settings-admin-key").fill("a-long-admin-password");
    await page.getByTestId("youtube-key-test").click();
    await expect(page.getByTestId("youtube-key-result")).toContainText("Key works");
    expect(sentHeaders["x-admin-key"]).toBe("a-long-admin-password");
    await shot(page, "youtube-key", "test-ok");

    await page.getByTestId("youtube-key-test").click();
    await expect(page.getByTestId("youtube-key-result")).toContainText("rejected the key");
    await page.getByTestId("youtube-key-test").click();
    await expect(page.getByTestId("youtube-key-result")).toContainText("quota is used up");
    await expect(page.locator("body")).not.toContainText("AIza");
    await assertNoErrors(errors, "Test key");
  });
});

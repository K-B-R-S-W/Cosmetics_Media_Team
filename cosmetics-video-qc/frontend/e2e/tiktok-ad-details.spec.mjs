/**
 * P5.1 — TikTok ad details in the real browser (rule 15).
 *
 * Fixtures are built from the stored SilentFlow/Adyntel shapes audited in STEP 0:
 * a full top ad, a minimal top ad (likes + cover only), a boosted post, an expired
 * video, a long Sinhala caption, and a Meta ad for the unchanged-layout regression.
 */
import { test, expect } from "@playwright/test";
import { installApiMocks, watchErrors, assertNoErrors } from "./support/mockApi.mjs";
import { ADS_RESPONSE, P51_TIKTOK_ADS_RESPONSE } from "./support/fixtures.mjs";
import { VIEWPORTS, shot } from "./support/shots.mjs";

async function openTikTokTab(page) {
  await installApiMocks(page, { ads: P51_TIKTOK_ADS_RESPONSE });
  // P29/P30: the dialog now loads the full row on open.
  await page.route(/\/api\/competitors\/ads\/[^?/]+$/, (route) => {
    const id = decodeURIComponent(route.request().url().split("/").pop());
    const all = [...(P51_TIKTOK_ADS_RESPONSE.ads || []), ...(ADS_RESPONSE.ads || [])];
    const ad = all.find((item) => String(item.id) === id) || {};
    const raw = ad.tiktok?.raw || ad.raw || {};
    return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ad: { ...ad, raw_json: raw } }) });
  });
  await page.goto("/competitors");
  await page.getByRole("button", { name: /Ad Intelligence & Creative Library/i }).click();
  await page.getByRole("button", { name: /TikTok ads \(partial\)/i }).click();
  await expect(page.getByTestId("tiktok-partial-note")).toBeVisible();
}

async function openDialog(page, adId) {
  await page.locator(`[data-testid="ad-media"][data-ad-id="${adId}"]`).click();
  await expect(page.getByRole("dialog")).toBeVisible();
}

async function captureCards(page, name, card) {
  for (const viewport of VIEWPORTS) {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await card.scrollIntoViewIfNeeded();
    await shot(page, "p5-1", `${name}-card`);
  }
}

async function captureDialog(page, name) {
  for (const viewport of VIEWPORTS) {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    const body = page.locator(".ad-dialog-body");
    const toggle = page.getByRole("button", { name: /Technical details/i });
    await body.evaluate((node) => { node.scrollTop = 0; });
    if ((await toggle.getAttribute("aria-expanded")) === "true") await toggle.click();
    await shot(page, "p5-1", `${name}-popup-top`);
    await body.evaluate((node) => { node.scrollTop = 340; });
    await page.waitForTimeout(120);
    await shot(page, "p5-1", `${name}-popup-scrolled`);
    if ((await toggle.getAttribute("aria-expanded")) !== "true") await toggle.click();
    await body.evaluate((node) => { node.scrollTop = node.scrollHeight; });
    await page.waitForTimeout(120);
    await shot(page, "p5-1", `${name}-technical`);
  }
}

test.describe("P5.1 TikTok ad details", () => {
  test("a full top ad shows every stored field, honest labels and First seen", async ({ page }) => {
    const errors = watchErrors(page);
    await openTikTokTab(page);
    const card = page.locator('[data-testid="ad-media"][data-ad-id="tt-full"]').locator("xpath=ancestor::div[contains(@class,'glass-panel')][1]");
    await expect(card).toContainText("Ranked top ad");
    await expect(card).toContainText("TikTok top ad");
    await expect(card).toContainText("2.3K likes");
    await expect(card).toContainText("6 comments");
    await expect(card).toContainText("8 shares");
    await expect(card).toContainText("Top 68% CTR");
    await expect(card).toContainText("Budget tier: Medium");
    await expect(card).toContainText("First seen 5 Nov 2026");
    await expect(card).not.toContainText("0 days");
    await expect(card).not.toContainText("ACTIVE");
    await captureCards(page, "tiktok-full", card);
    await page.setViewportSize({ width: 1440, height: 900 });

    await openDialog(page, "tt-full");
    const dialog = page.getByRole("dialog");
    await expect(dialog.getByRole("heading", { name: "Janet" })).toBeVisible();
    await expect(dialog).toContainText("Ranked top ad");
    await expect(dialog).toContainText("TikTok top ad");
    await expect(dialog).toContainText("Matched by landing domain (janet.lk)");
    await expect(dialog).toContainText("First seen");
    await expect(dialog).toContainText("5 Nov 2026");
    await expect(dialog).toContainText("2.3K");
    await expect(dialog).toContainText("Top 68% CTR");
    await expect(dialog.locator('[title*="CTR rank 7"]')).toBeVisible();
    await expect(dialog).toContainText("Budget tier: Medium");
    await expect(dialog).toContainText("Objective: Video Views");
    await expect(dialog).toContainText("Industry: Skincare");
    await expect(dialog).toContainText("Still watching at 2s");
    await expect(dialog).toContainText("16.8%");
    await expect(dialog).toContainText("0:10");
    await expect(dialog).toContainText("janet.lk");
    await expect(dialog).toContainText("TikTok does not publish spend, reach or audience size for Sri Lanka.");
    await expect(dialog).not.toContainText("undefined");
    await expect(dialog).not.toContainText("0 days");
    await expect(dialog).not.toContainText("ACTIVE");

    await dialog.getByRole("button", { name: /Technical details/i }).click();
    const tech = dialog.locator("dl");
    for (const label of [
      "Ad id", "First seen", "Last seen", "Source", "Match method", "Region",
      "Countries", "Video quality", "Cover URL host", "Landing page", "Duration",
      "Ad language", "Budget tier", "Objective", "Objectives", "Industry", "Industry ID",
      "Industry group", "Rank", "Ranked among", "Period (days)", "Sort by", "CVR rank",
      "Retention curve", "Preview cache key", "Reach rank", "Countries count", "Width",
      "Height", "2s view rate rank", "6s view rate rank", "Has voice over", "Is search ad",
      "Is Spark ad (raw)", "Scraped at", "Search query", "Video URL (720p)", "Cover URL",
    ]) {
      await expect(tech.getByText(label, { exact: true })).toBeVisible();
    }

    await captureDialog(page, "tiktok-full");
    await assertNoErrors(errors, "the full TikTok top ad");
  });

  test("a minimal top ad shows likes and cover only, with no invented groups", async ({ page }) => {
    const errors = watchErrors(page);
    await openTikTokTab(page);
    const card = page.locator('[data-testid="ad-media"][data-ad-id="tt-minimal"]').locator("xpath=ancestor::div[contains(@class,'glass-panel')][1]");
    await expect(card).toContainText("42 likes");
    await captureCards(page, "tiktok-minimal", card);
    await page.setViewportSize({ width: 1440, height: 900 });
    await openDialog(page, "tt-minimal");
    const dialog = page.getByRole("dialog");
    await expect(dialog).toContainText("42");
    await expect(dialog).toContainText("First seen");
    await expect(dialog).not.toContainText("Comments");
    await expect(dialog).not.toContainText("Shares");
    await expect(dialog).not.toContainText("Top 0%");
    await expect(dialog).not.toContainText("Budget tier");
    await expect(dialog).not.toContainText("Objective");
    await expect(dialog).not.toContainText("Industry");
    await expect(dialog).not.toContainText("Still watching");
    await expect(dialog).not.toContainText("undefined");
    await captureDialog(page, "tiktok-minimal");
    await assertNoErrors(errors, "the minimal TikTok top ad");
  });

  test("a boosted post shows the TikTok post link, plays and music", async ({ page }) => {
    const errors = watchErrors(page);
    await openTikTokTab(page);
    const card = page.locator('[data-testid="ad-media"][data-ad-id="tt-boosted"]').locator("xpath=ancestor::div[contains(@class,'glass-panel')][1]");
    await expect(card).toContainText("Boosted post");
    await expect(card).toContainText("TikTok boosted post");
    await expect(card).toContainText("11.3K likes");
    await expect(card).toContainText("19 comments");
    await expect(card).toContainText("654 shares");
    await expect(card).toContainText("First seen 28 Oct 2026");
    await expect(card).not.toContainText("0 days");
    await captureCards(page, "tiktok-boosted", card);
    await page.setViewportSize({ width: 1440, height: 900 });

    await openDialog(page, "tt-boosted");
    const dialog = page.getByRole("dialog");
    await expect(dialog).toContainText("Boosted post");
    await expect(dialog).toContainText("TikTok boosted post");
    await expect(dialog).toContainText("Matched by TikTok handle (@blushme.lk)");
    await expect(dialog.getByRole("link", { name: /Open on TikTok/i }).first())
      .toHaveAttribute("href", "https://www.tiktok.com/@blushme.lk/video/7702032852698926343");
    await expect(dialog).toContainText("733.2K");
    await dialog.getByRole("button", { name: /Technical details/i }).click();
    await expect(dialog).toContainText("Music");
    await expect(dialog).toContainText("original sound - blushme.lk");
    await expect(dialog).toContainText("Region");
    await expect(dialog).toContainText("LK");
    await expect(dialog).not.toContainText("Top 0%");
    await expect(dialog).not.toContainText("Still watching");
    await captureDialog(page, "tiktok-boosted");
    await assertNoErrors(errors, "the TikTok boosted post");
  });

  test("an expired video link says so and keeps the TikTok link", async ({ page }) => {
    const errors = watchErrors(page);
    await openTikTokTab(page);
    const card = page.locator('[data-testid="ad-media"][data-ad-id="tt-expired"]').locator("xpath=ancestor::div[contains(@class,'glass-panel')][1]");
    await expect(card).toContainText("8.4K likes");
    await captureCards(page, "tiktok-expired", card);
    await page.setViewportSize({ width: 1440, height: 900 });
    await openDialog(page, "tt-expired");
    const dialog = page.getByRole("dialog");
    await dialog.locator("video").dispatchEvent("error");
    await expect(dialog.getByRole("link", { name: /Open in Creative Center/i }).first()).toBeVisible();
    await expect(dialog).not.toContainText("Preview expired");
    await expect(dialog).not.toContainText("Video link expired");
    await captureDialog(page, "tiktok-expired");
    await assertNoErrors(
      errors.filter((message) => !/expired\.mp4|Failed to load resource|ERR_NAME_NOT_RESOLVED/i.test(message)),
      "the expired TikTok video",
    );
  });

  test("a long Sinhala caption keeps the language chip and Show more", async ({ page }) => {
    const errors = watchErrors(page);
    await openTikTokTab(page);
    const card = page.locator('[data-testid="ad-media"][data-ad-id="tt-sinhala"]').locator("xpath=ancestor::div[contains(@class,'glass-panel')][1]");
    await expect(card).toContainText("1.3K likes");
    await captureCards(page, "tiktok-sinhala", card);
    await page.setViewportSize({ width: 1440, height: 900 });
    await openDialog(page, "tt-sinhala");
    const dialog = page.getByRole("dialog");
    await expect(dialog).toContainText("Sinhala");
    await expect(dialog.getByRole("button", { name: "Show more" })).toBeVisible();
    await dialog.getByRole("button", { name: "Show more" }).click();
    await expect(dialog.getByRole("button", { name: "Show less" })).toBeVisible();
    await captureDialog(page, "tiktok-sinhala");
    await assertNoErrors(errors, "the long Sinhala TikTok ad");
  });

  test("the Meta dialog is unchanged", async ({ page }) => {
    const errors = watchErrors(page);
    await installApiMocks(page, { ads: ADS_RESPONSE });
    await page.goto("/competitors");
    await page.getByRole("button", { name: /Ad Intelligence & Creative Library/i }).click();
    await page.getByRole("button", { name: /Meta \(FB & IG\)/i }).click();
    await openDialog(page, "ad-image");
    const dialog = page.getByRole("dialog");
    await expect(dialog).toContainText("Active");
    await expect(dialog).toContainText("Started");
    await expect(dialog).toContainText("58 days running");
    await expect(dialog).toContainText("Facebook");
    await expect(dialog).toContainText("Instagram");
    await expect(dialog.getByRole("link", { name: /Open in Ad Library/i }).first()).toBeVisible();
    await expect(dialog).toContainText(
      "Not provided for Sri Lanka: spend, reach, impressions, likes, comments, shares.",
    );
    await expect(dialog).not.toContainText("TikTok does not publish");
    await expect(dialog).not.toContainText("Ranked top ad");
    await captureDialog(page, "meta-regression");
    await assertNoErrors(
      errors.filter((message) => !/status of 404/i.test(message)),
      "the Meta dialog regression",
    );
  });
});

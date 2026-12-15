/**
 * P8 — Google Search / Display / YouTube ads (rule 15).
 *
 * Text (no media area), display image, YouTube video and a no-media ad, the Google
 * source filter, the shared popup/technical details and the check-result line.
 */
import { test, expect } from "@playwright/test";
import { installApiMocks, watchErrors, assertNoErrors } from "./support/mockApi.mjs";
import { GOOGLE_ADS, GOOGLE_ADS_RESPONSE } from "./support/fixtures.mjs";
import { VIEWPORTS, shot } from "./support/shots.mjs";

async function openGoogle(page) {
  await installApiMocks(page, { ads: GOOGLE_ADS_RESPONSE });
  await page.route(/\/api\/competitors\/ads\/[^?/]+$/, (route) => {
    const raw = GOOGLE_ADS[0].google?.raw || {};
    return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ad: { ...GOOGLE_ADS[0], raw_json: raw } }) });
  });
  await page.goto("/competitors");
  await page.getByRole("button", { name: /Ad Intelligence & Creative Library/i }).click();
  await page.getByRole("button", { name: /Google & YouTube ads/i }).click();
  await expect(page.getByText("Google Search ad").first()).toBeVisible();
}

function cardFor(page, text) {
  return page.locator("[data-ad-rail-card]").filter({ hasText: text }).first();
}

async function captureCards(page, name, card) {
  for (const viewport of VIEWPORTS) {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await card.scrollIntoViewIfNeeded();
    await shot(page, "p8", name);
  }
}

async function captureDialog(page, name, technical = false) {
  for (const viewport of VIEWPORTS) {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    const body = page.locator(".ad-dialog-body");
    await body.evaluate((node) => { node.scrollTop = 0; });
    await shot(page, "p8", `${name}-popup-top`);
    await body.evaluate((node) => { node.scrollTop = 360; });
    await page.waitForTimeout(120);
    await shot(page, "p8", `${name}-popup-scrolled`);
    if (technical) {
      const toggle = page.getByRole("button", { name: /Technical details/i });
      if ((await toggle.getAttribute("aria-expanded")) !== "true") await toggle.click();
      await body.evaluate((node) => { node.scrollTop = node.scrollHeight; });
      await page.waitForTimeout(120);
      await shot(page, "p8", `${name}-technical`);
    }
  }
}

async function openDetails(page, text) {
  const card = cardFor(page, text);
  await card.getByRole("button", { name: "Details", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  return dialog;
}

test.describe("P8 Google ads", () => {
  test("a text ad is a designed text card and a complete popup", async ({ page }) => {
    const errors = watchErrors(page);
    await openGoogle(page);
    const card = cardFor(page, "Hydrating skincare for every skin type");
    await expect(card.getByTestId("google-text-ad")).toBeVisible();
    await expect(card).toContainText("Google Search ad");
    await expect(card).toContainText("Last shown 9 Nov 2026");
    await expect(card).toContainText("Hydrating skincare for every skin type");
    await captureCards(page, "p8-google-text-card", card);

    await page.setViewportSize({ width: 1440, height: 900 });
    const dialog = await openDetails(page, "Hydrating skincare for every skin type");
    await expect(dialog.getByRole("heading", { name: "Janet" })).toBeVisible();
    await expect(dialog).toContainText("Google Search ad");
    await expect(dialog).toContainText("Last shown 9 Nov 2026");
    await expect(dialog).toContainText("Hydrating skincare for every skin type");
    await expect(dialog).toContainText("Shop the Janet range today");
    await expect(dialog).toContainText("janet.lk");
    await expect(dialog).toContainText("Google does not publish spend or impressions for Sri Lanka.");
    await expect(dialog.getByRole("link", { name: /Open in Ads Transparency Center/i }).first()).toBeVisible();
    await expect(dialog).not.toContainText("ACTIVE");
    await expect(dialog).not.toContainText("Preview expired");
    await dialog.getByRole("button", { name: /Technical details/i }).click();
    for (const label of [
      "Advertiser id", "Headline", "Description", "Landing page", "Variations",
      "Match method", "Transparency Center", "Verified advertiser",
    ]) {
      await expect(dialog.locator("dl").getByText(label, { exact: true })).toBeVisible();
    }
    await expect(page.getByTestId("google-tile-advertiser")).toContainText("Janet");
    await expect(page.getByTestId("google-tile-placement")).toContainText("Format");
    await expect(page.getByTestId("google-tile-landing")).toContainText("janet.lk");
    await expect(dialog.locator("dl").getByText(/impression/i)).toHaveCount(0);
    await captureDialog(page, "p8-google-text", true);
    await assertNoErrors(errors, "the Google text ad");
  });

  test("P19 the card opens the Transparency URL, keeps the landing domain secondary and shows the facts", async ({ page }) => {
    const errors = watchErrors(page);
    await openGoogle(page);
    await page.setViewportSize({ width: 1366, height: 900 });
    const card = cardFor(page, "Hydrating skincare for every skin type");
    const facts = card.getByTestId("google-ad-facts");
    await expect(facts).toContainText("First shown");
    await expect(facts).toContainText("1 Jan 2026");
    await expect(facts).toContainText("Last shown");
    await expect(facts).toContainText("9 Nov 2026");
    await expect(facts).toContainText("Days shown");
    await expect(facts).toContainText("312");
    await expect(facts).toContainText("Google Search ad");
    await expect(facts).toContainText("Janet");
    const landing = card.getByTestId("google-landing-link");
    await expect(landing).toHaveAttribute("href", "https://janet.lk/skincare");
    await expect(landing).toContainText("janet.lk");

    await page.evaluate(() => {
      window.__p19Opened = [];
      window.open = (url) => { window.__p19Opened.push(url); return null; };
    });
    await card.getByTestId("google-text-ad").click({ position: { x: 20, y: 20 } });
    const opened = await page.evaluate(() => window.__p19Opened);
    expect(opened[0]).toContain("adstransparency.google.com");
    await assertNoErrors(errors, "the Google card link");
  });

  test("a display image ad uses the creative image", async ({ page }) => {
    const errors = watchErrors(page);
    await openGoogle(page);
    const card = cardFor(page, "Moonlight Lilies Festive range");
    await expect(card).toContainText("Google Display ad");
    await expect(card.locator("img")).toHaveCount(1);
    await captureCards(page, "p8-google-display-card", card);

    await page.setViewportSize({ width: 1440, height: 900 });
    const dialog = await openDetails(page, "Moonlight Lilies Festive range");
    await expect(dialog).toContainText("Google Display ad");
    await expect(dialog).toContainText("Moonlight Lilies Festive range");
    await expect(dialog).toContainText("15 surprises inside");
    await expect(dialog).toContainText("spaceylon.com");
    await captureDialog(page, "p8-google-display");
    await assertNoErrors(errors, "the Google display ad");
  });

  test("a YouTube video ad opens the YouTube video", async ({ page }) => {
    const errors = watchErrors(page);
    await openGoogle(page);
    const card = cardFor(page, "Visit Our Store for Premium Ayurveda");
    await expect(card).toContainText("YouTube ad");
    await expect(card.locator("img")).toHaveCount(1);
    await captureCards(page, "p8-google-youtube-card", card);

    await page.setViewportSize({ width: 1440, height: 900 });
    const dialog = await openDetails(page, "Visit Our Store for Premium Ayurveda");
    await expect(dialog).toContainText("YouTube ad");
    await expect(dialog.getByRole("link", { name: /Open the video in a new tab/i }).first())
      .toHaveAttribute("href", "https://www.youtube.com/watch?v=8fU7PxWSE3I");
    await expect(dialog).toContainText("Open in Ads Transparency Center");
    await captureDialog(page, "p8-google-youtube");
    await assertNoErrors(errors, "the Google YouTube ad");
  });

  test("a no-media ad shows the designed text card, never Preview expired", async ({ page }) => {
    const errors = watchErrors(page);
    await openGoogle(page);
    const card = cardFor(page, "No media captured");
    await expect(card).toContainText("No preview captured");
    await expect(card).not.toContainText("Preview expired");
    await captureCards(page, "p8-google-no-media-card", card);

    await page.setViewportSize({ width: 1440, height: 900 });
    const dialog = await openDetails(page, "No media captured");
    await expect(dialog).toContainText("No media captured");
    await expect(dialog).toContainText("A designed text card only");
    await expect(dialog).not.toContainText("Preview expired");
    await captureDialog(page, "p8-google-no-media");
    await assertNoErrors(errors, "the Google no-media ad");
  });

  test("the Google source filter and All Ad Networks both work", async ({ page }) => {
    const errors = watchErrors(page);
    await openGoogle(page);
    await page.getByRole("button", { name: /All Ad Networks/i }).click();
    await expect(page.getByText("Google Search ad").first()).toBeVisible();
    await expect(page.getByText("Google Display ad").first()).toBeVisible();
    await expect(page.getByText("YouTube ad").first()).toBeVisible();
    await page.getByRole("button", { name: /Google & YouTube ads/i }).click();
    await expect(page.getByText("Google Search ad").first()).toBeVisible();
    for (const viewport of VIEWPORTS) {
      await page.setViewportSize({ width: viewport.width, height: viewport.height });
      await shot(page, "p8", "p8-google-source-filter");
    }
    await assertNoErrors(errors, "the Google source filter");
  });

  test("the check result shows the Google source line", async ({ page }) => {
    await installApiMocks(page, { ads: GOOGLE_ADS_RESPONSE });
    await page.route(/\/api\/competitors\/check\/[^/?]+/, (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          run: {
            id: "run-1",
            status: "completed",
            cost_usd: 0.31,
            per_competitor_results: [{
              name: "Janet",
              ads_kept: 1,
              google_ads: {
                lines: ["Google ads: 16 competitors searched, 8 with ads, spend $0.0123"],
              },
            }],
          },
          reportId: null,
        }),
      }),
    );
    await page.goto("/competitors");
    await page.getByRole("button", { name: /Ad Intelligence & Creative Library/i }).click();
    await page.getByRole("button", { name: /Check progress/i }).click();
    await page.getByRole("button", { name: /^Start check$/i }).click();
    // The finished check is a summary card; the per-source lines are under View details.
    await expect(page.getByTestId("check-message")).toBeVisible({ timeout: 15_000 });
    await page.getByTestId("check-details-toggle").click();
    await expect(
      page.getByText(/Google ads: 16 competitors searched, 8 with ads, spend \$0\.0123/),
    ).toBeVisible({ timeout: 15_000 });
    for (const viewport of VIEWPORTS) {
      await page.setViewportSize({ width: viewport.width, height: viewport.height });
      await shot(page, "p8", "p8-google-check-status");
    }
  });
});

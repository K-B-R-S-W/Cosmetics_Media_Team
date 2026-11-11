/**
 * P29 — dialog loads the full row on open; loading/error only in Technical details.
 */
import { test, expect } from "@playwright/test";

const ORGANIC = {
  status: "STANDBY", postsIngested: 1, platformCounts: { instagram: 1 }, platformRows: { instagram: 1 },
  youtube: { rows: 0, token: false, dataApiKey: false }, schedule: { weekday: "sunday", hour: 3, text: "" },
  scan: { runId: null, status: null, results: [] }, total: 1, offset: 0, limit: 50, sort: "newest",
  ownBrands: ["Cosmetics.lk"],
  posts: [{ id: "p1", competitor: "Cosmetics.lk", platform: "instagram", url: "https://instagram.com/p/1", date: "2026-11-10", contentType: "product", productCategory: "skincare", mediaType: "reel", views: 10, likes: 2, caption: "Our post", isOwn: true }],
};

const GOOGLE = {
  id: "g1", competitor: "Cosmetics.lk", platform: "google", isOwn: true, source: "google_ads",
  adText: "Hydrating skincare", headline: "Hydrating skincare for every skin type",
  description: "Shop the range.", advertiserName: "COSMETICS.LK (PRIVATE) LIMITED",
  firstShown: "2026-10-29", lastShown: "2026-11-10", isActive: true, surface: "search", regions: ["LK"],
  adDetailUrl: "https://adstransparency.google.com/advertiser/1?creative=g1",
  landingUrl: "https://cosmetics.lk/shop", imageUrls: [], youtubeVideoId: null,
  preview: { kind: "none", posterUrl: null, imageUrls: [], videoUrls: [] },
  details: { groups: [] },
  google: { raw: { adUrl: "https://adstransparency.google.com/advertiser/1?creative=g1", landingDomain: "cosmetics.lk", daysShown: 13 } },
};

const META = {
  id: "m1", competitor: "Cosmetics.lk", platform: "meta", isOwn: true, source: "meta",
  adText: "Our brand ad", headline: "Our brand ad", isActive: true, startDate: "2026-11-01", endDate: null,
  preview: { kind: "image", posterUrl: `data:image/svg+xml;utf8,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="400" height="400"><rect width="400" height="400" fill="#334155"/></svg>')}`, imageUrls: [], videoUrls: [] },
  details: { groups: [] }, imageUrls: [],
};

const ADS = {
  counts: { active: 2, inactive: 0, total: 2 }, totalAds: 2, platforms: ["google", "meta"],
  statusAsOf: "2026-11-10T00:00:00Z", ownBrands: ["Cosmetics.lk"], ads: [META, GOOGLE], competitorCounts: [],
};

async function mount(page, { delay = 0, failOnce = false } = {}) {
  await page.route(/\/api\/competitors(\?.*)?$/, (route) => {
    if (route.request().method() !== "GET") return route.fulfill({ status: 200, body: "{}" });
    return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(ORGANIC) });
  });
  await page.route(/\/api\/competitors\/ads\?.*$/, (route) => {
    const url = new URL(route.request().url());
    if (url.searchParams.get("countsOnly") === "1") {
      return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ countsOnly: true, ...ADS, ads: [] }) });
    }
    return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(ADS) });
  });
  let failures = failOnce ? 1 : 0;
  await page.route(/\/api\/competitors\/ads\/[^?/]+$/, async (route) => {
    if (failures > 0) { failures -= 1; return route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ error: "Details unavailable" }) }); }
    if (delay) await new Promise((resolve) => setTimeout(resolve, delay));
    return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ad: { ...GOOGLE, raw_json: GOOGLE.google.raw } }) });
  });
  await page.goto("/competitors");
}

test.describe("P29", () => {
  test("the picker marks our brand and the rail screenshot", async ({ page }) => {
    await mount(page);
    await expect(page.getByTestId("organic-card").first()).toBeVisible();
    await page.getByRole("button", { name: /Competitors:/i }).click();
    await expect(page.getByTestId("picker-own-badge").first()).toBeVisible();
    for (const viewport of [{ width: 1366, height: 950 }, { width: 390, height: 844 }]) {
      await page.setViewportSize(viewport);
      await page.getByTestId("picker-own-badge").first().scrollIntoViewIfNeeded();
      await page.waitForTimeout(80);
      await page.screenshot({ path: `test-results/screens/p29/picker-${viewport.width}x${viewport.height}.png`, animations: "disabled" });
    }
    await page.keyboard.press("Escape");

    await page.getByTestId("tab-ads").click();
    await expect(page.getByTestId("own-ad-chip").first()).toBeVisible();
    for (const viewport of [{ width: 1366, height: 950 }, { width: 390, height: 844 }]) {
      await page.setViewportSize(viewport);
      await page.locator("[data-ad-rail-card]").first().scrollIntoViewIfNeeded();
      await page.waitForTimeout(80);
      const gaps = await page.locator("[data-ad-rail-card]").evaluateAll((nodes) => nodes.map((node) => {
        const rect = node.getBoundingClientRect();
        const children = [...node.querySelectorAll("*")].map((child) => child.getBoundingClientRect().bottom);
        const content = Math.max(rect.top, ...children) - rect.top;
        return Math.round(rect.height - content);
      }));
      for (const gap of gaps) expect(gap).toBeLessThanOrEqual(24);
      await page.screenshot({ path: `test-results/screens/p29/ad-rail-${viewport.width}x${viewport.height}.png`, animations: "disabled" });
    }
  });

  test("the Google dialog sections never overlap at 1366, 1918 and 390", async ({ page }) => {
    await mount(page);
    await page.getByTestId("tab-ads").click();
    const card = page.locator("[data-ad-rail-card]").filter({ hasText: "Hydrating skincare for every skin type" }).first(); 
    await card.scrollIntoViewIfNeeded();
    await page.screenshot({ path: "test-results/screens/p29/google-card-1366x900.png", animations: "disabled" });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.screenshot({ path: "test-results/screens/p29/google-card-390x844.png", animations: "disabled" });
    await page.setViewportSize({ width: 1366, height: 900 });
    await card.getByRole("button", { name: /Details/i }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toContainText("Google Search ad");
    await expect(page.getByTestId("google-timeline")).toBeVisible();
    await expect(page.getByTestId("google-info-tiles")).toBeVisible();
    await expect(page.getByTestId("google-tile-advertiser")).toBeVisible();
    await expect(page.getByTestId("google-tile-placement")).toBeVisible();
    await expect(page.getByTestId("google-tile-landing")).toBeVisible();
    const order = await page.locator('[data-testid^="google-tile-"]').evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-testid")));
    expect(order).toEqual(["google-tile-advertiser", "google-tile-placement", "google-tile-landing"]);

    for (const viewport of [{ width: 1366, height: 950 }, { width: 1918, height: 1080 }, { width: 390, height: 844 }]) {
      await page.setViewportSize(viewport);
      await page.waitForTimeout(120);
      const boxes = await page.locator('[data-testid="google-timeline"],[data-testid="google-tile-advertiser"],[data-testid="google-tile-placement"],[data-testid="google-tile-landing"]').evaluateAll((nodes) => nodes.map((node) => {
        const rect = node.getBoundingClientRect();
        return { top: rect.top, bottom: rect.bottom, left: rect.left, right: rect.right };
      }));
      for (let i = 0; i < boxes.length; i += 1) {
        for (let j = i + 1; j < boxes.length; j += 1) {
          const a = boxes[i]; const b = boxes[j];
          const overlap = !(a.bottom <= b.top || b.bottom <= a.top || a.right <= b.left || b.right <= a.left);
          expect(overlap).toBe(false);
        }
      }
      if (viewport.width === 390) {
        const tiles = await page.locator('[data-testid^="google-tile-"]').evaluateAll((nodes) => nodes.map((node) => {
          const rect = node.getBoundingClientRect();
          return { left: Math.round(rect.left), top: Math.round(rect.top) };
        }));
        expect(new Set(tiles.map((tile) => tile.left)).size).toBe(1);
        expect(tiles[0].top).toBeLessThan(tiles[1].top);
        expect(tiles[1].top).toBeLessThan(tiles[2].top);
      }
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(overflow).toBeLessThanOrEqual(1);
      await page.screenshot({ path: `test-results/screens/p29/dialog-${viewport.width}x${viewport.height}.png`, animations: "disabled" });
    }
  });

  test("details load on open, only the technical section shows loading", async ({ page }) => {
    await mount(page, { delay: 900 });
    await page.getByTestId("tab-ads").click();
    const card = page.locator("[data-ad-rail-card]").filter({ hasText: "Hydrating skincare for every skin type" }).first();
    await card.getByRole("button", { name: /Details/i }).click();
    await expect(page.getByRole("dialog")).toContainText("Google Search ad");
    await page.getByRole("button", { name: /Technical details/i }).click();
    await expect(page.getByTestId("tech-loading")).toBeVisible();
    await page.screenshot({ path: "test-results/screens/p29/dialog-loading-1366x900.png", animations: "disabled" });
    await expect(page.getByTestId("tech-loading")).toHaveCount(0, { timeout: 6000 });
    await expect(page.locator('[data-testid="google-timeline"]').first()).toBeVisible();
    await page.screenshot({ path: "test-results/screens/p29/dialog-loaded-1366x900.png", animations: "disabled" });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.screenshot({ path: "test-results/screens/p29/dialog-loaded-390x844.png", animations: "disabled" });
  });

  test("a failed details request shows Retry and recovers", async ({ page }) => {
    await mount(page, { failOnce: true });
    await page.getByTestId("tab-ads").click();
    const card = page.locator("[data-ad-rail-card]").filter({ hasText: "Hydrating skincare for every skin type" }).first();
    await card.getByRole("button", { name: /Details/i }).click();
    await page.getByRole("button", { name: /Technical details/i }).click();
    await expect(page.getByTestId("tech-error")).toContainText("Details unavailable");
    await page.screenshot({ path: "test-results/screens/p29/dialog-error-1366x900.png", animations: "disabled" });
    await page.getByTestId("tech-error").getByRole("button", { name: "Retry" }).click();
    await expect(page.getByTestId("tech-error")).toHaveCount(0, { timeout: 6000 });
    await expect(page.locator('[data-testid="google-timeline"]').first()).toBeVisible();
  });});

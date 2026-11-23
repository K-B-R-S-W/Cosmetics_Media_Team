/**
 * P25 — first-load skeleton, Our brand chip/filter, uncropped tile and Google dialog.
 */
import { test, expect } from "@playwright/test";
import { makePng } from "./support/mockApi.mjs";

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
  description: "Shop the range.", advertiserName: "Cosmetics.lk", firstShown: "2025-12-01",
  lastShown: "2026-11-10", isActive: true, surface: "search", regions: ["LK"],
  adDetailUrl: "https://adstransparency.google.com/advertiser/1?creative=g1",
  landingUrl: "https://cosmetics.lk/shop", imageUrls: [], youtubeVideoId: null,
  preview: { kind: "none", posterUrl: null, imageUrls: [], videoUrls: [] },
  details: { groups: [] },
  google: { raw: { adUrl: "https://adstransparency.google.com/advertiser/1?creative=g1", landingDomain: "cosmetics.lk", daysShown: 345 } },
};

const META = {
  id: "m1", competitor: "Cosmetics.lk", platform: "meta", isOwn: true, source: "meta",
  adText: "Our brand ad", headline: "Our brand ad", isActive: true, startDate: "2026-11-01", endDate: null,
  // RUN 11: AdMediaTile only accepts http(s) or root-relative candidates
  // (AdMediaTile.jsx:29-30) and adPreview() filters through isHttp(), so the raw Meta
  // snapshot carries an absolute URL. The suite's own PNG route serves a real 400x400
  // file for it.
  preview: { kind: "image", posterUrl: "https://e2e-assets.test/square-400.png", imageUrls: [], videoUrls: [] },
  raw_json: {
    snapshot: {
      // urlsFrom() in src/lib/adDetails.js reads item.url (or originalImageUrl).
      images: [{ url: "https://e2e-assets.test/square-400.png" }],
    },
  },
  details: { groups: [] }, imageUrls: [],
};

const ADS = {
  counts: { active: 2, inactive: 0, total: 2 }, totalAds: 2, platforms: ["google", "meta"],
  statusAsOf: "2026-11-10T00:00:00Z", ownBrands: ["Cosmetics.lk"], ads: [META, GOOGLE],
  competitorCounts: [],
};

async function mount(page, { delay = 0, organic = ORGANIC } = {}) {
  // RUN 11: serve the fixture creative as a real 400x400 PNG so the tile renders an
  // <img> with a genuine natural size (the square-containment test measures it).
  // makePng is the suite's own generator, not a hand-copied base64 string.
  const square = makePng(400, [51, 65, 85]);
  await page.route("**/e2e-assets/**", (route) => route.fulfill({
    status: 200, contentType: "image/png", body: square,
  }));
  // The same PNG for the absolute creative URL adPreview() produces.
  await page.route("https://e2e-assets.test/**", (route) => route.fulfill({
    status: 200, contentType: "image/png", body: square,
  }));
  await page.route(/\/api\/competitors(\?.*)?$/, (route) => {
    if (route.request().method() !== "GET") return route.fulfill({ status: 200, body: "{}" });
    const scope = new URL(route.request().url()).searchParams.get("scope") || "all";
    const posts = scope === "competitors" ? [] : organic.posts;
    return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ...organic, scope, posts, total: posts.length }) });
  });
  await page.route(/\/api\/competitors\/ads\?.*$/, async (route) => {
    const url = new URL(route.request().url());
    if (url.searchParams.get("countsOnly") === "1") {
      return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ countsOnly: true, ...ADS, ads: [] }) });
    }
    if (delay) await new Promise((resolve) => setTimeout(resolve, delay));
    return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(ADS) });
  });
  await page.goto("/competitors");
}

test.describe("P25 own brand and ad UI", () => {
  test("the ads tab shows only the skeleton while the first load is pending", async ({ page }) => {
    await mount(page, { delay: 1800 });
    await page.getByTestId("tab-ads").click();
    await expect(page.getByTestId("ads-loading")).toBeVisible();
    await expect(page.getByTestId("ad-empty-title")).toHaveCount(0);
    await expect(page.getByText("None yet")).toHaveCount(0);
    await page.setViewportSize({ width: 1366, height: 900 });
    await page.screenshot({ path: "test-results/screens/p25/ads-loading-1366x900.png", animations: "disabled" });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.getByTestId("ads-loading").scrollIntoViewIfNeeded();
    await page.screenshot({ path: "test-results/screens/p25/ads-loading-390x844.png", animations: "disabled", fullPage: false });
    await page.setViewportSize({ width: 1280, height: 800 });
    await expect(page.getByTestId("own-ad-chip").first()).toBeVisible({ timeout: 8000 });
    await expect(page.getByTestId("ad-empty-title")).toHaveCount(0);
  });

  test("our brand is chipped and the Ours filter isolates it", async ({ page }) => {
    await mount(page);
    await expect(page.getByTestId("organic-card").first()).toBeVisible();
    await expect(page.getByTestId("own-brand-chip").first()).toBeVisible();
    await page.getByTestId("brand-scope-own").click();
    await expect(page.getByTestId("organic-card")).toHaveCount(1);
    await page.getByTestId("brand-scope-competitors").click();
    await expect(page.getByTestId("organic-card")).toHaveCount(0);
    await page.getByTestId("brand-scope-all").click();
    await page.getByTestId("tab-ads").click();
    await expect(page.getByTestId("own-ad-chip").first()).toBeVisible();
    await page.getByTestId("brand-scope-own").click();
    await expect(page.getByTestId("ads-error")).toHaveCount(0);
    await page.setViewportSize({ width: 1366, height: 950 });
    await page.screenshot({ path: "test-results/screens/p25/ads-own-1366x950.png", animations: "disabled" });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.getByTestId("own-ad-chip").first().scrollIntoViewIfNeeded();
    await page.screenshot({ path: "test-results/screens/p25/ads-own-390x844.png", animations: "disabled" });
  });

  test("a square creative is contained, not cropped", async ({ page }) => {
    await mount(page);
    await page.getByTestId("tab-ads").click();
    await expect(page.getByTestId("own-ad-chip").first()).toBeVisible();
    // RUN 11: the tile swaps the poster in after onLoad(), so wait for the image the
    // component actually renders rather than querying immediately.
    const img = page.getByTestId("ad-media-image").first();
    await expect(img).toBeVisible();
    await expect(img).toHaveCSS("object-fit", "contain");
    const box = await img.evaluate((node) => ({
      ratio: node.naturalWidth / node.naturalHeight,
      rendered: node.getBoundingClientRect(),
    }));
    expect(box.ratio).toBeCloseTo(1, 1);
    if (box.rendered.width > 0) {
      const renderedRatio = box.rendered.width / box.rendered.height;
      expect(renderedRatio).toBeGreaterThanOrEqual(0.75);
      expect(renderedRatio).toBeLessThanOrEqual(1.8);
    }
    await page.setViewportSize({ width: 1366, height: 950 });
    await page.screenshot({ path: "test-results/screens/p25/ads-rail-1366x950.png", animations: "disabled" });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.locator("[data-ad-rail-card]").first().scrollIntoViewIfNeeded();
    await page.screenshot({ path: "test-results/screens/p25/ads-rail-390x844.png", animations: "disabled" });
  });

  test("the Google dialog has the right title, timeline and no overlap", async ({ page }) => {
    await mount(page);
    await page.getByTestId("tab-ads").click();
    const card = page.locator("[data-ad-rail-card]").filter({ hasText: "Hydrating skincare for every skin type" }).first();
    await card.getByRole("button", { name: /Details/i }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toContainText("Google Search ad");
    await expect(dialog).toContainText("Cosmetics.lk");
    await expect(page.getByTestId("google-timeline")).toBeVisible();
    await expect(page.getByTestId("google-info-tiles")).toBeVisible();

    for (const viewport of [{ width: 1366, height: 950 }, { width: 390, height: 844 }]) {
      await page.setViewportSize(viewport);
      await page.waitForTimeout(100);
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
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(overflow).toBeLessThanOrEqual(1);
      await page.screenshot({ path: `test-results/screens/p25/google-dialog-${viewport.width}x${viewport.height}.png`, animations: "disabled" });
    }
  });
});

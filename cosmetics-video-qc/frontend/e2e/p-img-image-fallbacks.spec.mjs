/**
 * P-IMG - a dead CDN link must never leave a broken image box.
 *
 * Post Growth tries the presigned cached poster first, then the live platform URL, then
 * its existing platform chip. An ad card and an organic post card are checked with a dead
 * live URL, so the cache -> live -> placeholder chain is exercised end to end.
 */
import { test, expect } from "@playwright/test";
import { installApiMocks, watchErrors, assertNoErrors } from "./support/mockApi.mjs";
import {
  ADS_RESPONSE,
  ASSET,
  P13_DASHBOARD_RESPONSE,
  POSTS_RESPONSE,
} from "./support/fixtures.mjs";
import { shot } from "./support/shots.mjs";

const json = (body) => ({ status: 200, contentType: "application/json", body: JSON.stringify(body) });

const mover = (postId, competitor, platform, { cached, live }) => ({
  postId,
  competitor,
  platform,
  // The route keeps thumbnailUrl as the best URL for old clients; the two explicit
  // fields are what the new client falls back across.
  thumbnailUrl: cached || live,
  cachedThumbnailUrl: cached || null,
  liveThumbnailUrl: live || null,
  postUrl: `https://www.${platform === "tiktok" ? "tiktok" : "instagram"}.com/p/${postId}`,
  metric: "likes",
  from: 100,
  to: 900,
  absolute: 800,
  percent: 8,
  fromAt: "2026-10-01T00:00:00Z",
  toAt: "2026-10-09T00:00:00Z",
  sparkline: [100, 500, 900],
  checkpoints: { "24h": 500, "72h": null, "7d": 900, "30d": null },
});

const GROWTH = {
  metric: "likes",
  windows: {
    7: [
      mover("growth-cache", "Cache Works", "tiktok", { cached: ASSET.image1, live: ASSET.expired }),
      mover("growth-both-dead", "Both Dead", "instagram", { cached: ASSET.expired, live: ASSET.expired }),
      mover("growth-live", "Live Works", "tiktok", { cached: null, live: ASSET.image2 }),
    ],
    30: [
      mover("growth-cache", "Cache Works", "tiktok", { cached: ASSET.image1, live: ASSET.expired }),
      mover("growth-both-dead", "Both Dead", "instagram", { cached: ASSET.expired, live: ASSET.expired }),
      mover("growth-live", "Live Works", "tiktok", { cached: null, live: ASSET.image2 }),
    ],
  },
  postsWithHistory: 3,
  measuredSince: "2026-10-01T00:00:00Z",
  updatedAt: "2026-11-10T00:00:00Z",
};

async function openGrowth(page) {
  await installApiMocks(page);
  // Last matching route wins, so these must come after installApiMocks.
  await page.route(/\/api\/dashboard\/growth(\?.*)?$/, (route) => route.fulfill(json(GROWTH)));
  await page.route(/\/api\/dashboard(\?.*)?$/, (route) => route.fulfill(json(P13_DASHBOARD_RESPONSE)));
  await page.route(/\/api\/competitors\/posts\/refresh(\?.*)?$/, (route) =>
    route.fulfill(json({ maxItems: 30, maxUsd: 0.25 })));
  await page.goto("/");
  await expect(page.getByTestId("growth-tracker")).toBeVisible();
  await expect(page.getByTestId("growth-row")).toHaveCount(3);
}

const rowFor = (page, name) => page.getByTestId("growth-row").filter({ hasText: name });

async function imageLoaded(locator) {
  return locator.evaluate((image) => Boolean(image.complete && image.naturalWidth > 0));
}

test.describe("P-IMG image fallbacks", () => {
  test("Post Growth uses the cached poster when the live CDN URL 404s", async ({ page }) => {
    const errors = watchErrors(page);
    await openGrowth(page);
    const thumb = rowFor(page, "Cache Works").getByTestId("growth-thumb");
    await expect(thumb).toHaveAttribute("data-media-source", "cache");
    await expect(thumb).toHaveAttribute("src", /e2e-assets\/image-1\.png/);
    expect(await imageLoaded(thumb)).toBe(true);
    await shot(page, "p-img", "growth-cache-first");
    await assertNoErrors(errors.filter((line) => !/404 \(Not Found\)/.test(line)), "the cache-first row");
  });

  test("Post Growth shows the platform chip when the cache and the live URL both fail", async ({ page }) => {
    const errors = watchErrors(page);
    await openGrowth(page);
    const row = rowFor(page, "Both Dead");
    await expect(row.getByTestId("growth-thumb")).toHaveCount(0);
    await expect(row.getByTestId("growth-media-placeholder")).toBeVisible();
    await expect(row.getByTestId("growth-media-placeholder")).toHaveText("IN");
    await expect(row).not.toContainText("Preview expired");
    await shot(page, "p-img", "growth-placeholder");
    await assertNoErrors(errors.filter((line) => !/404 \(Not Found\)/.test(line)), "the placeholder row");
  });

  test("Post Growth uses the live URL when there is no cache key", async ({ page }) => {
    const errors = watchErrors(page);
    await openGrowth(page);
    const thumb = rowFor(page, "Live Works").getByTestId("growth-thumb");
    await expect(thumb).toHaveAttribute("data-media-source", "live");
    await expect(thumb).toHaveAttribute("src", /e2e-assets\/image-2\.png/);
    expect(await imageLoaded(thumb)).toBe(true);
    await assertNoErrors(errors.filter((line) => !/404 \(Not Found\)/.test(line)), "the live-only row");
  });

  test("an ad card falls through a dead live image to the next stored image", async ({ page }) => {
    const errors = watchErrors(page);
    const ads = {
      ...ADS_RESPONSE,
      ads: [
        {
          ...ADS_RESPONSE.ads[0],
          id: "p-img-ad",
          adArchiveId: "p-img-1",
          competitor: "P-IMG Brand",
          adText: "A dead live image with a working second image.",
          preview: {
            kind: "image",
            posterUrl: ASSET.expired,
            imageUrls: [ASSET.expired, ASSET.image1],
            videoUrls: [],
          },
        },
      ],
      totalAds: 1,
      totalStored: 1,
    };
    await installApiMocks(page, { ads });
    await page.goto("/competitors");
    await page.getByRole("button", { name: /Ad Intelligence & Creative Library/i }).click();
    await page.getByRole("button", { name: /All Ad Networks/i }).click();
    const tile = page.locator('[data-ad-id="p-img-ad"]');
    await expect(tile.getByTestId("ad-media-image")).toHaveAttribute("src", /e2e-assets\/image-1\.png/);
    expect(await imageLoaded(tile.getByTestId("ad-media-image"))).toBe(true);
    await shot(page, "p-img", "ad-card-fallback");
    await assertNoErrors(errors.filter((line) => !/404 \(Not Found\)/.test(line)), "the ad card");
  });

  test("an organic post card uses the cached poster when its live URL is dead", async ({ page }) => {
    const errors = watchErrors(page);
    const posts = {
      ...POSTS_RESPONSE,
      posts: [
        {
          id: "p-img-post",
          platform: "tiktok",
          competitor: "P-IMG Brand",
          mediaType: "reel",
          thumbnailUrl: ASSET.expired,
          previewCacheUrl: ASSET.image1,
          mediaUrls: [],
          caption: "Cached poster with a dead live thumbnail.",
          hashtags: [],
          date: "2026-11-08T09:00:00+00:00",
          views: 1000,
          likes: 50,
          comments: 1,
          shares: 0,
          saves: null,
          durationSeconds: 20,
          url: "https://www.tiktok.com/@pimg/video/1",
        },
      ],
      postsIngested: 1,
    };
    await installApiMocks(page, { posts });
    await page.goto("/competitors");
    const tile = page.locator('[data-post-id="p-img-post"]');
    await expect(tile).toHaveAttribute("data-media-source", "cache");
    const image = tile.locator("img");
    await expect(image).toHaveAttribute("src", /e2e-assets\/image-1\.png/);
    expect(await imageLoaded(image)).toBe(true);
    await shot(page, "p-img", "post-card-fallback");
    await assertNoErrors(errors.filter((line) => !/404 \(Not Found\)/.test(line)), "the organic post card");
  });
});

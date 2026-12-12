/** The Details popup shows a "1/2" gallery strip only for a real multi-photo post, never for one video poster. */
import { test, expect } from "@playwright/test";
import { installApiMocks } from "./support/mockApi.mjs";
import { POSTS_RESPONSE, ASSET } from "./support/fixtures.mjs";

const base = POSTS_RESPONSE.posts[0];
const reel = {
  ...base, id: "gallery-reel", competitor: "Reel Brand", platform: "instagram", mediaType: "reel", contentType: "reel",
  // The cached poster and the live thumbnail are the SAME picture at two URLs.
  previewCacheUrl: ASSET.poster, thumbnailUrl: ASSET.image1, mediaUrls: [],
};
const carousel = {
  ...base, id: "gallery-carousel", competitor: "Carousel Brand", platform: "instagram", mediaType: "carousel", contentType: "carousel",
  previewCacheUrl: null, thumbnailUrl: ASSET.image1, mediaUrls: [ASSET.image1, ASSET.image2],
};

for (const viewport of [{ width: 1440, height: 900 }, { width: 820, height: 1000 }, { width: 390, height: 844 }]) {
  test(`video posts show no 1/2 strip, carousels still do at ${viewport.width}px`, async ({ page }) => {
    await page.setViewportSize(viewport);
    const posts = { ...POSTS_RESPONSE, posts: [reel, carousel], postsIngested: 2 };
    await installApiMocks(page, { posts });
    await page.goto("/competitors");
    await page.getByRole("button", { name: /^Organic Feed/i }).click();
    const detailsFor = (name) => page.getByTestId("organic-card").filter({ hasText: name }).getByTestId("post-details-button");
    await expect(detailsFor("Reel Brand")).toBeVisible();

    // The reel: one poster, so no thumbnail strip and no "1 / 2" counter.
    await detailsFor("Reel Brand").click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();
    // (The footer's "1 / 2" is the previous/next POST pager, a different control.)
    await expect(dialog.locator("button[aria-pressed]")).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);

    // The two-photo carousel keeps its gallery strip.
    await detailsFor("Carousel Brand").click();
    await expect(page.getByRole("dialog").locator("button[aria-pressed]")).toHaveCount(2);
    await page.screenshot({ path: `test-results/screens/gallery/carousel-${viewport.width}.png`, animations: "disabled" });
  });
}

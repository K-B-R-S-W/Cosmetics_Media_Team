/**
 * P9 STEP 4 — engagement rate on organic cards and in the post popup (rule 15).
 *
 * Shown only when views are known and greater than zero, one decimal, no tooltip and no
 * explanation. A post without views shows nothing; Meta ad cards are untouched.
 */
import { test, expect } from "@playwright/test";
import { installApiMocks, watchErrors, assertNoErrors } from "./support/mockApi.mjs";
import { ASSET, P9_REEL_POSTS_RESPONSE } from "./support/fixtures.mjs";
import { VIEWPORTS, shot } from "./support/shots.mjs";

// Every thumbnail here is a live asset, so the only console errors would be real ones.
const base = (post) => ({ ...post, thumbnailUrl: ASSET.poster, previewCacheUrl: ASSET.image1, mediaUrls: [] });

const POSTS = {
  ...P9_REEL_POSTS_RESPONSE,
  posts: [
    {
      ...base(P9_REEL_POSTS_RESPONSE.posts[0]),
      id: "eng-full",
      views: 12000,
      likes: 400,
      comments: 8,
      shares: 0,
      caption: "Full metrics",
    },
    {
      ...base(P9_REEL_POSTS_RESPONSE.posts[1]),
      id: "eng-partial",
      views: 1000,
      likes: 10,
      comments: null,
      shares: null,
      caption: "Only likes are public",
    },
    {
      ...base(P9_REEL_POSTS_RESPONSE.posts[2]),
      id: "eng-none",
      views: null,
      likes: 900,
      comments: 20,
      shares: 5,
      caption: "Views hidden",
    },
    {
      ...base(P9_REEL_POSTS_RESPONSE.posts[3]),
      id: "eng-zero",
      views: 0,
      likes: 5,
      comments: 1,
      shares: 0,
      caption: "Zero views",
    },
  ],
};

async function openOrganic(page) {
  await installApiMocks(page, { posts: POSTS });
  await page.goto("/competitors");
  await page.getByRole("button", { name: /Organic Feed & Trends/i }).click();
  await expect(page.getByTestId("post-media").first()).toBeVisible();
}

test.describe("P9 engagement rate", () => {
  test("the card shows the rate only when views are known and above zero", async ({ page }) => {
    const errors = watchErrors(page);
    await openOrganic(page);

    await expect(page.getByTestId("post-engagement")).toHaveCount(2);
    await expect(page.getByTestId("post-engagement").first()).toHaveText("Engagement rate 3.4%");
    await expect(page.getByTestId("post-engagement").nth(1)).toHaveText("Engagement rate 1.0%");
    // The post without views (and the zero-view one) shows nothing.
    await expect(page.getByText("Engagement rate 0.0%")).toHaveCount(0);
    await expect(page.getByTestId("post-engagement")).toHaveCount(2);

    await shot(page, "p9", "engagement-cards");
    await assertNoErrors(errors, "the engagement cards");
  });

  test("the popup repeats the same line and hides it without views", async ({ page }) => {
    const errors = watchErrors(page);
    await openOrganic(page);

    await page.locator('[data-post-id="eng-full"]').first().click();
    const dialog = page.getByRole("dialog");
    await expect(dialog.getByTestId("post-dialog-engagement")).toHaveText("Engagement rate 3.4%");
    await shot(page, "p9", "engagement-popup");
    await page.keyboard.press("Escape");

    await page.locator('[data-post-id="eng-none"]').click();
    await expect(page.getByRole("dialog")).toBeVisible();
    await expect(page.getByTestId("post-dialog-engagement")).toHaveCount(0);
    await assertNoErrors(errors, "the engagement popup");
  });

  test("no engagement leaks onto the Meta ad cards", async ({ page }) => {
    await installApiMocks(page, { posts: POSTS });
    await page.goto("/competitors");
    await page.getByRole("button", { name: /Ad Intelligence & Creative Library/i }).click();
    await page.getByRole("button", { name: /All Ad Networks/i }).click();
    await expect(page.getByTestId("ad-rail").first()).toBeVisible();
    await expect(page.getByText("Engagement rate")).toHaveCount(0);
  });

  test("the rate wraps cleanly at 390px", async ({ page }) => {
    await openOrganic(page);
    await page.setViewportSize({ width: VIEWPORTS[2].width, height: VIEWPORTS[2].height });
    await page.waitForTimeout(200);
    await expect(page.getByText("Engagement rate 3.4%")).toHaveCount(1);
    await shot(page, "p9", "engagement-390");
  });
});

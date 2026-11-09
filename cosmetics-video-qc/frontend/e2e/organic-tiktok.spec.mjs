/**
 * P5 STEP 2 — the Organic Feed shows competitor TikTok posts (rule 15).
 *
 * The live capture now stores TikTok posts with the brand name and a real caption, so the
 * feed must render them (and still show its empty state when there are none).
 */
import { test, expect } from "@playwright/test";
import { installApiMocks, watchErrors, assertNoErrors } from "./support/mockApi.mjs";
import { VIEWPORTS, shot } from "./support/shots.mjs";

const TIKTOK_POSTS = {
  status: "STANDBY",
  lastRun: "2026-11-05 10:22",
  postsIngested: 3,
  posts: [
    {
      id: "tt-1",
      platform: "tiktok",
      competitor: "Blushme",
      caption: "Pores looking clogged? Not anymore! Meet Medicube's Zero Pore Blackhead Routine",
      hashtags: "#medicube #skincare",
      date: "2026-11-02",
      views: 956,
      likes: 17,
      comments: 2,
      url: "https://www.tiktok.com/@blushme.lk/video/7703463827677007122",
      isShort: true,
      durationSeconds: 24,
      contentType: "short",
    },
    {
      id: "tt-2",
      platform: "tiktok",
      competitor: "Blushme",
      caption: "Your new vanilla obsession is here!",
      hashtags: "#vanilla",
      date: "2026-10-31",
      views: 625,
      likes: 23,
      comments: 1,
      url: "https://www.tiktok.com/@blushme.lk/video/7702705843539692808",
      isShort: true,
      durationSeconds: 18,
      contentType: "short",
    },
    {
      id: "ig-1",
      platform: "instagram",
      competitor: "Spa Ceylon",
      caption: "New turmeric glow serum for the festive season",
      hashtags: "#glow",
      date: "2026-11-04",
      views: 12000,
      likes: 940,
      comments: 41,
      url: "https://www.instagram.com/p/abc123/",
      isShort: true,
      durationSeconds: 21,
      contentType: "reel",
    },
  ],
};

const EMPTY_POSTS = { status: "STANDBY", lastRun: null, postsIngested: 0, posts: [] };

const INSTAGRAM_ONLY = {
  status: "STANDBY",
  lastRun: "2026-11-05 10:22",
  postsIngested: 1,
  posts: [TIKTOK_POSTS.posts[2]],
};

test.describe("organic feed: TikTok posts", () => {
  test("TikTok cards render with the brand, the caption and the video link", async ({ page }) => {
    const errors = watchErrors(page);
    await installApiMocks(page, { posts: TIKTOK_POSTS });
    await page.goto("/competitors");

    await expect(page.getByText(/Pores looking clogged/)).toBeVisible();
    await expect(page.getByText(/Blushme/).first()).toBeVisible();
    // The card links to the real TikTok post.
    await expect(
      page.locator('a[href="https://www.tiktok.com/@blushme.lk/video/7703463827677007122"]').first(),
    ).toBeVisible();

    for (const viewport of VIEWPORTS) {
      await page.setViewportSize({ width: viewport.width, height: viewport.height });
      await shot(page, "step2", "organic-tiktok");
    }
    await assertNoErrors(errors, "the Organic Feed with TikTok posts");
  });

  test("the TikTok filter on an Instagram-only feed shows the empty state", async ({ page }) => {
    await installApiMocks(page, { posts: INSTAGRAM_ONLY });
    await page.goto("/competitors");
    await page.getByRole("button", { name: /^TIKTOK\b/i }).click();
    await expect(page.getByText(/No Competitor Posts Found Yet/i)).toBeVisible();
    await shot(page, "step2", "organic-tiktok-empty-filter");
  });

  test("an empty feed shows its empty state on mobile", async ({ page }) => {
    await installApiMocks(page, { posts: EMPTY_POSTS });
    await page.goto("/competitors");
    await expect(page.getByText(/No Competitor Posts Found Yet/i)).toBeVisible();
    for (const viewport of VIEWPORTS) {
      await page.setViewportSize({ width: viewport.width, height: viewport.height });
      await shot(page, "step2", "organic-empty");
    }
  });
});

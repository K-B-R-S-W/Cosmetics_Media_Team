/**
 * P7 — organic media (rule 15).
 *
 * Real shapes: TikTok slideshow, Instagram carousel/reel, Facebook reel, YouTube video
 * and Short, a missing thumbnail, a failed thumbnail, and the two YouTube empty states.
 */
import { test, expect } from "@playwright/test";
import { installApiMocks, watchErrors, assertNoErrors } from "./support/mockApi.mjs";
import { P7_FAILED_POSTS_RESPONSE, P7_POSTS_RESPONSE } from "./support/fixtures.mjs";
import { VIEWPORTS, shot } from "./support/shots.mjs";

async function openOrganic(page, posts = P7_POSTS_RESPONSE) {
  await installApiMocks(page, { posts });
  await page.goto("/competitors");
  await expect(page.getByText("CeraVe Acne Control Cleanser #cerave #pimple")).toBeVisible();
}

function cardFor(page, id) {
  return page.locator(`[data-testid="post-media"][data-post-id="${id}"]`).locator("xpath=ancestor::div[contains(@class,'competitor-card')][1]");
}

async function captureViewports(page, name, locator) {
  for (const viewport of VIEWPORTS) {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    if (locator) await locator.scrollIntoViewIfNeeded();
    await shot(page, "p7", name);
  }
}

async function captureDialog(page, name) {
  for (const viewport of VIEWPORTS) {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    const body = page.locator(".ad-dialog-body");
    await body.evaluate((node) => { node.scrollTop = 0; });
    await shot(page, "p7", `${name}-popup-top`);
    await body.evaluate((node) => { node.scrollTop = 360; });
    await page.waitForTimeout(120);
    await shot(page, "p7", `${name}-popup-scrolled`);
  }
}

async function openDetails(page, id) {
  const card = cardFor(page, id);
  await card.getByTestId("post-details-button").click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  return dialog;
}

test.describe("P7 organic media", () => {
  test("a TikTok slideshow is a carousel with ordered images and a full popup", async ({ page }) => {
    const errors = watchErrors(page);
    await openOrganic(page);
    const card = cardFor(page, "tt-carousel");
    await expect(card.getByTestId("post-media-type")).toHaveText("Carousel");
    await expect(card).toContainText("2 photos");
    await expect(card).toContainText("3.5M");
    await expect(card).toContainText("89.2K");
    await captureViewports(page, "p7-carousel-card", card);

    await page.setViewportSize({ width: 1440, height: 900 });
    const dialog = await openDetails(page, "tt-carousel");
    await expect(dialog.getByRole("heading", { name: "Real Cosmetics" })).toBeVisible();
    await expect(dialog).toContainText("Carousel");
    await expect(dialog).toContainText("3.5M");
    await expect(dialog).toContainText("89.2K");
    await expect(dialog).toContainText("303");
    await expect(dialog).toContainText("1.4K");
    await expect(dialog).toContainText("30.1K");
    await expect(dialog).toContainText("CeraVe Acne Control Cleanser");
    await expect(dialog).toContainText("#cerave #pimple");
    await expect(dialog).toContainText("1 / 2");
    await dialog.getByRole("button", { name: "Show image 2" }).click();
    await expect(dialog).toContainText("2 / 2");
    await expect(dialog.getByRole("link", { name: /Open on TikTok/i }).first()).toBeVisible();
    await expect(dialog).not.toContainText("Other");
    await expect(dialog).not.toContainText("Preview expired");
    await captureDialog(page, "p7-carousel");
    await assertNoErrors(errors, "the TikTok carousel");
  });

  test("an Instagram reel hides missing counts and never prints -1", async ({ page }) => {
    const errors = watchErrors(page);
    await openOrganic(page);
    const card = cardFor(page, "ig-reel");
    await expect(card.getByTestId("post-media-type")).toHaveText("Reel");
    await expect(card).toContainText("1:50");
    await expect(card).toContainText("0");
    await expect(card).not.toContainText("-1");
    await captureViewports(page, "p7-reel-card", card);

    await page.setViewportSize({ width: 1440, height: 900 });
    const dialog = await openDetails(page, "ig-reel");
    await expect(dialog).toContainText("Reel");
    await expect(dialog).toContainText("Comments");
    await expect(dialog).toContainText("0");
    await expect(dialog.getByText("Likes", { exact: true })).toHaveCount(0);
    await expect(dialog.getByText("Views", { exact: true })).toHaveCount(0);
    await expect(dialog).not.toContainText("-1");
    await expect(dialog).not.toContainText("undefined");
    await captureDialog(page, "p7-reel");
    await assertNoErrors(errors, "the Instagram reel");
  });

  test("a Facebook reel shows its caption, likes, comments, shares and views", async ({ page }) => {
    const errors = watchErrors(page);
    await openOrganic(page);
    const card = cardFor(page, "fb-reel");
    await expect(card.getByTestId("post-media-type")).toHaveText("Reel");
    await expect(card).toContainText("Happy Deepavali");
    await expect(card).toContainText("4.1K");
    await expect(card).toContainText("48");
    await captureViewports(page, "p7-facebook-reel-card", card);

    await page.setViewportSize({ width: 1440, height: 900 });
    const dialog = await openDetails(page, "fb-reel");
    await expect(dialog).toContainText("Happy Deepavali");
    await expect(dialog).toContainText("4.1K");
    await expect(dialog).toContainText("48");
    await expect(dialog).toContainText("Shares");
    await expect(dialog.getByRole("link", { name: /Open on Facebook/i }).first()).toBeVisible();
    await captureDialog(page, "p7-facebook-reel");
    await assertNoErrors(errors, "the Facebook reel");
  });

  test("YouTube videos and Shorts have the right type chips", async ({ page }) => {
    const errors = watchErrors(page);
    await openOrganic(page);
    await expect(cardFor(page, "yt-video").getByTestId("post-media-type")).toHaveText("Video");
    await expect(cardFor(page, "yt-video")).toContainText("10:15");
    await expect(cardFor(page, "yt-short").getByTestId("post-media-type")).toHaveText("Short");
    await expect(cardFor(page, "yt-short")).toContainText("0:45");
    await captureViewports(page, "p7-youtube-card", cardFor(page, "yt-video"));
    await assertNoErrors(errors, "the YouTube cards");
  });

  test("a post with no media shows a designed placeholder, not an empty box", async ({ page }) => {
    const errors = watchErrors(page);
    await openOrganic(page);
    const card = cardFor(page, "tt-photo-no-media");
    await expect(card.getByTestId("post-media")).toBeVisible();
    await expect(card.locator('[data-testid="post-media"] img')).toHaveCount(0);
    await expect(card.getByTestId("post-media")).toContainText("Photo");
    await expect(card).not.toContainText("Preview expired");
    await captureViewports(page, "p7-missing-media-card", card);

    await page.setViewportSize({ width: 1440, height: 900 });
    const dialog = await openDetails(page, "tt-photo-no-media");
    await expect(dialog).toContainText("Photo");
    await expect(dialog).not.toContainText("Preview expired");
    await captureDialog(page, "p7-missing-media");
    await assertNoErrors(errors, "the missing-media post");
  });

  test("a failed thumbnail falls back to the designed placeholder", async ({ page }) => {
    const errors = watchErrors(page);
    await openOrganic(page, P7_FAILED_POSTS_RESPONSE);
    const card = cardFor(page, "ig-failed");
    await expect(card.getByTestId("post-media")).toContainText("Photo");
    await expect(card).not.toContainText("Preview expired");
    await captureViewports(page, "p7-failed-media-card", card);
    await assertNoErrors(
      errors.filter((message) => !/example\.invalid|Failed to load resource|ERR_NAME_NOT_RESOLVED/i.test(message)),
      "the failed-thumbnail post",
    );
  });

  test("no card shows an Other category, -1, undefined or mojibake", async ({ page }) => {
    const errors = watchErrors(page);
    await openOrganic(page);
    await expect(page.getByTestId("post-category")).toHaveCount(0);
    const body = await page.locator("body").innerText();
    expect(body).not.toMatch(/-1|undefined/);
    expect(body).not.toMatch(/â|Ã|Â|ðŸ/);
    await assertNoErrors(errors, "the organic page");
  });

  test("the YouTube tab says which input is missing", async ({ page }) => {
    const errors = watchErrors(page);
    const noYoutube = {
      ...P7_POSTS_RESPONSE,
      platformCounts: { ...P7_POSTS_RESPONSE.platformCounts, youtube: 0 },
      platformRows: { ...P7_POSTS_RESPONSE.platformRows, youtube: 0 },
      youtube: { rows: 0, token: false, dataApiKey: false },
      posts: P7_POSTS_RESPONSE.posts.filter((post) => post.platform !== "youtube"),
    };
    await openOrganic(page, noYoutube);
    await page.getByRole("button", { name: /^YOUTUBE\b/i }).click();
    await expect(page.getByTestId("empty-reason")).toContainText(
      "No YouTube channel link configured, and APIFY_API_TOKEN_YOUTUBE_1 is not set.",
    );
    await captureViewports(page, "p7-youtube-empty");

    const tokenMissing = {
      ...noYoutube,
      platformRows: { ...noYoutube.platformRows, youtube: 1 },
      youtube: { rows: 1, token: false, dataApiKey: false },
    };
    await installApiMocks(page, { posts: tokenMissing });
    await page.reload();
    await page.getByRole("button", { name: /^YOUTUBE\b/i }).click();
    await expect(page.getByTestId("empty-reason")).toContainText(
      "YouTube channels are configured, but APIFY_API_TOKEN_YOUTUBE_1 is not set.",
    );
    await captureViewports(page, "p7-youtube-token-missing");
    await assertNoErrors(errors, "the YouTube empty states");
  });
});

/**
 * P4.2 STEP 2d — every media case in the real browser.
 *
 * The root cause of the blank cards was a video MP4 in an <img>. These tests assert
 * that (a) no card has a collapsed media area, (b) no <img> anywhere on the page points
 * at a video file, (c) each kind renders the right thing, and they capture every case at
 * 1440x900, 1024x768 and 390x844.
 */
import { test, expect } from "@playwright/test";
import { installApiMocks, watchErrors, assertNoErrors } from "./support/mockApi.mjs";
import { VIEWPORTS, shot } from "./support/shots.mjs";

const CASES = [
  { id: "ad-image", kind: "image", competitor: "Spa Ceylon", name: "image-ad" },
  { id: "ad-video-poster", kind: "video", competitor: "Spa Ceylon", name: "video-with-poster" },
  { id: "ad-video-noposter", kind: "video", competitor: "Janet", name: "video-no-poster" },
  { id: "ad-expired", kind: "image", competitor: "Janet", name: "expired-image" },
  { id: "ad-carousel", kind: "carousel", competitor: "orion xo", name: "carousel-ad" },
  { id: "ad-inactive", kind: "video", competitor: "orion xo", name: "inactive-ad" },
];

async function openAdsTab(page) {
  await installApiMocks(page);
  await page.goto("/competitors");
  await page.getByRole("button", { name: /Ad Intelligence & Creative Library/i }).click();
  await expect(page.getByText(/ACTIVE CAMPAIGNS/i)).toBeVisible();
}

test.describe("ad media", () => {
  test("no card has a collapsed media area and no img points at a video", async ({ page }) => {
    const errors = watchErrors(page);
    await openAdsTab(page);

    const tiles = page.getByTestId("ad-media");
    const count = await tiles.count();
    expect(count).toBeGreaterThan(5);
    for (let index = 0; index < count; index += 1) {
      const box = await tiles.nth(index).boundingBox();
      expect(box?.height ?? 0, `media tile ${index} is collapsed`).toBeGreaterThan(60);
      expect(box?.width ?? 0, `media tile ${index} is collapsed`).toBeGreaterThan(60);
    }

    const sources = await page.locator("img").evaluateAll((nodes) => nodes.map((node) => node.getAttribute("src") || ""));
    const videoSources = sources.filter((src) => /\.(mp4|m4v|mov|webm)(\?|#|$)/i.test(src));
    expect(videoSources, `an <img> was given a video URL: ${videoSources.join(", ")}`).toEqual([]);

    // The expired fixture image is a deliberate 404, so that one console line is allowed.
    const unexpected = errors.filter((message) => !/status of 404/i.test(message));
    assertNoErrors(unexpected, "the ads tab");
  });

  for (const mediaCase of CASES) {
    test(`${mediaCase.name} renders its media at every viewport`, async ({ page }) => {
      await openAdsTab(page);
      const tile = page.locator(`[data-testid="ad-media"][data-ad-id="${mediaCase.id}"]`);
      await expect(tile).toHaveAttribute("data-media-kind", mediaCase.kind);

      for (const viewport of VIEWPORTS) {
        await page.setViewportSize({ width: viewport.width, height: viewport.height });
        await tile.scrollIntoViewIfNeeded();
        const box = await tile.boundingBox();
        expect(box?.height ?? 0, `${mediaCase.name} collapsed at ${viewport.name}`).toBeGreaterThan(60);
        await shot(page, "step2", mediaCase.name);
      }
    });
  }

  test("a video without a poster says so instead of showing an empty box", async ({ page }) => {
    await openAdsTab(page);
    const tile = page.locator('[data-testid="ad-media"][data-ad-id="ad-video-noposter"]');
    await tile.scrollIntoViewIfNeeded();
    await expect(tile).toContainText("Video ad - preview unavailable");
  });

  test("an expired image falls back to the placeholder text", async ({ page }) => {
    await openAdsTab(page);
    const tile = page.locator('[data-testid="ad-media"][data-ad-id="ad-expired"]');
    await tile.scrollIntoViewIfNeeded();
    await expect(tile).toContainText("Preview expired - open in Ad Library", { timeout: 15_000 });
  });

  test("the media area opens the details dialog, not a new tab", async ({ page }) => {
    await openAdsTab(page);
    const pagesBefore = page.context().pages().length;
    await page.locator('[data-testid="ad-media"][data-ad-id="ad-image"]').click();
    await expect(page.getByRole("dialog")).toBeVisible();
    expect(page.context().pages().length).toBe(pagesBefore);
    await shot(page, "step2", "media-opens-dialog");
  });
});

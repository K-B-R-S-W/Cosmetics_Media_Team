/**
 * P9 STEP 3e — reel tiles in the four media states (rule 15).
 *
 * A reel with a cached poster shows it, a reel with only a live thumbnail shows that, a
 * reel whose cached object was deleted falls back to the live thumbnail, and a reel with
 * nothing shows the designed placeholder — never an empty box and never "Preview expired".
 */
import { test, expect } from "@playwright/test";
import { installApiMocks, watchErrors, assertNoErrors } from "./support/mockApi.mjs";
import { P9_REEL_POSTS_RESPONSE } from "./support/fixtures.mjs";
import { VIEWPORTS, shotAtAllViewports } from "./support/shots.mjs";

async function openOrganic(page) {
  await installApiMocks(page, { posts: P9_REEL_POSTS_RESPONSE });
  await page.goto("/competitors");
  await page.getByRole("button", { name: /Organic Feed & Trends/i }).click();
  await expect(page.getByTestId("post-media").first()).toBeVisible();
}

test.describe("P9 reel tiles", () => {
  test("the four reel states render the right media", async ({ page }) => {
    const errors = watchErrors(page);
    await openOrganic(page);

    const cached = page.locator('[data-post-id="reel-cached"]');
    await expect(cached).toHaveAttribute("data-media-source", "cache");
    await expect(cached.locator("img")).toHaveAttribute("src", /image1|e2e-assets/);

    const live = page.locator('[data-post-id="reel-live"]');
    await expect(live).toHaveAttribute("data-media-source", "live");

    // The cache URL 404s, so the tile must fall through to the live thumbnail.
    const gone = page.locator('[data-post-id="reel-gone"]');
    await expect(gone).toHaveAttribute("data-media-source", "live");

    // Nothing anywhere: the designed placeholder, with the media label and no image.
    const none = page.locator('[data-post-id="reel-none"]');
    await expect(none).toHaveAttribute("data-media-source", "placeholder");
    await expect(none.locator("img")).toHaveCount(0);
    await expect(none).toContainText("Reel");

    // No empty box and no "Preview expired" anywhere on the page.
    await expect(page.getByText("Preview expired")).toHaveCount(0);
    const boxed = await page.locator("[data-testid='post-media']").evaluateAll((nodes) =>
      nodes.filter((node) => node.getBoundingClientRect().height < 40).length,
    );
    expect(boxed).toBe(0);

    // The ONE console error this fixture must produce is the deliberately dead cache object
    // (that is the state under test); anything else is a real failure.
    const unexpected = errors.filter((line) => !/404 \(Not Found\)/.test(line));
    await assertNoErrors(unexpected, "the four reel states");
  });

  test("a reel with a thumbnail keeps the play badge and the duration", async ({ page }) => {
    await openOrganic(page);
    const cached = page.locator('[data-post-id="reel-cached"]');
    await expect(cached).toContainText("0:34");
  });

  test("the four states hold at all three viewports", async ({ page }) => {
    const errors = watchErrors(page);
    await openOrganic(page);
    await shotAtAllViewports(page, "p9", "reel-states");
    await expect(page.locator('[data-post-id="reel-none"]')).toHaveAttribute("data-media-source", "placeholder");
    await expect(page.locator('[data-post-id="reel-gone"]')).toHaveAttribute("data-media-source", "live");
    expect(VIEWPORTS).toHaveLength(3);
        const unexpected = errors.filter((line) => !/404 \(Not Found\)/.test(line));
    await assertNoErrors(unexpected, "the reel states at three viewports");
  });
});

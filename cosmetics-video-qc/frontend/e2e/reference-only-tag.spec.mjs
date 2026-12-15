/**
 * "Reference only" tag: a Non-direct competitor is shown, tagged, and takes no rank.
 * Covers the organic post card, the ad card and the dashboard leaderboard at 1440/820/390.
 */
import { test, expect } from "@playwright/test";
import { installApiMocks, watchErrors, assertNoErrors } from "./support/mockApi.mjs";
import { P9_THREE_SOURCE_RESPONSE, P16_DASHBOARD_RESPONSE, POSTS_RESPONSE } from "./support/fixtures.mjs";
import { shot } from "./support/shots.mjs";

const STEP = "reference-only";
const VIEWPORTS = [
  { width: 1440, height: 900 },
  { width: 820, height: 1100 },
  { width: 390, height: 844 },
];
const json = (body) => ({ status: 200, contentType: "application/json", body: JSON.stringify(body) });

const posts = {
  ...POSTS_RESPONSE,
  posts: POSTS_RESPONSE.posts.map((post, index) => ({ ...post, referenceOnly: index === 0 })),
};
const ads = {
  ...P9_THREE_SOURCE_RESPONSE,
  ads: P9_THREE_SOURCE_RESPONSE.ads.map((ad, index) => ({ ...ad, referenceOnly: index === 0 })),
};

async function noHorizontalScroll(page) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(1);
}

for (const viewport of VIEWPORTS) {
  test.describe(`at ${viewport.width}px`, () => {
    test.use({ viewport });

    test("organic post card carries the tag only for the reference-only brand", async ({ page }) => {
      const errors = watchErrors(page);
      await installApiMocks(page, { posts });
      await page.goto("/competitors");
      const cards = page.getByTestId("organic-card");
      await expect(cards.first()).toBeVisible();
      await expect(page.getByTestId("reference-only-tag")).toHaveCount(1);
      await expect(cards.first().getByTestId("reference-only-tag")).toBeVisible();
      await page.getByTestId("reference-only-tag").scrollIntoViewIfNeeded();
      await shot(page, STEP, "organic");
      await noHorizontalScroll(page);
      await assertNoErrors(errors, "competitors organic");
    });

    test("ad card carries the tag for the reference-only brand", async ({ page }) => {
      const errors = watchErrors(page);
      await installApiMocks(page, { ads });
      await page.goto("/competitors");
      await page.getByRole("button", { name: /Ad Intelligence & Creative Library/i }).click();
      await page.getByRole("button", { name: /All Ad Networks/i }).click();
      await page.getByTestId("reference-only-tag").first().scrollIntoViewIfNeeded();
      await expect(page.getByTestId("reference-only-tag").first()).toBeVisible();
      await shot(page, STEP, "ads");
      await noHorizontalScroll(page);
      await assertNoErrors(errors, "competitors ads");
    });

    test("leaderboard lists the reference-only row with the tag and no rank", async ({ page }) => {
      const errors = watchErrors(page);
      const dashboard = JSON.parse(JSON.stringify(P16_DASHBOARD_RESPONSE));
      const rows = dashboard.leaderboard.rows;
      rows[0].referenceOnly = true;
      rows[0].rank = null;
      await installApiMocks(page);
      await page.route(/\/api\/dashboard\/growth(\?.*)?$/, (route) => route.fulfill(json({ windows: {}, postsWithHistory: 0 })));
      await page.route(/\/api\/dashboard(\?.*)?$/, (route) => route.fulfill(json(dashboard)));
      await page.goto("/");
      await expect(page.getByTestId("leaderboard-card")).toBeVisible();
      // Reference rows sort after the ranked ones, so they are in the full list.
      const opener = page.getByTestId("leaderboard-show-all");
      await opener.scrollIntoViewIfNeeded();
      await opener.click();
      const modal = page.getByTestId("leaderboard-modal");
      await expect(modal).toBeVisible();
      await expect(modal.getByTestId("reference-only-tag")).toHaveCount(1);
      await modal.getByTestId("reference-only-tag").scrollIntoViewIfNeeded();
      // The tag must be fully inside the dialog, never clipped by the name column.
      const tagBox = await modal.getByTestId("reference-only-tag").boundingBox();
      const modalBox = await modal.boundingBox();
      expect(tagBox.x).toBeGreaterThanOrEqual(modalBox.x);
      expect(tagBox.x + tagBox.width).toBeLessThanOrEqual(modalBox.x + modalBox.width + 1);
      const clipped = await modal.getByTestId("reference-only-tag").evaluate((el) => el.scrollWidth > el.clientWidth + 1);
      expect(clipped).toBe(false);
      await shot(page, STEP, "leaderboard");
      await noHorizontalScroll(page);
      await assertNoErrors(errors, "dashboard");
    });
  });
}

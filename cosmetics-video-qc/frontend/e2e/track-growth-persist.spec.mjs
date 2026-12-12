/** Track growth must survive a reload, and a tracked post with one reading must be visible on the Dashboard. */
import { test, expect } from "@playwright/test";
import { installApiMocks } from "./support/mockApi.mjs";
import { POSTS_RESPONSE } from "./support/fixtures.mjs";

const json = (body) => ({ status: 200, contentType: "application/json", body: JSON.stringify(body) });

test("Tracking is remembered after a reload (the watchlist is loaded from the API)", async ({ page }) => {
  await installApiMocks(page, { posts: POSTS_RESPONSE });
  const target = POSTS_RESPONSE.posts[0];
  const watched = new Set();
  await page.route(/\/api\/competitors\/posts\/watch(\?.*)?$/, async (route) => {
    const request = route.request();
    if (request.method() === "POST") {
      const body = JSON.parse(request.postData() || "{}");
      if (body.track === false) watched.delete(String(body.postId));
      else watched.add(String(body.postId));
      return route.fulfill(json({ postId: body.postId, tracked: body.track !== false }));
    }
    return route.fulfill(json({ tracked: [...watched].map((id) => ({ post_id: id })), count: watched.size }));
  });

  await page.goto("/competitors");
  await page.getByRole("button", { name: /^Organic Feed/i }).click();
  const button = page.getByTestId("post-track-growth").first();
  await expect(button).toHaveText("Track growth");
  await button.click();
  await expect(button).toHaveText("Tracking");
  expect(watched.has(String(target.id))).toBe(true);

  await page.reload();
  await page.getByRole("button", { name: /^Organic Feed/i }).click();
  await expect(page.getByTestId("post-track-growth").first()).toHaveText("Tracking");
});

test("Dashboard lists tracked posts that still wait for a 2nd reading", async ({ page }) => {
  await installApiMocks(page);
  await page.route(/\/api\/dashboard\/growth(\?.*)?$/, (route) => route.fulfill(json({
    windows: { "7": [], "30": [] }, postsWithHistory: 0, totalWithHistory: 0, watchedCount: 2, hiddenCount: 0,
    awaitingTracked: [
      { postId: "w1", competitor: "angel beauty", platform: "instagram", caption: "Stock up on your skincare", liveThumbnailUrl: null },
      { postId: "w2", competitor: "angel beauty", platform: "instagram", caption: "Top 5 questions", liveThumbnailUrl: null },
    ],
  })));
  await page.goto("/");
  await expect(page.getByTestId("growth-filter-tracked")).toContainText("Tracked only (2)");
  const block = page.getByTestId("growth-awaiting");
  await expect(block).toContainText("waiting for a 2nd reading (2)");
  await expect(page.getByTestId("growth-awaiting-row")).toHaveCount(2);
  const sideways = await block.evaluate((node) => node.scrollWidth > node.clientWidth + 2);
  expect(sideways).toBe(false);
});

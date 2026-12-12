/** Post Growth: honest totals, Tracked-only / Hidden filters, and the non-destructive hide button. */
import { test, expect } from "@playwright/test";
import { installApiMocks } from "./support/mockApi.mjs";

const json = (body, status = 200) => ({ status, contentType: "application/json", body: JSON.stringify(body) });

const mover = (id, name) => ({
  postId: id, competitor: name, platform: "tiktok", from: 100, to: 160, absolute: 60, percent: 60,
  fromAt: "2026-12-01T00:00:00Z", toAt: "2026-12-08T00:00:00Z", sparkline: [100, 130, 160], watched: false,
  checkpoints: { "24h": null, "72h": null, "7d": 160, "30d": null },
});

const dashboard = {
  videosAnalyzed: 57, mustFixRate: "0.0%", avgQcScore: "--", calibrationMape: "--", linkedCount: 0, checkpointCount: 0,
  presenters: [], leaderboard: { rows: [], total: 0, accounts: 0, metric: "followers" }, asOf: "2026-12-10T00:00:00Z", recentReports: [],
};

test("Post Growth shows real totals, filters and a hide button that only posts a marker", async ({ page }) => {
  await installApiMocks(page);
  const requests = [];
  const hides = [];
  await page.route(/\/api\/dashboard\/growth\/hide$/, async (route) => {
    hides.push(JSON.parse(route.request().postData() || "{}"));
    await route.fulfill(json({ postId: hides.at(-1).postId, hidden: hides.at(-1).hide }));
  });
  await page.route(/\/api\/dashboard\/growth\?.*/, (route) => {
    requests.push(new URL(route.request().url()).searchParams);
    return route.fulfill(json({
      windows: { "7": [mover("p1", "Blushme"), mover("p2", "Janet")], "30": [mover("p1", "Blushme")] },
      postsWithHistory: 300, totalWithHistory: 412, capped: true, watchedCount: 3, hiddenCount: 1, limit: 10,
    }));
  });
  await page.route(/\/api\/dashboard(\?.*)?$/, (route) => route.fulfill(json(dashboard)));
  await page.goto("/");

  // The count is the real total (with a "+" because of the 300-post cap), not a bare 300.
  await expect(page.getByTestId("growth-status")).toContainText("412+ posts have 2+ readings");
  await expect(page.getByTestId("growth-filter-tracked")).toContainText("Tracked only (3)");
  await expect(page.getByTestId("growth-filter-hidden")).toContainText("Hidden (1)");
  await expect(page.getByTestId("growth-add-posts")).toHaveAttribute("href", "/competitors");

  // Filters reload the list with the matching query.
  await page.getByTestId("growth-filter-tracked").click();
  await expect.poll(() => requests.some((query) => query.get("tracked") === "1")).toBe(true);
  await page.getByTestId("growth-filter-tracked").click();

  await page.getByTestId("growth-show-more").click();
  await expect.poll(() => requests.some((query) => query.get("limit") === "30")).toBe(true);

  // Hide posts only a marker; nothing is deleted.
  await page.getByTestId("growth-hide").first().click();
  await expect.poll(() => hides.length).toBe(1);
  expect(hides[0]).toEqual({ postId: "p1", hide: true });
});

/**
 * R2-11 — follower/subscriber units and the missing-platform note.
 *
 * The fixture is a four-platform account whose YouTube snapshot has NULL
 * followers, so the All row must say "3 of 4 platforms have audience data".
 */
import { test, expect } from "@playwright/test";
import { buildLeaderboard } from "../src/lib/leaderboard.js";
import { installApiMocks } from "./support/mockApi.mjs";

const NOW = Date.parse("2026-11-13T06:00:00Z");
const PLATFORMS = ["instagram", "tiktok", "facebook", "youtube"];
const WIDTHS = [
  { width: 1440, height: 900 },
  { width: 1024, height: 768 },
  { width: 390, height: 844 },
];

function fixture() {
  const posts = [];
  for (const platform of PLATFORMS) {
    for (let index = 0; index < 3; index += 1) {
      posts.push({
        competitor_name: "Brand A",
        platform,
        posted_at: new Date(NOW - index * 86_400_000).toISOString(),
        views: 1000 + index,
        likes: 10,
        comments: 2,
        shares: 1,
        post_url: `https://example.com/${platform}/${index}`,
      });
    }
  }
  const competitors = [{ id: "c1", name: "Brand A", is_own: true }];
  const snapshots = [];
  for (const platform of PLATFORMS) {
    const followerCounts = platform === "youtube" ? [null, null] : [12_000, 11_000];
    followerCounts.forEach((followers, index) => {
      snapshots.push({
        competitor_id: "c1",
        platform,
        followers,
        captured_at: new Date(NOW - (index + 1) * 86_400_000).toISOString(),
      });
    });
  }
  return buildLeaderboard(posts, competitors, snapshots, { metric: "followers", now: NOW });
}

test("R2-11 the All row is honest about the YouTube audience gap", async ({ page }) => {
  const leaderboard = fixture();
  // Nothing in this spec may reach the real API/Supabase.
  await page.route("**/api/**", (route) => route.fulfill({
    status: 200,
    contentType: "application/json",
    body: "{}",
  }));
  await installApiMocks(page);
  await page.route(/\/api\/dashboard(\?.*)?$/, (route) => route.fulfill({
    status: 200,
    contentType: "application/json",
    body: JSON.stringify({
      videosAnalyzed: 1,
      mustFixRate: "0.0%",
      avgQcScore: "--",
      calibrationMape: "--",
      presenters: [],
      leaderboard,
      asOf: new Date(NOW).toISOString(),
      recentReports: [],
    }),
  }));
  await page.goto("/");

  const card = page.getByTestId("leaderboard-card");
  await expect(card).toBeVisible();
  const note = card.getByTestId("leaderboard-audience-note");
  await expect(note).toContainText("3 of 4 platforms have audience data");
  await expect(note).toHaveAttribute("title", /YouTube/);
  await expect(card.getByText("1 platforms")).toHaveCount(0);

  for (const viewport of WIDTHS) {
    await page.setViewportSize(viewport);
    await page.waitForTimeout(100);
    await card.screenshot({
      path: `test-results/screens/r2/leaderboard-all-${viewport.width}.png`,
      animations: "disabled",
    });
  }

  await card.getByTestId("leaderboard-platform-youtube").click();
  await expect(card.getByTestId("leaderboard-metric")).toContainText("Subscribers");
  const firstRow = card.getByTestId("leaderboard-row").first();
  await expect(firstRow).toBeVisible();
  await expect(firstRow).toContainText("--");
  await expect(firstRow.getByTestId("leaderboard-row-platform")).toContainText("YouTube");
  await expect(firstRow.getByTestId("leaderboard-row-platform")).not.toContainText("platforms");

  for (const viewport of WIDTHS) {
    await page.setViewportSize(viewport);
    await page.waitForTimeout(100);
    await card.screenshot({
      path: `test-results/screens/r2/leaderboard-youtube-${viewport.width}.png`,
      animations: "disabled",
    });
  }
});

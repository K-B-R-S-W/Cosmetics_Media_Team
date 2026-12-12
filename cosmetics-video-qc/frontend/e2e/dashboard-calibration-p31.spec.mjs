/** P31 — Forecast Calibration without actuals: no calibration buttons, honest growth + Where we stand. */
import { test, expect } from "@playwright/test";
import { installApiMocks } from "./support/mockApi.mjs";

const json = (body) => ({ status: 200, contentType: "application/json", body: JSON.stringify(body) });
const rows = [
  { account: "Spa Ceylon", platform: "instagram", platformLabel: "Instagram", isOwn: false, followers: 20000, postsPerWeek: 3.2, engagementPerView: 0.021, rank: 1, reels: 20, topReels: [] },
  { account: "Cosmetics.lk", platform: "instagram", platformLabel: "Instagram", isOwn: true, followers: 14000, postsPerWeek: 5.1, engagementPerView: 0.035, rank: 2, reels: 30, topReels: [{ url: "https://instagram.com/p/1", caption: "Glow serum", views: 12000, platform: "instagram" }] },
  { account: "Janet", platform: "tiktok", platformLabel: "TikTok", isOwn: false, followers: 8000, postsPerWeek: 2.4, engagementPerView: 0.012, rank: 3, reels: 12, topReels: [] },
];

const dashboard = {
  videosAnalyzed: 0, mustFixRate: "0.0%", avgQcScore: "--", calibrationMape: "--", actualsCount: 0,
  presenters: [], leaderboard: { rows, total: rows.length, accounts: rows.length, metric: "followers" },
  asOf: "2026-11-10T00:00:00Z", recentReports: [],
};

test("P31 no calibration buttons, honest growth and Where we stand", async ({ page }) => {
  await installApiMocks(page);
  await page.route(/\/api\/dashboard\/growth(\?.*)?$/, (route) => route.fulfill(json({ windows: { "7": [], "30": [] }, postsWithHistory: 0 })));
  await page.route(/\/api\/dashboard(\?.*)?$/, (route) => route.fulfill(json(dashboard)));
  await page.goto("/");
  const card = page.getByTestId("forecast-card");
  await expect(card).toBeVisible();
  await expect(page.getByRole("button", { name: /5-Way Breakdown/i })).toHaveCount(0);
  await expect(page.getByRole("button", { name: /Open Accuracy Diagnostics/i })).toHaveCount(0);
  await expect(page.getByTestId("calibration-progress")).toContainText("0 linked to a post");
  await expect(page.getByTestId("calibration-link-cta")).toHaveAttribute("href", "/analyzer");
  await expect(page.getByTestId("where-we-stand")).toContainText("#2");
  await expect(page.getByTestId("where-we-stand")).toContainText("+2.3");
  await expect(page.getByTestId("where-we-stand-top-posts")).toContainText("Glow serum");
  // The top-post links must never show the browser's default underline, in any
  // state. Hover is a computed style on the hovered element, so it is checked too.
  const topLink = page.getByTestId("where-we-stand-top-posts").locator("a").first();
  await expect(topLink).toHaveAttribute("target", "_blank");
  await expect(topLink).toHaveAttribute("rel", "noopener noreferrer");
  expect(await topLink.evaluate((el) => getComputedStyle(el).textDecorationLine)).toBe("none");
  await topLink.hover();
  await page.waitForTimeout(250);
  expect(await topLink.evaluate((el) => getComputedStyle(el).textDecorationLine)).toBe("none");
  // Keyboard focus keeps the same rule.
  await topLink.evaluate((el) => el.focus());
  expect(await topLink.evaluate((el) => getComputedStyle(el).textDecorationLine)).toBe("none");
  await expect(page.getByTestId("growth-status")).toContainText("No tracked post has 2+ readings");
  for (const viewport of [{ width: 1366, height: 900 }, { width: 390, height: 844 }]) {
    await page.setViewportSize(viewport);
    await card.scrollIntoViewIfNeeded();
    await page.waitForTimeout(100);
    await page.screenshot({ path: `test-results/screens/p31/dashboard-${viewport.width}x${viewport.height}.png`, animations: "disabled" });
  }
});

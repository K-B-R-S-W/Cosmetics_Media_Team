/**
 * R4-2 — a failed dashboard load must look failed, not like a healthy zero.
 */
import { test, expect } from "@playwright/test";
import { installApiMocks } from "./support/mockApi.mjs";

const FALLBACK = {
  videosAnalyzed: 0,
  mustFixRate: "0.0%",
  avgQcScore: "--",
  calibrationMape: "--",
  presenters: [],
  leaderboard: { rows: [], total: 0, accounts: 0, metric: "followers" },
  asOf: null,
  recentReports: [],
  error: "Internal server error",
  requestId: "req-r4-2-123",
};

test("R4-2 a dashboard 503 shows the error banner and no fake zeroes", async ({ page }) => {
  await installApiMocks(page);
  await page.route(/\/api\/dashboard(\?.*)?$/, (route) => route.fulfill({
    status: 503,
    contentType: "application/json",
    body: JSON.stringify(FALLBACK),
  }));

  await page.goto("/");
  const banner = page.getByTestId("dashboard-error");
  await expect(banner).toBeVisible();
  await expect(banner).toContainText("Internal server error");
  await expect(banner).toContainText("request req-r4-2-123");
  await expect(banner).toContainText("not live data");

  const videosStat = page.getByTestId("dashboard-stat").filter({ hasText: "VIDEOS ANALYZED" });
  await expect(videosStat).toContainText("--");
  await expect(videosStat).toContainText("Data unavailable");
  await expect(videosStat).not.toContainText("No uploads yet");
  await expect(page.getByText("0 reels processed")).toHaveCount(0);
});

test("R4-2 a successful dashboard load has no error banner", async ({ page }) => {
  await installApiMocks(page);
  await page.goto("/");
  await expect(page.getByTestId("dashboard-stat").first()).toBeVisible();
  await expect(page.getByTestId("dashboard-error")).toHaveCount(0);
});

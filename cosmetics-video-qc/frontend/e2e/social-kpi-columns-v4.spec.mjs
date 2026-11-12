/**
 * V4 G3 — Social KPI has separate Followers and Subscribers columns.
 *
 * Instagram/TikTok/Facebook rows fill Followers and show "--" in Subscribers; YouTube
 * rows do the opposite. The data source and the bar-chart panels are unchanged. At
 * 390x844 the table stays readable and scrolls horizontally inside its wrapper.
 */
import { test, expect } from "@playwright/test";
import { installApiMocks, watchErrors, assertNoErrors } from "./support/mockApi.mjs";
import { shot } from "./support/shots.mjs";

const cadence = (perWeek, reel, carousel, photo) => ({
  posts: perWeek * 4,
  perWeek,
  targetPerWeek: 5,
  minimumPerWeek: 4,
  onTarget: perWeek >= 4,
  mix: { reel, carousel, photo, other: 0 },
});

const row = (account, platform, metric, value, isOwn = false) => ({
  account,
  platform,
  isOwn,
  platformLabel: platform.charAt(0).toUpperCase() + platform.slice(1),
  metric,
  series: [],
  monthEnd: { month: "2026-11", value, change: null },
  monthEndValue: value,
  change: null,
  changePercent: null,
  label: "Scraped (public)",
  imported: [],
  target: { target: null, achieved: null, gap: null },
  cadence: cadence(4, 2, 1, 1),
  engagement: 0.02,
  boostCandidates: [],
});

const COMPARE = [
  row("Cosmetics.lk", "instagram", "followers", 14000, true),
  row("Blushme", "tiktok", "followers", 9000),
  row("Spa Ceylon", "facebook", "followers", 20482),
  row("Glow Skin", "youtube", "subscribers", 51000),
];

const response = {
  month: "2026-11",
  months: ["2026-09", "2026-10", "2026-11"],
  previousMonth: "2026-10",
  targetPerWeek: 5,
  rows: [COMPARE[0]],
  compareRows: COMPARE,
  ownAccounts: 1,
  importCount: 0,
  generatedAt: "2026-11-10T00:00:00Z",
};

async function openCompare(page) {
  await installApiMocks(page, {
    competitors: [{ id: "c1", name: "Cosmetics.lk", platform: "instagram" }],
  });
  await page.route(/\/api\/competitors\/kpi\?.*$/, (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(response) }));
  await page.goto("/competitors");
  await page.getByTestId("tab-social-kpi").click();
  await expect(page.getByTestId("social-kpi")).toBeVisible();
  await page.getByTestId("kpi-view-compare").click();
  await expect(page.getByTestId("compare-view")).toBeVisible();
}

const rowFor = (page, account) => page.getByTestId("compare-row").filter({ hasText: account });

test.describe("V4 Social KPI columns", () => {
  test("each platform fills only its own value column", async ({ page }) => {
    const errors = watchErrors(page);
    await openCompare(page);

    const headers = await page.getByTestId("compare-table").getByRole("columnheader").allTextContents();
    expect(headers).toContain("Followers");
    expect(headers).toContain("Subscribers");
    expect(headers).not.toContain("Followers / subscribers");

    const instagram = rowFor(page, "Cosmetics.lk");
    await expect(instagram.getByTestId("compare-followers")).toHaveText("14K");
    await expect(instagram.getByTestId("compare-subscribers")).toHaveText("--");

    const tiktok = rowFor(page, "Blushme");
    await expect(tiktok.getByTestId("compare-followers")).toHaveText("9K");
    await expect(tiktok.getByTestId("compare-subscribers")).toHaveText("--");

    const facebook = rowFor(page, "Spa Ceylon");
    await expect(facebook.getByTestId("compare-followers")).toHaveText("20.5K");
    await expect(facebook.getByTestId("compare-subscribers")).toHaveText("--");

    const youtube = rowFor(page, "Glow Skin");
    await expect(youtube.getByTestId("compare-followers")).toHaveText("--");
    await expect(youtube.getByTestId("compare-subscribers")).toHaveText("51K");

    await assertNoErrors(errors, "the two-column Social KPI table");
  });

  test("sorting by subscribers keeps follower rows as missing values last", async ({ page }) => {
    await openCompare(page);
    await page.getByTestId("compare-sort-subscribers").click();

    await expect(page.getByTestId("compare-row").first()).toContainText("Glow Skin");
    const firstValues = await page.getByTestId("compare-row").first().evaluate((node) => ({
      followers: node.querySelector('[data-testid="compare-followers"]').textContent,
      subscribers: node.querySelector('[data-testid="compare-subscribers"]').textContent,
    }));
    expect(firstValues).toEqual({ followers: "--", subscribers: "51K" });
  });

  test("the table scrolls horizontally at 390x844 and stays readable", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await openCompare(page);
    const overflow = await page.getByTestId("compare-table-scroll").evaluate((node) => ({
      clientWidth: node.clientWidth,
      scrollWidth: node.scrollWidth,
    }));
    expect(overflow.scrollWidth).toBeGreaterThan(overflow.clientWidth);
    await expect(page.getByTestId("compare-table")).toBeVisible();
  });

  test("screenshots at 1440x900, 1024x768 and 390x844", async ({ page }) => {
    for (const viewport of [
      { width: 1440, height: 900 },
      { width: 1024, height: 768 },
      { width: 390, height: 844 },
    ]) {
      await page.setViewportSize(viewport);
      await openCompare(page);
      await expect(page.getByTestId("compare-row").first()).toBeVisible();
      await page.getByTestId("compare-table-scroll").scrollIntoViewIfNeeded();
      await page.waitForTimeout(100);
      await shot(page, "v4-g3", "social-kpi-columns");
    }
  });
});

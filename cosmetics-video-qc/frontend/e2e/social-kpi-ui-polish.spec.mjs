import { test, expect } from "@playwright/test";
import { installApiMocks, watchErrors, assertNoErrors } from "./support/mockApi.mjs";

const accounts = [
  { id: "c1", name: "Cosmetics.lk", platform: "tiktok" },
  { id: "c2", name: "Spa Ceylon", platform: "instagram" },
];

const cadence = (perWeek, reel, carousel, photo) => ({
  posts: Math.round(perWeek * 4),
  perWeek,
  targetPerWeek: 5,
  minimumPerWeek: 4,
  onTarget: perWeek >= 4,
  mix: { reel, carousel, photo, other: 0 },
});

const ownRows = [
  {
    account: "Cosmetics.lk",
    isOwn: true,
    platform: "tiktok",
    platformLabel: "TikTok",
    metric: "followers",
    series: [
      { month: "2026-10", value: 20500, change: null, percent: null },
      { month: "2026-11", value: 21200, change: 700, percent: 0.0341 },
      { month: "2026-12", value: 21300, change: 100, percent: 0.0047 },
    ],
    monthEnd: { month: "2026-12", value: 21300, change: 100 },
    monthEndValue: 21300,
    change: 100,
    changePercent: 0.0047,
    label: "Scraped (public)",
    imported: [],
    target: { target: 22000, achieved: 21300 / 22000, gap: -700 },
    cadence: cadence(4.5, 10, 4, 4),
    engagement: 0.032,
    boostCandidates: [
      {
        postId: "p1",
        account: "Cosmetics.lk",
        platform: "tiktok",
        url: "https://tiktok.com/@cosmeticslk/video/1",
        interactions: 1450,
        views: 18200,
        perView: 0.08,
        caption: "Holiday glow routine with Vitamin C serum",
      },
      {
        postId: "p2",
        account: "Cosmetics.lk",
        platform: "tiktok",
        url: null,
        interactions: 920,
        views: 9800,
        perView: 0.09,
        caption: "Post without external url",
      },
    ],
  },
];

const compareRows = [
  {
    ...ownRows[0],
    account: "Spa Ceylon",
    isOwn: false,
    platform: "instagram",
    platformLabel: "Instagram",
    monthEndValue: 32000,
    change: 600,
    engagement: 0.019,
    cadence: cadence(3.1, 5, 3, 4),
    boostCandidates: [],
  },
  ownRows[0],
  {
    ...ownRows[0],
    account: "Janet",
    isOwn: false,
    platform: "instagram",
    platformLabel: "Instagram",
    monthEndValue: 9400,
    change: -120,
    engagement: 0.048,
    cadence: cadence(2.2, 4, 2, 3),
    boostCandidates: [],
  },
];

const kpiPayload = {
  month: "2026-12",
  months: ["2026-10", "2026-11", "2026-12"],
  previousMonth: "2026-11",
  targetPerWeek: 5,
  rows: ownRows,
  compareRows,
  ownAccounts: 1,
  importCount: 0,
  generatedAt: "2026-12-03T00:00:00Z",
};

async function openKpi(page) {
  await installApiMocks(page, { competitors: accounts });
  await page.route(/\/api\/competitors\/kpi\?.*$/, (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(kpiPayload) }),
  );
  await page.goto("/competitors");
  await page.getByTestId("tab-social-kpi").click();
  await expect(page.getByTestId("social-kpi")).toBeVisible();
}

test.describe("Social KPI UI polish", () => {
  test("Boost Open post button has no underline, valid attrs, focusable, hidden without url", async ({ page }) => {
    const errors = watchErrors(page);
    await openKpi(page);

    const buttons = page.getByTestId("kpi-boost-open");
    await expect(buttons).toHaveCount(1);
    const btn = buttons.first();
    await expect(btn).toHaveText("Open post");
    await expect(btn).toHaveAttribute("href", "https://tiktok.com/@cosmeticslk/video/1");
    await expect(btn).toHaveAttribute("target", "_blank");
    await expect(btn).toHaveAttribute("rel", /noopener/);
    await expect(btn).toHaveAttribute("rel", /noreferrer/);
    await expect(btn).toHaveAttribute("aria-label", "Open post on TikTok");

    const checkNoUnderline = async () => {
      const dec = await btn.evaluate((el) => getComputedStyle(el).textDecorationLine);
      expect(dec).toBe("none");
    };
    await checkNoUnderline();
    await btn.hover();
    await checkNoUnderline();
    await btn.focus();
    await expect(btn).toBeFocused();
    await checkNoUnderline();

    const box = await btn.boundingBox();
    expect(box.height).toBeGreaterThanOrEqual(28);
    await assertNoErrors(errors, "Boost Open post button");
  });

  test("Chart tooltip anchors inside card, shows Nov/Dec details, supports keyboard and 390 touch pin", async ({ page }) => {
    const errors = watchErrors(page);
    await page.setViewportSize({ width: 1440, height: 900 });
    await openKpi(page);

    const card = page.getByTestId("kpi-chart").first();
    const cardBox = await card.boundingBox();
    const tooltip = page.getByTestId("forecast-tooltip");

    const novZone = page.locator('[data-testid="forecast-month-zone"][data-month="2026-11"]');
    await novZone.hover();
    await expect(tooltip).toBeVisible();
    await expect(tooltip).toContainText("November 2026");
    await expect(tooltip).toContainText("Cosmetics.lk · TikTok");
    await expect(tooltip).toContainText("21.2K (21,200)");
    await expect(tooltip).toContainText("No forecast set. Add a target below the chart.");
    await expect(tooltip).toContainText("vs previous month");

    const novTipBox = await tooltip.boundingBox();
    const novBarBox = await page.locator('[data-testid="forecast-bar-actual"][data-month="2026-11"]').boundingBox();
    expect(novTipBox.x).toBeGreaterThanOrEqual(cardBox.x - 1);
    expect(novTipBox.x + novTipBox.width).toBeLessThanOrEqual(cardBox.x + cardBox.width + 1);
    expect(novTipBox.y).toBeGreaterThanOrEqual(cardBox.y - 1);
    expect(novTipBox.y + novTipBox.height).toBeLessThanOrEqual(cardBox.y + cardBox.height + 1);
    const novTipCenter = novTipBox.x + novTipBox.width / 2;
    const novBarCenter = novBarBox.x + novBarBox.width / 2;
    expect(Math.abs(novTipCenter - novBarCenter)).toBeLessThan(150);

    const decZone = page.locator('[data-testid="forecast-month-zone"][data-month="2026-12"]');
    await decZone.hover();
    await expect(tooltip).toContainText("December 2026");
    await expect(tooltip).toContainText("21.3K (21,300)");
    await expect(tooltip).toContainText("22K (22,000)");
    await expect(tooltip).toContainText("97% of forecast");
    await expect(tooltip).toContainText("-700 vs forecast");
    await expect(tooltip).toContainText("+100 (+0.5%)");

    const decTipBox = await tooltip.boundingBox();
    expect(decTipBox.x).toBeGreaterThanOrEqual(cardBox.x - 1);
    expect(decTipBox.x + decTipBox.width).toBeLessThanOrEqual(cardBox.x + cardBox.width + 1);
    expect(decTipBox.y).toBeGreaterThanOrEqual(cardBox.y - 1);
    expect(decTipBox.y + decTipBox.height).toBeLessThanOrEqual(cardBox.y + cardBox.height + 1);

    await novZone.focus();
    await expect(tooltip).toContainText("November 2026");
    await page.keyboard.press("ArrowRight");
    await expect(tooltip).toContainText("December 2026");
    await page.keyboard.press("ArrowLeft");
    await expect(tooltip).toContainText("November 2026");
    await page.keyboard.press("Escape");
    await expect(tooltip).toHaveCount(0);

    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(80);
    await decZone.click();
    await expect(tooltip).toBeVisible();
    await expect(tooltip).toHaveAttribute("role", "status");
    const mobileCardBox = await card.boundingBox();
    const mobileTipBox = await tooltip.boundingBox();
    expect(mobileTipBox.x).toBeGreaterThanOrEqual(mobileCardBox.x - 1);
    expect(mobileTipBox.x + mobileTipBox.width).toBeLessThanOrEqual(mobileCardBox.x + mobileCardBox.width + 1);
    expect(mobileTipBox.x).toBeGreaterThanOrEqual(0);
    expect(mobileTipBox.x + mobileTipBox.width).toBeLessThanOrEqual(390);
    await page.keyboard.press("Escape");
    await expect(tooltip).toHaveCount(0);

    await assertNoErrors(errors, "ForecastBars tooltip polish");
  });

  test("Compare sortable headers have no underline, flip aria-sort/icon, hover style, sort rows", async ({ page }) => {
    const errors = watchErrors(page);
    await openKpi(page);
    await page.getByTestId("kpi-view-compare").click();
    await expect(page.getByTestId("compare-table")).toBeVisible();

    const sortButtons = page.locator('[data-testid^="compare-sort-"]');
    const count = await sortButtons.count();
    // Format mix was removed from the compare table, leaving 7 sortable headers.
    expect(count).toBe(7);
    for (let i = 0; i < count; i += 1) {
      const dec = await sortButtons.nth(i).evaluate((el) => getComputedStyle(el).textDecorationLine);
      expect(dec).toBe("none");
    }

    const followersTh = page.locator("th", { has: page.getByTestId("compare-sort-followers") });
    await expect(followersTh).toHaveAttribute("aria-sort", "descending");

    const engBtn = page.getByTestId("compare-sort-engagement");
    const engTh = page.locator("th", { has: engBtn });
    await expect(engTh).toHaveAttribute("aria-sort", "none");

    const bgBefore = await engBtn.evaluate((el) => getComputedStyle(el).backgroundColor);
    await engBtn.hover();
    await expect(engBtn).not.toHaveCSS("background-color", bgBefore);

    await engBtn.click();
    await expect(engTh).toHaveAttribute("aria-sort", "descending");
    await expect(engBtn).toHaveAttribute("data-sort-dir", "desc");
    await expect(followersTh).toHaveAttribute("aria-sort", "none");
    await expect(page.getByTestId("compare-row").first()).toContainText("Janet");

    await engBtn.click();
    await expect(engTh).toHaveAttribute("aria-sort", "ascending");
    await expect(engBtn).toHaveAttribute("data-sort-dir", "asc");
    await expect(page.getByTestId("compare-row").first()).toContainText("Spa Ceylon");

    await assertNoErrors(errors, "Compare sortable headers");
  });

  test("screenshots at 1440, 820 and 390 of chart tooltip, boost cards and compare headers", async ({ page }) => {
    for (const viewport of [
      { width: 1440, height: 900 },
      { width: 820, height: 900 },
      { width: 390, height: 844 },
    ]) {
      await page.setViewportSize(viewport);
      await openKpi(page);

      const decZone = page.locator('[data-testid="forecast-month-zone"][data-month="2026-12"]');
      await decZone.click();
      await expect(page.getByTestId("forecast-tooltip")).toBeVisible();
      await page.getByTestId("kpi-chart").first().scrollIntoViewIfNeeded();
      await page.waitForTimeout(80);
      await page.screenshot({
        path: `test-results/screens/social-kpi-polish/chart-tooltip-${viewport.width}.png`,
        animations: "disabled",
      });
      await page.keyboard.press("Escape");

      await page.getByTestId("kpi-boost").scrollIntoViewIfNeeded();
      await page.waitForTimeout(80);
      await page.screenshot({
        path: `test-results/screens/social-kpi-polish/boost-cards-${viewport.width}.png`,
        animations: "disabled",
      });

      await page.getByTestId("kpi-view-compare").click();
      await expect(page.getByTestId("compare-table")).toBeVisible();
      await page.getByTestId("compare-table-scroll").scrollIntoViewIfNeeded();
      await page.waitForTimeout(80);
      await page.screenshot({
        path: `test-results/screens/social-kpi-polish/compare-headers-${viewport.width}.png`,
        animations: "disabled",
      });
    }
  });
});

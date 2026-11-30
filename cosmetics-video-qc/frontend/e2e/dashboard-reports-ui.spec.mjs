/**
 * Dashboard "Recent Video Quality Reports" — layout stability, presentation only.
 *
 * A 100+ character filename used to squeeze the right block: the verdict badge
 * wrapped onto two lines with a torn border and the "N Must-Fix • N
 * Recommended" text wrapped too. This spec pins the fix at every width:
 *
 *   - every verdict badge is one line, height <= 26px, and never overlaps the
 *     file name;
 *   - the long name is ellipsised and does not widen the card;
 *   - the counts text stays on one line;
 *   - there is no horizontal document overflow;
 *   - short and long rows are the same height at >= 768px.
 *
 * Runs on the fake/mock harness (installApiMocks + a routed /api/dashboard);
 * no live Supabase, worker or Apify data is involved.
 */
import { test, expect } from "@playwright/test";
import { installApiMocks } from "./support/mockApi.mjs";

const WIDTHS = [1440, 1024, 768, 390];

const json = (body, status = 200) => ({
  status,
  contentType: "application/json",
  body: JSON.stringify(body),
});

const LONG_NAME = "AQPu1XPTPUf7IGuxPxuGfdaCZeQ2agihEGzzE-ojoMujGTy0FXEWQqwuAB4G3pN_8mi_g5RauWwk6ADBzJVUsjc9APTB66PVCPxSoxV7U-rXsQ.mp4";

const report = (index, filename, verdict, mustFix, recommended, status = "completed") => ({
  id: `ui-report-${index}`,
  videoId: `video-${index}-0000-0000-0000-000000000000`,
  filename,
  verdict,
  status,
  mustFix,
  recommended,
  date: "2026-11-20T10:30:00Z",
});

const REPORTS = [
  report(1, "short-pass.mp4", "READY", 0, 0),
  report(2, "needs-fixes.mp4", "NEEDS_FIXES", 3, 2),
  report(3, LONG_NAME, "STRATEGIC_REVIEW", 0, 0),
  report(4, "unknown-verdict.mp4", "SOMETHING_NEW", 0, 1),
  report(5, "zero-fix-rows.mp4", "NEEDS_FIXES", 0, 4, "degraded"),
];

const DASHBOARD = {
  videosAnalyzed: 128,
  mustFixRate: "6.2%",
  avgQcScore: "82%",
  calibrationMape: "--",
  asOf: "2026-11-20T11:00:00Z",
  presenters: [],
  leaderboard: { rows: [], total: 0, accounts: 0, metric: "followers", metricLabel: "Followers", platform: "all" },
  recentReports: REPORTS,
};

async function openDashboard(page) {
  await installApiMocks(page);
  // Playwright uses the LAST matching handler, so these must come after the mocks.
  await page.route(/\/api\/dashboard\/growth(\?.*)?$/, (route) => route.fulfill(json({})));
  await page.route(/\/api\/dashboard(\?.*)?$/, (route) => route.fulfill(json(DASHBOARD)));
  await page.goto("/");
  await expect(page.getByTestId("dash-report-row").first()).toBeVisible();
}

test.describe("dashboard recent reports layout", () => {
  test("verdict badges, counts and long names never break the row", async ({ page }) => {
    await openDashboard(page);

    for (const width of WIDTHS) {
      await page.setViewportSize({ width, height: 900 });
      await page.waitForTimeout(150);

      const rows = page.getByTestId("dash-report-row");
      await expect(rows).toHaveCount(REPORTS.length);

      const heights = [];
      for (let index = 0; index < REPORTS.length; index += 1) {
        const row = rows.nth(index);
        const badge = row.getByTestId("dash-report-badge");
        const name = row.getByTestId("dash-report-name");
        const counts = row.getByTestId("dash-report-counts");

        const badgeBox = await badge.boundingBox();
        const nameBox = await name.boundingBox();
        const rowBox = await row.boundingBox();
        heights.push(Math.round(rowBox.height));

        // One line, and the badge cannot grow past a single label line.
        expect(badgeBox.height, `badge height on row ${index} at ${width}`).toBeLessThanOrEqual(26);
        expect(await badge.evaluate((element) => getComputedStyle(element).whiteSpace)).toBe("nowrap");
        // `inline-flex` blockifies to `flex` as a flex item; either way the badge
        // is a flex container that lays its icon and label on one line.
        expect(await badge.evaluate((element) => getComputedStyle(element).display)).toContain("flex");

        // Badge and counts each stay on one line.
        expect(await counts.evaluate((element) => getComputedStyle(element).whiteSpace)).toBe("nowrap");
        const countsBox = await counts.boundingBox();
        const countsLineHeight = await counts.evaluate((element) => parseFloat(getComputedStyle(element).lineHeight)
          || parseFloat(getComputedStyle(element).fontSize) * 1.5);
        expect(countsBox.height, `counts wrap on row ${index} at ${width}`).toBeLessThan(countsLineHeight * 2);

        // The badge never sits on top of the filename.
        const overlaps = !(
          badgeBox.x + badgeBox.width <= nameBox.x + 0.5
          || badgeBox.x >= nameBox.x + nameBox.width - 0.5
          || badgeBox.y + badgeBox.height <= nameBox.y + 0.5
          || badgeBox.y >= nameBox.y + nameBox.height - 0.5
        );
        expect(overlaps, `badge overlaps the name on row ${index} at ${width}`).toBe(false);
      }

      // The long-name row (index 2) is the same height as the short rows on
      // desktop/tablet. Below 640px the row is allowed to stack.
      if (width >= 768) {
        const unique = new Set(heights);
        expect(unique.size, `row heights at ${width}: ${heights.join(",")}`).toBe(1);
      }

      // The two count cells line up vertically from row to row: every row's
      // Must-Fix column and Recommended column start at the same x.
      const columns = await page.evaluate(() =>
        [...document.querySelectorAll('[data-testid="dash-report-counts"]')].map((el) => {
          const [fix, rec] = el.children;
          return [Math.round(fix.getBoundingClientRect().x), Math.round(rec.getBoundingClientRect().x)];
        }),
      );
      expect(columns.length).toBe(REPORTS.length);
      expect(new Set(columns.map(([fix]) => fix)).size, `Must-Fix column at ${width}: ${JSON.stringify(columns)}`).toBe(1);
      expect(new Set(columns.map(([, rec]) => rec)).size, `Recommended column at ${width}: ${JSON.stringify(columns)}`).toBe(1);

      // The long name is ellipsised, not overflowing.
      const longName = page.getByTestId("dash-report-name").nth(2);
      await expect(longName).toHaveAttribute("title", LONG_NAME);
      const clipped = await longName.evaluate((element) => element.scrollWidth > element.clientWidth + 1);
      expect(clipped, `long name is ellipsised at ${width}`).toBe(true);

      // Nothing overflows the document horizontally, and the card keeps its width.
      const metrics = await page.evaluate(() => ({
        documentWidth: document.documentElement.scrollWidth,
        viewport: window.innerWidth,
      }));
      expect(metrics.documentWidth).toBeLessThanOrEqual(metrics.viewport + 1);

      const card = page.locator("div.glass-panel", {
        has: page.getByRole("heading", { name: "Recent Video Quality Reports" }),
      }).last();
      const cardBox = await card.boundingBox();
      const rowBox = await rows.first().boundingBox();
      expect(rowBox.width).toBeLessThanOrEqual(cardBox.width);
    }
  });

  test("each verdict tone keeps its label, icon and tone attribute", async ({ page }) => {
    await openDashboard(page);
    await page.setViewportSize({ width: 1440, height: 900 });

    const badges = page.getByTestId("dash-report-badge");
    const expected = [
      ["Passed", "pass"],
      ["Needs fixes", "fail"],
      ["Checks suggested", "warn"],
      ["SOMETHING_NEW", "neutral"],
      ["Needs fixes", "fail"],
    ];
    for (let index = 0; index < expected.length; index += 1) {
      const badge = badges.nth(index);
      await expect(badge).toHaveAttribute("data-tone", expected[index][1]);
      await expect(badge).toContainText(expected[index][0]);
      // Colour is never the only signal: a decorative icon accompanies the text.
      expect(await badge.locator("svg").count()).toBe(1);
    }
  });
});

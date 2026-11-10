/**
 * P16 — leaderboard UI fixes.
 *
 * Covers: the expanded "All" row really has platform tabs, chips and per-reel platforms;
 * the "Show all" header has no overlapping or clipped cells at 1366 and 1918; the Rank by
 * option labels stay on one line; and the three required screenshots per viewport.
 *
 * The fixture is built from per-platform rows through aggregateByAccount(), exactly like
 * /api/dashboard does, so the old pre-aggregated "All" rows cannot hide these bugs again.
 */
import { test, expect } from "@playwright/test";
import { installApiMocks, watchErrors, assertNoErrors } from "./support/mockApi.mjs";
import { P16_DASHBOARD_RESPONSE } from "./support/fixtures.mjs";
import { shot } from "./support/shots.mjs";

const json = (body) => ({ status: 200, contentType: "application/json", body: JSON.stringify(body) });

async function openBoard(page) {
  await installApiMocks(page);
  // Last matching handler wins, so this comes after installApiMocks.
  await page.route(/\/api\/dashboard\/growth(\?.*)?$/, (route) => route.fulfill(json({ windows: {}, postsWithHistory: 0 })));
  await page.route(/\/api\/dashboard(\?.*)?$/, (route) => route.fulfill(json(P16_DASHBOARD_RESPONSE)));
  await page.goto("/");
  const card = page.getByTestId("leaderboard-card");
  await expect(card).toBeVisible();
  await expect(page.getByTestId("leaderboard-row").first()).toBeVisible();
  return card;
}

async function openFirstRow(page) {
  const row = page.getByTestId("leaderboard-row").first();
  await row.scrollIntoViewIfNeeded();
  await row.click();
  await expect(page.getByTestId("leaderboard-detail")).toHaveCount(1);
}

async function openModal(page) {
  const opener = page.getByTestId("leaderboard-show-all");
  await opener.scrollIntoViewIfNeeded();
  await opener.click();
  await expect(page.getByTestId("leaderboard-modal")).toBeVisible();
}

async function headerGeometry(page) {
  return page.getByTestId("leaderboard-table-head-cell").evaluateAll((nodes) =>
    nodes.map((node) => {
      const rect = node.getBoundingClientRect();
      return {
        label: node.textContent,
        scrollWidth: node.scrollWidth,
        clientWidth: node.clientWidth,
        left: rect.left,
        right: rect.right,
        top: rect.top,
        bottom: rect.bottom,
      };
    }),
  );
}

test.describe("P16 leaderboard", () => {
  test("the expanded All row has tabs, chips and per-reel platforms", async ({ page }) => {
    const errors = watchErrors(page);
    await openBoard(page);
    await openFirstRow(page);

    // The old bug: the aggregated row had no matching platform rows, so no tabs/chips.
    const tabs = page.getByTestId("leaderboard-detail").getByRole("tab");
    await expect(tabs).toHaveCount(4); // All platforms + TikTok + Instagram + Facebook
    await expect(page.getByTestId("leaderboard-platform-tab-all")).toHaveAttribute("aria-selected", "true");
    for (const platform of ["tiktok", "instagram", "facebook"]) {
      await expect(page.getByTestId(`leaderboard-platform-tab-${platform}`)).toBeVisible();
    }

    const chips = page.getByTestId("leaderboard-platform-chips");
    await expect(chips).toContainText("TikTok");
    await expect(chips).toContainText("Instagram");
    await expect(chips).toContainText("Facebook");

    // Each reel row shows the reel's own platform, never "All platforms".
    await page.getByTestId("leaderboard-platform-tab-tiktok").click();
    const reels = page.getByTestId("leaderboard-top-reel");
    await expect(reels.first()).toBeVisible();
    const count = await reels.count();
    for (let index = 0; index < count; index += 1) {
      await expect(reels.nth(index)).toHaveAttribute("data-platform", "tiktok");
      await expect(reels.nth(index).getByTestId("leaderboard-top-reel-platform")).toHaveText("TikTok");
    }

    await page.getByTestId("leaderboard-platform-tab-instagram").click();
    await expect(page.getByTestId("leaderboard-top-reel").first()).toHaveAttribute("data-platform", "instagram");
    await expect(page.getByTestId("leaderboard-top-reel").first().getByTestId("leaderboard-top-reel-platform")).toHaveText("Instagram");
    await assertNoErrors(errors, "the expanded leaderboard row");
  });

  for (const viewport of [{ width: 1366, height: 900 }, { width: 1918, height: 1080 }]) {
    test(`the Show all header never clips or overlaps at ${viewport.width}`, async ({ page }) => {
      await page.setViewportSize(viewport);
      await openBoard(page);
      await openModal(page);

      const cells = await headerGeometry(page);
      expect(cells.length).toBeGreaterThanOrEqual(9);
      for (const cell of cells) {
        expect(cell.scrollWidth, `${cell.label} is clipped`).toBeLessThanOrEqual(cell.clientWidth + 1);
      }
      for (let first = 0; first < cells.length; first += 1) {
        for (let second = first + 1; second < cells.length; second += 1) {
          const a = cells[first];
          const b = cells[second];
          const overlaps = a.left < b.right - 0.5 && b.left < a.right - 0.5;
          expect(overlaps, `${a.label} overlaps ${b.label}`).toBe(false);
        }
      }
      // No fixed sidebar (or anything else) may sit on top of a header cell.
      const obscured = await page.evaluate(() => {
        const headers = [...document.querySelectorAll('[data-testid="leaderboard-table-head-cell"]')];
        return headers
          .filter((cell) => {
            const rect = cell.getBoundingClientRect();
            const top = document.elementFromPoint(rect.left + 2, rect.top + rect.height / 2);
            return !top || !cell.contains(top);
          })
          .map((cell) => cell.textContent);
      });
      expect(obscured).toEqual([]);
      // "Median views" is a fixed column and appears once; the selected metric is highlighted
      // rather than appended as a second copy.
      const median = cells.filter((cell) => cell.label.startsWith("Median views"));
      expect(median).toHaveLength(1);
      await expect(page.getByTestId("leaderboard-table-head").getByTestId("leaderboard-table-head-cell").filter({ hasText: "Median views" })).toHaveCount(1);
      await expect(page.locator('[data-testid="leaderboard-table-head-cell"][data-active="true"]')).toHaveCount(1);
    });
  }

  test("Rank by option labels stay on one line", async ({ page }) => {
    await openBoard(page);
    await page.getByTestId("leaderboard-metric").click();
    await expect(page.getByTestId("leaderboard-metric-listbox")).toBeVisible();

    for (const label of ["Follower growth", "Posts per week"]) {
      const option = page.getByTestId("rank-option").filter({ hasText: label });
      await expect(option).toHaveCount(1);
      const text = option.locator("span").first();
      const metrics = await text.evaluate((node) => {
        const style = getComputedStyle(node);
        const rect = node.getBoundingClientRect();
        return {
          whiteSpace: style.whiteSpace,
          fontSize: Number.parseFloat(style.fontSize),
          height: rect.height,
          fits: node.scrollWidth <= node.clientWidth + 1,
        };
      });
      expect(metrics.whiteSpace).toBe("nowrap");
      expect(metrics.fits, `${label} overflows its label column`).toBe(true);
      expect(metrics.height).toBeLessThan(metrics.fontSize * 1.8);
    }

    // The listbox itself is the wider target (about 380px, never wider than the viewport).
    const listbox = await page.getByTestId("leaderboard-metric-listbox").boundingBox();
    expect(listbox.width).toBeGreaterThanOrEqual(360);
    expect(listbox.width).toBeLessThanOrEqual(390);
  });

  test("screenshots at 1366, 1918 and 390", async ({ page }) => {
    for (const viewport of [{ width: 1366, height: 900 }, { width: 1918, height: 1080 }]) {
      await page.setViewportSize(viewport);
      await openBoard(page);
      await page.getByTestId("leaderboard-metric").click();
      await shot(page, "p16", "dropdown-open");
      await page.keyboard.press("Escape");
      await openFirstRow(page);
      await shot(page, "p16", "row-expanded");
      await page.getByTestId("leaderboard-row").first().click();
      await openModal(page);
      await shot(page, "p16", "modal-open");
      await page.getByTestId("leaderboard-modal-close").click();
      await expect(page.getByTestId("leaderboard-modal")).toHaveCount(0);
    }

    await page.setViewportSize({ width: 390, height: 844 });
    await openBoard(page);
    await page.getByTestId("leaderboard-metric").click();
    await shot(page, "p16", "dropdown-open");
    await page.keyboard.press("Escape");
    await openFirstRow(page);
    await shot(page, "p16", "row-expanded");
    await page.getByTestId("leaderboard-row").first().click();
    await openModal(page);
    await shot(page, "p16", "modal-open");
  });
});

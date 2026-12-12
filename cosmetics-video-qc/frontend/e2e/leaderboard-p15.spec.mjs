/**
 * P15 — the Presenter & Talent leaderboard fixes.
 *
 * Covers: readable listbox + keyboard selection, the "Show all" modal (focus trap, Esc,
 * focus return), single-open accordion, a card height that does not change on expand, the
 * all-rows list (and the fixed 520px list when stacked), NULL values as "--", the 30-day
 * reels headline, and the equal-height dashboard cards.
 */
import { test, expect } from "@playwright/test";
import { installApiMocks, watchErrors, assertNoErrors } from "./support/mockApi.mjs";
import {
  P15_DASHBOARD_RESPONSE,
  P15_FEW_DASHBOARD_RESPONSE,
  P15_MANY_DASHBOARD_RESPONSE,
  P15_HUGE_DASHBOARD_RESPONSE,
} from "./support/fixtures.mjs";

import { shot } from "./support/shots.mjs";

const json = (body) => ({ status: 200, contentType: "application/json", body: JSON.stringify(body) });

async function openBoard(page, response = P15_DASHBOARD_RESPONSE) {
  await installApiMocks(page);
  // Last matching handler wins, so this comes after installApiMocks.
  await page.route(/\/api\/dashboard\/growth(\?.*)?$/, (route) => route.fulfill(json({ windows: {}, postsWithHistory: 0 })));
  await page.route(/\/api\/dashboard(\?.*)?$/, (route) => route.fulfill(json(response)));
  await page.goto("/");
  const card = page.getByTestId("leaderboard-card");
  await expect(card).toBeVisible();
  await expect(page.getByTestId("leaderboard-row").first()).toBeVisible();
  return card;
}

async function cards(page) {
  return {
    left: await page.getByTestId("leaderboard-card").boundingBox(),
    right: await page.getByTestId("forecast-card").boundingBox(),
  };
}

test.describe("P15 leaderboard", () => {
  test("the Rank by listbox is readable and keyboard operable", async ({ page }) => {
    const errors = watchErrors(page);
    await openBoard(page);
    const button = page.getByTestId("leaderboard-metric");
    await expect(button).toHaveAttribute("aria-expanded", "false");

    await button.click();
    await expect(button).toHaveAttribute("aria-expanded", "true");
    const listbox = page.getByTestId("leaderboard-metric-listbox");
    await expect(listbox).toBeVisible();
    const options = page.getByTestId("rank-option");
    await expect(options.first()).toContainText("Audience (followers + subscribers)");
    // Each option is a compact one-line label with no description text.
    await expect(options.nth(1)).toContainText("Median views");
    await expect(options.nth(1)).not.toContainText("Typical post");

    // The option text is readable against its own background (the original white-on-white bug).
    const colors = await options.first().evaluate((node) => {
      const style = getComputedStyle(node);
      let background = "rgba(0, 0, 0, 0)";
      let current = node;
      while (current && background === "rgba(0, 0, 0, 0)") {
        background = getComputedStyle(current).backgroundColor;
        current = current.parentElement;
      }
      return { color: style.color, background };
    });
    expect(colors.color).not.toBe(colors.background);
    expect(colors.background).not.toMatch(/255,\s*255,\s*255/);

    // ArrowDown + End move the active option; Enter selects it.
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("End");
    await expect(button).toHaveAttribute("aria-activedescendant", /-8$/);
    await page.keyboard.press("Enter");
    await expect(button).toHaveAttribute("aria-expanded", "false");
    await expect(button).toContainText("Posts per week");
    await assertNoErrors(errors, "the Rank by listbox");
  });

  test("Esc closes the listbox without changing the metric", async ({ page }) => {
    await openBoard(page);
    const button = page.getByTestId("leaderboard-metric");
    await button.click();
    await expect(page.getByTestId("leaderboard-metric-listbox")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("leaderboard-metric-listbox")).toHaveCount(0);
    await expect(button).toContainText("Audience (followers + subscribers)");
  });

  test("one row open at a time, and the card height does not change", async ({ page }) => {
    const errors = watchErrors(page);
    const card = await openBoard(page);
    const before = await card.boundingBox();
    const list = page.getByTestId("leaderboard-rows");
    const listBefore = await list.boundingBox();

    const rows = page.getByTestId("leaderboard-row");
    await rows.nth(0).click();
    await expect(page.getByTestId("leaderboard-detail")).toHaveCount(1);
    const after = await card.boundingBox();
    expect(Math.abs((after?.height ?? 0) - (before?.height ?? 0))).toBeLessThanOrEqual(1);

    // Opening another row closes the first: the accordion never stacks.
    await rows.nth(1).click();
    await expect(page.getByTestId("leaderboard-detail")).toHaveCount(1);
    await expect(rows.nth(0)).toHaveAttribute("aria-expanded", "false");
    await expect(rows.nth(1)).toHaveAttribute("aria-expanded", "true");

    // The list scrolls inside its own height, and opening a row never resizes the list.
    const listAfter = await list.boundingBox();
    expect(Math.abs((listAfter?.height ?? 0) - (listBefore?.height ?? 0))).toBeLessThanOrEqual(1);
    await assertNoErrors(errors, "the accordion");
  });

  test("stacked cards keep the fixed 520px list at 1180 and below", async ({ page }) => {
    await page.setViewportSize({ width: 1024, height: 768 });
    await openBoard(page);
    const listHeight = await page.getByTestId("leaderboard-rows").evaluate((node) => node.getBoundingClientRect().height);
    expect(Math.abs(listHeight - 520)).toBeLessThanOrEqual(1);
    const scrollsInside = await page.getByTestId("leaderboard-rows").evaluate((node) => node.scrollHeight > node.clientHeight);
    expect(scrollsInside).toBe(true);
  });

  test("17 accounts are all listed in the card with no Show all button", async ({ page }) => {
    const errors = watchErrors(page);
    await openBoard(page, P15_MANY_DASHBOARD_RESPONSE);
    await expect(page.getByTestId("leaderboard-row")).toHaveCount(17);
    await expect(page.getByTestId("leaderboard-show-all")).toHaveCount(0);
    await assertNoErrors(errors, "the 17-account board");
  });

  test("55 accounts show 50 rows, a Show all (55) button and all 55 in the dialog", async ({ page }) => {
    const errors = watchErrors(page);
    await openBoard(page, P15_HUGE_DASHBOARD_RESPONSE);
    await expect(page.getByTestId("leaderboard-row")).toHaveCount(50);
    const opener = page.getByTestId("leaderboard-show-all");
    await expect(opener).toContainText("Show all (55)");
    await opener.click();
    await expect(page.getByTestId("leaderboard-modal")).toBeVisible();
    await expect(page.getByTestId("leaderboard-all-row")).toHaveCount(55);
    await assertNoErrors(errors, "the 55-account board");
  });

  test("12 accounts are all shown with no Show all button", async ({ page }) => {
    await openBoard(page);
    await expect(page.getByTestId("leaderboard-row")).toHaveCount(12);
    await expect(page.getByTestId("leaderboard-show-all")).toHaveCount(0);
  });

  test("5 accounts show without Show all or layout break", async ({ page }) => {
    await openBoard(page, P15_FEW_DASHBOARD_RESPONSE);
    await expect(page.getByTestId("leaderboard-row")).toHaveCount(5);
    await expect(page.getByTestId("leaderboard-show-all")).toHaveCount(0);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow).toBeLessThanOrEqual(1);
  });

  test("both cards are equal height with and without Where we stand", async ({ page }) => {
    const withoutStand = {
      ...P15_MANY_DASHBOARD_RESPONSE,
      leaderboard: {
        ...P15_MANY_DASHBOARD_RESPONSE.leaderboard,
        rows: P15_MANY_DASHBOARD_RESPONSE.leaderboard.rows.map((row) => ({ ...row, isOwn: false })),
      },
    };
    for (const viewport of [{ width: 1440, height: 900 }, { width: 1280, height: 800 }]) {
      await page.setViewportSize(viewport);
      for (const [label, response] of [["with Where we stand", P15_MANY_DASHBOARD_RESPONSE], ["without Where we stand", withoutStand]]) {
        await openBoard(page, response);
        await expect(page.getByTestId("where-we-stand")).toHaveCount(label === "with Where we stand" ? 1 : 0);
        await page.waitForTimeout(100);
        const boxes = await cards(page);
        const left = boxes.left?.height ?? 0;
        const right = boxes.right?.height ?? 0;
        expect(Math.abs(left - right), `${label} at ${viewport.width}x${viewport.height}`).toBeLessThanOrEqual(2);
      }
    }
  });

  test("the stat grid shows -- for unknown values and the top reels as rows", async ({ page }) => {
    await openBoard(page);
    await page.getByTestId("leaderboard-row").first().click();
    // The account row opens on its first platform tab; the Instagram tab has the NULLs.
    await page.getByTestId("leaderboard-platform-tab-instagram").click();
    const stats = page.getByTestId("leaderboard-stats");
    await expect(stats).toContainText("Median views");
    await expect(stats).toContainText("Engagement / follower");

    // Cosmetics.lk has unknown comments and shares: "--" with the tooltip, never 0.
    const cells = stats.getByTestId("stat-cell");
    const comments = cells.filter({ hasText: "Avg comments" });
    await expect(comments).toContainText("--");
    await expect(comments).toContainText("Avg comments");
    const tooltip = await comments.locator("[title]").first().getAttribute("title");
    expect(tooltip).toBe("Not reported by the platform or not captured yet");
    await expect(stats).not.toContainText("Avg comments 0");

    const reels = page.getByTestId("leaderboard-top-reels");
    await expect(reels).toBeVisible();
    const caption = reels.locator("a").first();
    await expect(caption).toHaveAttribute("aria-label", /Open this .* reel/);
  });

  test("platform tabs drive the per-platform grid", async ({ page }) => {
    await openBoard(page);
    await page.getByTestId("leaderboard-row").first().click();
    await expect(page.getByTestId("leaderboard-platform-chips")).toContainText("TikTok");
    await page.getByTestId("leaderboard-platform-tab-instagram").click();
    await expect(page.getByTestId("leaderboard-platform-tab-instagram")).toHaveAttribute("aria-selected", "true");
  });

  test("Show all opens a modal with a search box, a focus trap and Esc", async ({ page }) => {
    const errors = watchErrors(page);
    await openBoard(page, P15_HUGE_DASHBOARD_RESPONSE);
    const opener = page.getByTestId("leaderboard-show-all");
    await expect(opener).toContainText("Show all (55)");
    await opener.click();

    const modal = page.getByTestId("leaderboard-modal");
    await expect(modal).toBeVisible();
    await expect(modal).toHaveAttribute("aria-modal", "true");
    await expect(page.getByTestId("leaderboard-table-head")).toContainText("Median views");
    await expect(page.locator("body")).toHaveCSS("overflow", "hidden");

    // Search narrows the table.
    await page.getByTestId("leaderboard-search").fill("janet");
    await expect(page.getByTestId("leaderboard-all-row")).toHaveCount(1);
    await page.getByTestId("leaderboard-search").fill("");

    // Focus trap: Shift+Tab from the first control wraps to the last.
    await page.getByTestId("leaderboard-modal-close").focus();
    await page.keyboard.press("Shift+Tab");
    const inside = await page.evaluate(() => Boolean(document.activeElement?.closest("[data-testid='leaderboard-modal']")));
    expect(inside).toBe(true);

    await page.keyboard.press("Escape");
    await expect(page.getByTestId("leaderboard-modal")).toHaveCount(0);
    await expect(opener).toBeFocused();
    await assertNoErrors(errors, "the Show all modal");
  });

  test("screenshots at 1440x900, 1280x800, 1024x768 and 390x844", async ({ page }) => {
    for (const viewport of [
      { width: 1440, height: 900 },
      { width: 1280, height: 800 },
      { width: 1024, height: 768 },
      { width: 390, height: 844 },
    ]) {
      await page.setViewportSize(viewport);
      await openBoard(page, P15_MANY_DASHBOARD_RESPONSE);
      await page.locator(".dashboard-split").scrollIntoViewIfNeeded();
      await page.waitForTimeout(100);
      await shot(page, "p34-dashboard-split", "dashboard-split");
    }
  });
});

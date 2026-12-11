import { test, expect } from "@playwright/test";

import { installProductIntelMocks } from "./support/productIntelMock.mjs";

/**
 * Brand Presence.
 *
 * CHECKPOINT 15 A2/A3/A4 replaced the design these tests were written against, so
 * they are updated to the behaviour the owner asked for. What each still proves is
 * preserved:
 *
 *   * the matrix opens a brand panel with ranked stores and real prices;
 *   * a cell still reads "in stock / total" and the legend still explains it —
 *     the legend lives behind the info icon, so the test opens it;
 *   * the default view is no longer "priority brands"; it is "carried by at least one
 *     competitor", with everything else in one collapsed group. The old
 *     "Show all brands" control is replaced by that group plus the group=all view.
 */

test("brand presence matrix opens a brand panel with ranked stores and prices", async ({ page }) => {
  await installProductIntelMocks(page);
  await page.goto("/product-intel?tab=brands");
  await expect(page.getByTestId("brands-matrix")).toBeVisible();
  await page.getByTestId("brand-row-cerave").getByRole("button", { name: /CeraVe/ }).click();
  await expect(page.getByTestId("brand-detail")).toBeVisible();
  // Stores are ranked, ours is marked, and the split is stated.
  await expect(page.getByTestId("brand-detail")).toContainText("#1 cosmetics.lk (us)");
  await expect(page.getByTestId("brand-detail")).toContainText("in stock");
  await expect(page.getByText("CeraVe SA Smoothing Cleanser 473ml").first()).toBeVisible();
  await expect(page.getByText(/LKR/).first()).toBeVisible();
});

test("a cell reads in stock / total, and the legend explains it", async ({ page }) => {
  await installProductIntelMocks(page);
  await page.goto("/product-intel?tab=brands");

  // No legend text on screen: the explanation is behind the icon only.
  await expect(page.getByTestId("brands-legend")).toHaveText("");
  await expect(page.getByRole("dialog", { name: "How to read this table" })).toHaveCount(0);
  await page.getByTestId("brands-legend-info").click();
  const pop = page.getByRole("dialog", { name: "How to read this table" });
  await expect(pop).toBeVisible();
  await expect(pop).toContainText("in stock / total products");
  await expect(pop).toContainText("hover a cell to see which");

  const row = page.getByTestId("brand-row-cerave");
  await expect(row).toContainText("1 / 1");
});

test("the default view is competitor presence, and the empty brands are one collapsed group", async ({ page }) => {
  await installProductIntelMocks(page);
  await page.goto("/product-intel?tab=brands");

  // CeraVe and LA Girl are both listed by a competitor, so both are in the default
  // view, ordered by competitor reach.
  await expect(page.getByTestId("brand-row-cerave")).toBeVisible();
  await expect(page.getByTestId("brand-row-lagirl")).toBeVisible();

  // "Our Own Brand" is carried ONLY by us, so it is not in the default table. It is
  // counted in the collapsed group instead — this is the all-dashes shape the owner
  // reported and it must not occupy a row here.
  await expect(page.getByTestId("brand-row-ourown")).toHaveCount(0);
  const group = page.getByTestId("brands-none-group");
  await expect(group).toBeVisible();
  await expect(group).toContainText("Not found at any competitor");

  // Expanding the group shows exactly those brands.
  await group.click();
  await expect(page.getByTestId("brand-row-ourown")).toBeVisible();
  // And there is a way back.
  await expect(page.getByTestId("brands-back-group")).toBeVisible();

  // A clean search across everything still finds it, which is the "still searchable"
  // requirement.
  await page.goto("/product-intel?tab=brands&group=all&q=Our+Own");
  await expect(page.getByTestId("brand-row-ourown")).toBeVisible();
});

test("only competitor columns and brands we carry are listed", async ({ page }) => {
  await installProductIntelMocks(page);
  // A stale link to the removed filter changes nothing.
  await page.goto("/product-intel?tab=brands&carried=no");
  await expect(page.getByTestId("brand-row-cerave")).toBeVisible();
  await expect(page.getByLabel("Brands we carry")).toHaveCount(0);
  await expect(page.getByTestId("brand-row-notours")).toHaveCount(0);
  const matrix = page.getByTestId("brands-matrix");
  await expect(matrix.locator("thead")).not.toContainText(/cosmetics/i);
  await expect(matrix).not.toContainText("we carry it");
  // The brand column stays pinned while the stores scroll.
  const position = await matrix.locator("th.pi-col-brand").evaluate((element) => window.getComputedStyle(element).position);
  expect(position).toBe("sticky");
});

test("the matrix scrolls inside its container, never the page", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await installProductIntelMocks(page);
  await page.goto("/product-intel?tab=brands");
  await expect(page.getByTestId("brands-matrix")).toBeVisible();

  const overflow = await page.evaluate(() => {
    const scroller = document.querySelector(".pi-matrix-scroll");
    return {
      bodyOverflow: document.documentElement.scrollWidth > window.innerWidth + 2,
      hasScroller: Boolean(scroller),
      scrollerOverflow: scroller ? window.getComputedStyle(scroller).overflowX : null,
    };
  });
  // A3: the clipping defect is fixed by giving the table its own scroller.
  expect(overflow.hasScroller).toBe(true);
  expect(overflow.scrollerOverflow).toBe("auto");
  expect(overflow.bodyOverflow, "the page itself must never scroll sideways").toBe(false);
});

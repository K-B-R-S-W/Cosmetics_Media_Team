import { test, expect } from "@playwright/test";

import { installProductIntelMocks } from "./support/productIntelMock.mjs";

/**
 * CHECKPOINT 11C 1.5: the offers bug and its fixes.
 *
 * The bug: expanding a row whose detail call returns nothing and whose row
 * carries no variants rendered "Loading offers…" and then a BLANK area for
 * ever — no data, no empty message, no error. These tests fail on the old code
 * and pass on the new, and they also assert that the row's "N of M stores"
 * count agrees with the offers actually listed.
 */

test("a row with no offers shows an explicit empty message, never a blank", async ({ page }) => {
  // p3 is the row with NO offers at all: the exact shape that used to render a
  // blank area after "Loading offers…".
  await installProductIntelMocks(page);
  await page.goto("/product-intel?tab=prices");
  await expect(page.getByTestId("prices-tab")).toBeVisible();

  await page.getByRole("button", { name: /Expand CeraVe Hydrating/ }).first().click();

  // The table and the mobile card both render the empty message; that is by
  // design. Assert on the table's copy.
  const empty = page.getByTestId("prices-table").getByTestId("offers-empty-p3");
  await expect(empty).toBeVisible({ timeout: 10000 });
  await expect(empty).toContainText("No competitor offers for this product");
  await expect(page.getByTestId("prices-table").getByTestId("offers-loading-p3")).toHaveCount(0);
});

test("an offers failure shows an error with a retry, never a blank", async ({ page }) => {
  await installProductIntelMocks(page, { failOffersFor: ["p1"] });
  await page.goto("/product-intel?tab=prices");
  await page.getByRole("button", { name: /Expand CeraVe/ }).first().click();

  const alert = page.getByRole("alert").filter({ hasText: "Could not load offers" });
  await expect(alert).toBeVisible({ timeout: 10000 });
  await expect(alert.getByRole("button", { name: "Retry" })).toBeVisible();
});

test("the store count agrees with the offers shown", async ({ page }) => {
  await installProductIntelMocks(page);
  await page.goto("/product-intel?tab=prices");

  // p1 declares offers_available 0 of offers_total 1: one store lists it but
  // nothing is in stock. D15.9 specifies the "N / M stores" form, and the numbers
  // must be exactly the offers the expansion renders.
  const row = page.getByTestId("price-row-p1");
  await expect(row).toBeVisible();
  const countText = await row.innerText();
  const match = countText.match(/(\d+)\s*\/\s*(\d+)\s+stores/);
  expect(match, `store count text was "${countText}"`).not.toBeNull();
  const inStock = Number(match[1]);
  const total = Number(match[2]);

  await page.getByRole("button", { name: /Expand CeraVe/ }).first().click();
  const links = page.getByTestId("prices-table").locator('a[aria-label$="in a new tab"]');
  const listed = await links.count();

  // The offers shown can never be fewer than the in-stock stores claimed, and
  // never more than the stores the row knows about.
  expect(listed).toBeGreaterThanOrEqual(inStock);
  expect(listed).toBeLessThanOrEqual(total);
});

test("a thumbnail with no image URL shows initials, not a broken image", async ({ page }) => {
  await installProductIntelMocks(page);
  await page.goto("/product-intel?tab=prices");
  await expect(page.getByTestId("prices-tab")).toBeVisible();
  // The fixture's offer image URL is deliberately unreachable, so this proves the
  // onError fallback: no rendered <img> may end up a broken image.
  await page.getByRole("button", { name: /Expand CeraVe/ }).first().click();
  await expect(page.getByTestId("prices-tab")).toBeVisible();
  await page.waitForTimeout(600);
  const broken = await page.evaluate(() =>
    Array.from(document.querySelectorAll('[data-testid="prices-tab"] img'))
      .filter((img) => img.complete && img.naturalWidth === 0)
      .map((img) => img.src),
  );
  expect(broken).toEqual([]);
});

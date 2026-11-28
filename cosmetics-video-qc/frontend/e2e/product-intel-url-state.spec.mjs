import { expect, test } from "@playwright/test";

import { installProductIntelMocks } from "./support/productIntelMock.mjs";

test.beforeEach(async ({ page }) => {
  await installProductIntelMocks(page);
});

test("tab, filters and page survive a refresh from the URL, and a legacy trust value is ignored", async ({ page }) => {
  await page.goto("/product-intel?tab=prices&trust=expanded&brand=cerave&status=matched&page=1");
  await expect(page.getByLabel("Brand", { exact: true })).toHaveValue("cerave");
  // Record status lives in the "More filters" popover now.
  await page.getByRole("button", { name: /More filters/ }).click();
  await expect(page.getByLabel("Record status", { exact: true })).toHaveValue("matched");
  await expect(page.getByTestId("prices-table")).toBeVisible();
  // There is exactly one matching mode, so no toggle may exist.
  await expect(page.getByRole("button", { name: "Expanded" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Strict" })).toHaveCount(0);
});

test("an old ?trust=expanded bookmark renders Price Comparison without an error", async ({ page }) => {
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto("/product-intel?trust=expanded");
  await expect(page.getByTestId("prices-tab")).toBeVisible();
  await expect(page.getByTestId("product-intel-status-card")).toBeVisible();
  expect(errors).toEqual([]);
});

test("the removed Overview and Stores tabs open Price Comparison without an error", async ({ page }) => {
  for (const legacy of ["overview", "stores"]) {
    await page.goto(`/product-intel?tab=${legacy}`);
    await expect(page.getByTestId("prices-tab")).toBeVisible();
    await expect(page.getByRole("tab", { name: "Price Comparison" })).toHaveAttribute("aria-selected", "true");
  }
});

test("exactly four tabs are shown, each a real tab", async ({ page }) => {
  await page.goto("/product-intel?tab=prices");
  const tabs = page.getByRole("tab");
  await expect(tabs).toHaveCount(4);
  await expect(tabs.nth(0)).toContainText("Price Comparison");
  await expect(tabs.nth(1)).toContainText("Brand Presence");
  await expect(tabs.nth(2)).toContainText("Price Changes");
  await expect(tabs.nth(3)).toContainText("Review Queue");
});

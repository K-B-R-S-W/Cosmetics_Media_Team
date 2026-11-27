import { test, expect } from "@playwright/test";

import { installProductIntelMocks } from "./support/productIntelMock.mjs";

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
  await expect(page.getByText("in stock / total products").first()).toBeVisible();
  const row = page.getByTestId("brand-row-cerave");
  await expect(row).toContainText("1 / 1");
});

test("the priority list is the default and Show all brands reveals the rest", async ({ page }) => {
  await installProductIntelMocks(page);
  await page.goto("/product-intel?tab=brands");
  await expect(page.getByTestId("brand-row-cerave")).toBeVisible();
  // LA Girl is neither a priority brand nor carried, so it is behind the toggle.
  await expect(page.getByTestId("brand-row-lagirl")).toHaveCount(0);
  await page.getByTestId("brands-show-all").click();
  await expect(page.getByTestId("brand-row-lagirl")).toBeVisible();
});

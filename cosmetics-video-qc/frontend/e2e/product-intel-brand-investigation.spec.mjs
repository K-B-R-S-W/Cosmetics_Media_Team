import { test, expect } from "@playwright/test";

import { installProductIntelMocks } from "./support/productIntelMock.mjs";

test("brand presence matrix opens a brand panel with products and prices", async ({ page }) => {
  await installProductIntelMocks(page);
  await page.goto("/product-intel?tab=brands");
  await expect(page.getByTestId("brands-matrix")).toBeVisible();
  await page.getByRole("button", { name: /CeraVe/ }).first().click();
  await expect(page.getByTestId("brand-detail")).toBeVisible();
  await expect(page.getByText("CeraVe SA Smoothing Cleanser 473ml")).toBeVisible();
  await expect(page.getByText(/LKR/).first()).toBeVisible();
});

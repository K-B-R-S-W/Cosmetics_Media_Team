import { test, expect } from "@playwright/test";

import { installProductIntelMocks } from "./support/productIntelMock.mjs";

test("Product Intel first scan opens, runs and closes", async ({ page }) => {
  await installProductIntelMocks(page);
  await page.goto("/product-intel");
  await expect(page.getByRole("heading", { name: "Product Intel" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Product Intel" })).toBeVisible();
  await expect(page.getByTestId("overview-tab")).toBeVisible();

  await page.getByTestId("product-scan-open").click();
  await expect(page.getByTestId("product-scan-dialog")).toBeVisible();
  await expect(page.getByText(/Start scan \(3 stores\)/)).toBeVisible();
  await page.getByTestId("product-scan-start").click();

  await expect(page.getByTestId("product-scan-progress")).toBeVisible();
  await expect(page.getByText(/All 3 stores completed/)).toBeVisible();
  await page.getByRole("button", { name: "Done" }).click();
  await expect(page.getByTestId("product-scan-progress")).toBeHidden();
});

import { test, expect } from "@playwright/test";

import { installProductIntelMocks } from "./support/productIntelMock.mjs";

test("tab, trust, filters and page size survive a refresh from the URL", async ({ page }) => {
  await installProductIntelMocks(page);
  await page.goto("/product-intel?tab=prices&trust=expanded&brand=cerave&status=matched&pageSize=25");
  await expect(page.getByRole("button", { name: "Expanded" })).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByLabel("Brand", { exact: true })).toHaveValue("cerave");
  await expect(page.getByLabel("Record status", { exact: true })).toHaveValue("matched");
  await expect(page.getByLabel("Rows", { exact: true })).toHaveValue("25");
  await expect(page.getByTestId("prices-table")).toBeVisible();

  await page.reload();
  await expect(page.getByRole("button", { name: "Expanded" })).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByLabel("Brand", { exact: true })).toHaveValue("cerave");
  await expect(page.getByLabel("Record status", { exact: true })).toHaveValue("matched");
  await expect(page.getByLabel("Rows", { exact: true })).toHaveValue("25");
  await expect(page).toHaveURL(/tab=prices/);
});

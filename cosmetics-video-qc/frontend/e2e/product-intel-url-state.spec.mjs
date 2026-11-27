import { test, expect } from "@playwright/test";

import { installProductIntelMocks } from "./support/productIntelMock.mjs";

test("tab, filters and page size survive a refresh from the URL, and a legacy trust value is ignored", async ({ page }) => {
  await installProductIntelMocks(page);
  // An old bookmark still carries `trust=expanded`. It must work, be ignored,
  // and never bring back a trust control.
  await page.goto("/product-intel?tab=prices&trust=expanded&brand=cerave&status=matched&pageSize=25");
  await expect(page.getByLabel("Brand", { exact: true })).toHaveValue("cerave");
  await expect(page.getByLabel("Record status", { exact: true })).toHaveValue("matched");
  await expect(page.getByLabel("Rows", { exact: true })).toHaveValue("25");
  await expect(page.getByTestId("prices-table")).toBeVisible();
  await expect(page.getByRole("button", { name: "Expanded" })).toHaveCount(0);
  await expect(page.getByRole("group", { name: "Match trust mode" })).toHaveCount(0);

  await page.reload();
  await expect(page.getByLabel("Brand", { exact: true })).toHaveValue("cerave");
  await expect(page.getByLabel("Record status", { exact: true })).toHaveValue("matched");
  await expect(page.getByLabel("Rows", { exact: true })).toHaveValue("25");
  await expect(page).toHaveURL(/tab=prices/);
  await expect(page.getByRole("button", { name: "Expanded" })).toHaveCount(0);
});

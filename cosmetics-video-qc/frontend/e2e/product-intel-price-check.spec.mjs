import { test, expect } from "@playwright/test";

import { installProductIntelMocks } from "./support/productIntelMock.mjs";

test("overview KPI deep-links to a filtered price comparison and expands offers", async ({ page }) => {
  await installProductIntelMocks(page);
  await page.goto("/product-intel");
  await expect(page.getByTestId("overview-tab")).toBeVisible();
  await page.getByTestId("kpi-cheaper").click();
  await expect(page).toHaveURL(/tab=prices/);
  await expect(page).toHaveURL(/position=competitor_cheaper/);
  await expect(page.getByTestId("prices-table")).toBeVisible();
  await expect(page.getByTestId("price-row-p1")).toBeVisible();

  await page.getByRole("button", { name: /Expand CeraVe/ }).click();
  await expect(page.getByRole("link", { name: "source" }).first()).toBeVisible();
  await expect(page.getByText("Barcode-verified").first()).toBeVisible();
});

test("mobile price comparison uses expandable cards and a filter toggle", async ({ page }) => {
  await installProductIntelMocks(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/product-intel?tab=prices");
  await expect(page.getByTestId("prices-table")).toBeHidden();
  await expect(page.getByTestId("prices-cards")).toBeVisible();
  await expect(page.getByTestId("prices-cards").getByText("CeraVe SA Smoothing Cleanser 473ml").first()).toBeVisible();
  await expect(page.getByRole("button", { name: "Filters" })).toBeVisible();
  await page.getByTestId("prices-cards").getByRole("button", { name: "Show offers" }).first().click();
  await expect(page.getByTestId("prices-cards").getByRole("link", { name: "source" }).first()).toBeVisible();
});

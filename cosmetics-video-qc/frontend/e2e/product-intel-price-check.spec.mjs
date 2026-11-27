import { test, expect } from "@playwright/test";

import { installProductIntelMocks } from "./support/productIntelMock.mjs";

test("a position chip filters the table and a row expands to its offers", async ({ page }) => {
  await installProductIntelMocks(page);
  await page.goto("/product-intel?tab=prices");
  await expect(page.getByTestId("prices-tab")).toBeVisible();

  // The chip is both the summary and the filter.
  const chip = page.getByTestId("position-chip-competitor_cheaper");
  await expect(chip).toContainText("1");
  await chip.click();
  await expect(page).toHaveURL(/position=competitor_cheaper/);
  await expect(page.getByTestId("prices-table")).toBeVisible();
  await expect(page.getByTestId("price-row-p1")).toBeVisible();
  await expect(page.getByTestId("price-row-p2")).toHaveCount(0);

  await page.getByRole("button", { name: /Expand CeraVe/ }).click();
  await expect(page.getByRole("link", { name: /Open kikibeauty.lk in a new tab/ }).first()).toBeVisible();
  await expect(page.getByText("Barcode-verified").first()).toBeVisible();
});

test("mobile price comparison uses expandable cards", async ({ page }) => {
  await installProductIntelMocks(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/product-intel?tab=prices");
  await expect(page.getByTestId("prices-table")).toBeHidden();
  await expect(page.getByTestId("prices-cards")).toBeVisible();
  await expect(page.getByTestId("prices-cards").getByText("CeraVe SA Smoothing Cleanser 473ml").first()).toBeVisible();
  await page.getByTestId("prices-cards").getByRole("button", { name: "Show offers" }).first().click();
  await expect(page.getByTestId("prices-cards").getByRole("link", { name: /Open .* in a new tab/ }).first()).toBeVisible();
});

test("the verification line names the stores and the verification method", async ({ page }) => {
  await installProductIntelMocks(page);
  await page.goto("/product-intel?tab=prices");
  const line = page.getByTestId("verified-basis");
  await expect(line).toContainText("668 verified matches across 2 of 3 stores");
  await expect(line).toContainText("620 by barcode");
  await expect(line).toContainText("48 confirmed by rule");
  await expect(line).toContainText("0 confirmed by a reviewer");
  await expect(line).toContainText("Price is never used");
});

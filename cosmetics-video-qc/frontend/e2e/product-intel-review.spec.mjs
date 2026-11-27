import { test, expect } from "@playwright/test";

import { installProductIntelMocks } from "./support/productIntelMock.mjs";

test("review queue puts barcode conflicts first, disables confirm, and records a decision", async ({ page }) => {
  await installProductIntelMocks(page);
  await page.goto("/product-intel?tab=review");
  await expect(page.getByTestId("review-queue")).toBeVisible();
  await expect(page.getByRole("button", { name: /Barcode conflict/ }).first()).toBeVisible();
  await expect(page.getByRole("button", { name: "Confirm Match" })).toBeDisabled();

  const reasonOptions = await page.getByLabel("Reason").locator("option").allTextContents();
  // Each reason now carries its count, and barcode conflicts stay first.
  expect(reasonOptions.some((label) => /^Strong name match \(\d+\)$/.test(label))).toBe(true);
  expect(reasonOptions[1]).toMatch(/^Barcode conflict \(\d+\)$/);

  await page.getByRole("button", { name: /Strong name match/ }).first().click();
  await expect(page.getByRole("button", { name: "Confirm Match" })).toBeEnabled();
  await page.getByLabel("Show prices (reference only)").check();
  await expect(page.getByText("Prices are never used to decide a match.")).toBeVisible();
  await page.getByLabel("Optional note").fill("checked against barcode and size");
  await page.getByRole("button", { name: "Confirm Match" }).click();
  await expect(page.getByText(/Match confirmed/)).toBeVisible();
  await expect(page.getByRole("button", { name: "Undo" })).toBeVisible();
});

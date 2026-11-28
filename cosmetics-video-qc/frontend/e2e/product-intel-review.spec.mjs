import { expect, test } from "@playwright/test";

import { installProductIntelMocks } from "./support/productIntelMock.mjs";

test.beforeEach(async ({ page }) => {
  await installProductIntelMocks(page);
});

test("review queue puts barcode conflicts first, disables confirm, and records a decision", async ({ page }) => {
  await page.goto("/product-intel?tab=review");
  await expect(page.getByRole("button", { name: /Both barcodes are valid but different/ }).first()).toBeVisible();
  await expect(page.getByRole("button", { name: /Same product/ })).toBeDisabled();
  await expect(page.getByText(/confirming is disabled/i)).toBeVisible();

  const reasonOptions = await page.getByLabel("Reason").locator("option").allTextContents();
  // Each reason now carries its count, and barcode conflicts stay first.
  expect(reasonOptions[0]).toMatch(/All reasons/);
  expect(reasonOptions[1]).toMatch(/Both barcodes are valid but different/);
  expect(reasonOptions[1]).toMatch(/\(1\)/);

  await page.getByRole("button", { name: /Different product|Same product/ }).first().waitFor();
  await page.getByRole("button", { name: /^Different product$/ }).click();
  await expect(page.getByTestId("review-count")).toBeVisible();
});

test("a rule decision is attributed to System, never to a person", async ({ page }) => {
  await page.goto("/product-intel?tab=review&view=decided");
  await expect(page.getByTestId("review-decided-toggle")).toHaveAttribute("aria-selected", "true");
  await expect(page.getByTestId("review-decided-by")).toContainText("System");
  await expect(page.getByTestId("review-decided-by")).not.toContainText("@");
});

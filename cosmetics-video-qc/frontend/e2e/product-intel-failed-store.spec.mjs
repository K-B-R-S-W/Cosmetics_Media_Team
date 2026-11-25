import { test, expect } from "@playwright/test";

import { createProductIntelFixture, installProductIntelMocks } from "./support/productIntelMock.mjs";

test("a blocked store is visible with its error and can be scanned again", async ({ page }) => {
  const fixture = createProductIntelFixture();
  fixture.scanStatus = "failed";
  await installProductIntelMocks(page, { fixture });
  await page.goto("/product-intel?tab=stores");
  await expect(page.getByTestId("store-row-beautyharbour.lk")).toBeVisible();
  await expect(page.getByText("Blocked").first()).toBeVisible();
  await page.getByTestId("store-row-beautyharbour.lk").getByRole("button", { name: "1" }).click();
  await expect(page.getByText(/blocked with HTTP 403/).first()).toBeVisible();
  await page.getByTestId("store-row-beautyharbour.lk").getByRole("button", { name: "Scan this store" }).click();
  await expect(page.getByTestId("product-scan-progress")).toBeVisible();
  await expect(page.getByText(/failed or were blocked|failed/).first()).toBeVisible();
});

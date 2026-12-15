import { test, expect } from "@playwright/test";

import { createProductIntelFixture, installProductIntelMocks } from "./support/productIntelMock.mjs";

/**
 * A blocked store is visible in the Scan popup with its error, and it can be
 * scanned again from its own row. This replaces the old Stores & Scans tab.
 */
test("a blocked store is visible with its error and can be scanned again", async ({ page }) => {
  const fixture = createProductIntelFixture();
  fixture.scanStatus = "failed";
  await installProductIntelMocks(page, { fixture });

  await page.goto("/product-intel?tab=prices");
  await page.getByTestId("product-scan-open").click();
  await expect(page.getByTestId("product-scan-dialog")).toBeVisible();

  const row = page.getByTestId("scan-row-beautyharbour.lk");
  await expect(row).toBeVisible();
  await expect(row).toContainText("Blocked");

  await expect(row.getByTestId("scan-blocked-chip")).toContainText("Blocked");
  await row.getByRole("button", { name: "Details" }).click();
  await expect(row.getByText(/The store blocked direct access to its pages/)).toBeVisible();
  // The raw error is one more click away, under "Technical details".
  await row.getByText("Technical details").click();
  await expect(row.getByText(/class: http_403/)).toBeVisible();

  await row.getByRole("button", { name: /Scan beautyharbour.lk now/i }).click();
  // The rescan may finish before the first poll; either the live panel or the
  // completion toast proves it started and reported a result.
  await expect(
    page.getByTestId("scan-progress").or(page.getByTestId("scan-toast")).or(page.getByTestId("scan-result-banner")),
  ).toBeVisible({ timeout: 20000 });
});

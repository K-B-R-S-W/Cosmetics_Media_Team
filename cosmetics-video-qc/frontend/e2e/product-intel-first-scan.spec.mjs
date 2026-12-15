import { test, expect } from "@playwright/test";

import { installProductIntelMocks } from "./support/productIntelMock.mjs";

test("the Scan popup opens, queues the selected stores and reports progress", async ({ page }) => {
  await installProductIntelMocks(page);
  await page.goto("/product-intel?tab=prices");
  await expect(page.getByRole("heading", { name: "Product Intel" })).toBeVisible();
  await expect(page.getByTestId("prices-tab")).toBeVisible();

  await page.getByTestId("product-scan-open").click();
  const dialog = page.getByTestId("product-scan-dialog");
  await expect(dialog).toBeVisible();
  // Our own catalogue is separate, not one of the competitors.
  await expect(page.getByTestId("scan-own-row")).toBeVisible();

  await page.getByRole("button", { name: "Select all" }).click();
  await expect(page.getByTestId("product-scan-start")).toContainText("2");

  await page.getByTestId("product-scan-start").click();
  // A scan can finish inside one poll, so either the live progress panel or the
  // completion summary is correct. Both close the popup the same way.
  await expect(
    page.getByTestId("scan-progress").or(page.getByTestId("scan-toast")).or(page.getByTestId("scan-result-banner")),
  ).toBeVisible({ timeout: 20000 });
  // The popup now reports a finished scan in the result banner.
  await expect(page.getByTestId("scan-result-banner")).toContainText(/All stores were scanned|stores completed/i);

  // CHECKPOINT 13 D15.8: the duplicate "Done" control was removed on the owner's
  // instruction; the header X is the ONE close control.
  await page.getByTestId("scan-close").click();
  await expect(dialog).toBeHidden();
});

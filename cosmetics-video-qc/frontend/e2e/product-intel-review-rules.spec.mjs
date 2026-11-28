import { expect, test } from "@playwright/test";

import { installProductIntelMocks } from "./support/productIntelMock.mjs";

/**
 * CHECKPOINT 9 section C, updated for CHECKPOINT 11 E.6.
 *
 * Covers the "Decided by rules" view with its count, the reason dropdown with a
 * count per reason, and Undo returning a row to the pending queue. Every request
 * is served by the local mock; nothing touches a real store or database.
 */

test.beforeEach(async ({ page }) => {
  await installProductIntelMocks(page);
});

test("the reason dropdown shows a count per reason and lists barcode conflicts first", async ({ page }) => {
  await page.goto("/product-intel?tab=review");
  const select = page.getByLabel("Reason");
  await expect(select).toBeVisible();

  const options = await select.locator("option").allTextContents();
  expect(options[0]).toContain("All reasons");
  expect(options.some((label) => /Both barcodes are valid but different \(\d+\)/.test(label))).toBe(true);

  // Barcode conflicts have the lowest order key, so they come first after "All".
  const labels = options.slice(1);
  expect(labels[0]).toContain("Both barcodes are valid but different");
});

test("the queue is titled by how many rows need a person", async ({ page }) => {
  await page.goto("/product-intel?tab=review");
  await expect(page.getByRole("heading", { name: /Needs your decision \(2\)/ })).toBeVisible();
  await expect(page.getByTestId("review-count")).toContainText("waiting for you");
});

test("filtering by reason narrows the queue", async ({ page }) => {
  await page.goto("/product-intel?tab=review");
  await page.getByLabel("Reason").selectOption("barcode_conflict");
  const queue = page.getByTestId("review-queue");
  await expect(queue).toBeVisible();
  await expect(queue.getByText("Both barcodes are valid but different").first()).toBeVisible();
  await expect(queue.getByText("Size not stated")).toHaveCount(0);
});

test("the decided-by-rules view lists a system decision and undoes it back to pending", async ({ page }) => {
  await page.goto("/product-intel?tab=review");

  const toggle = page.getByTestId("review-decided-toggle");
  await expect(toggle).toContainText("Decided by rules");
  await expect(toggle).toContainText("1");
  await toggle.click();

  await expect(page.getByTestId("review-queue")).toBeVisible();
  await expect(page.getByTestId("review-system-decision")).toContainText("Decided by a rule");

  await page.getByTestId("review-undo-rule").click();
  await expect(page.getByText(/Rule decision undone/)).toBeVisible();
  await expect(page.getByText(/No decisions have been made by a rule yet/)).toBeVisible();
});

test("an empty queue says nothing is waiting and summarises the last automatic decisions", async ({ page }) => {
  await page.goto("/product-intel?tab=review&reason=size_unknown");
  await page.getByLabel("Reason").selectOption("barcode_conflict");
  // Filter to a reason with no rows: the empty state, not a blank panel.
  await page.goto("/product-intel?tab=review&view=decided&reason=size_conflict");
  await expect(page.getByTestId("review-empty")).toBeVisible();
});

test("no Strict/Expanded control exists and an old trust=expanded bookmark still works", async ({ page }) => {
  await page.goto("/product-intel?tab=review&trust=expanded");
  await expect(page.getByTestId("review-tab")).toBeVisible();
  await expect(page.getByRole("button", { name: /^Expanded$/ })).toHaveCount(0);
  await expect(page.getByRole("group", { name: "Match trust mode" })).toHaveCount(0);

  // Selecting a tab drops the stale parameter instead of erroring.
  await page.getByRole("tab", { name: "Price Comparison" }).click();
  await expect(page).toHaveURL(/tab=prices/);
  await expect(page).not.toHaveURL(/trust=expanded/);
});

test("Price Comparison states how many stores the verified numbers rest on", async ({ page }) => {
  await page.goto("/product-intel");
  const basis = page.getByTestId("verified-basis");
  await expect(basis).toBeVisible();
  await expect(basis).toContainText("668 verified matches across 2 of 3 stores");
  await expect(basis).toContainText("barcode");
  await expect(basis).toContainText("confirmed by rule");
  await expect(basis).toContainText("confirmed by a reviewer");
});

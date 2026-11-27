import { expect, test } from "@playwright/test";

import { installProductIntelMocks } from "./support/productIntelMock.mjs";

/**
 * CHECKPOINT 9 section C: the Review Queue after the automatic rules.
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
  expect(options.some((label) => /Barcode conflict \(\d+\)/.test(label))).toBe(true);
  expect(options.some((label) => /Strong name match \(\d+\)/.test(label))).toBe(true);

  // Barcode conflicts have the lowest order key, so they come first after "All".
  const labels = options.slice(1);
  expect(labels[0]).toContain("Barcode conflict");
});

test("filtering by reason narrows the queue and keeps the count visible", async ({ page }) => {
  await page.goto("/product-intel?tab=review");
  await expect(page.getByTestId("review-count")).toContainText("candidates waiting");

  await page.getByLabel("Reason").selectOption("barcode_conflict");
  await expect(page.getByTestId("review-queue")).toBeVisible();
  // Scope the assertions to the queue so the dropdown's own <option> text, which
  // includes every reason, cannot satisfy or break them.
  const queue = page.getByTestId("review-queue");
  await expect(queue.getByText("Barcode conflict").first()).toBeVisible();
  await expect(queue.getByText("Strong name match")).toHaveCount(0);
});

test("the decided-by-rules view lists a system decision and undoes it back to pending", async ({ page }) => {
  await page.goto("/product-intel?tab=review");

  const toggle = page.getByTestId("review-decided-toggle");
  await expect(toggle).toContainText("Decided by rules");
  await expect(toggle).toContainText("(1)");
  await toggle.click();

  await expect(page.getByTestId("review-queue")).toBeVisible();
  await expect(page.getByTestId("review-system-decision")).toContainText("Decided by a rule");

  await page.getByTestId("review-undo-rule").click();
  await expect(page.getByText(/Rule decision undone/)).toBeVisible();

  // The row leaves the decided list.
  await expect(page.getByText("No decisions made by a rule yet.")).toBeVisible();

  // And it is now back in the pending queue.
  await page.getByRole("button", { name: /^Pending/ }).click();
  await expect(page.getByText("CeraVe Moisturising Cream 454g").first()).toBeVisible();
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

test("overview states how many stores the verified numbers rest on", async ({ page }) => {
  await page.goto("/product-intel");
  const basis = page.getByTestId("overview-verified-basis");
  await expect(basis).toBeVisible();
  await expect(basis).toContainText("Based on 2 of 2 stores with verified matches");
  await expect(basis).toContainText("barcode");
  await expect(basis).toContainText("confirmed by rule");
  await expect(basis).toContainText("confirmed by a reviewer");
});

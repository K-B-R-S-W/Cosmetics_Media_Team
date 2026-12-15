import { expect, test } from "@playwright/test";

import { installProductIntelMocks } from "./support/productIntelMock.mjs";

/**
 * CHECKPOINT 10 section C, carried into CHECKPOINT 11 E.2.
 *
 * Tracked URLs come from verified matches only, so a store can track a small
 * slice of its catalogue. The Scan popup says so per store, and Price Changes
 * explains the small slice. Neither changes which URLs are tracked.
 */

test.beforeEach(async ({ page }) => {
  await installProductIntelMocks(page);
});

test("the Scan popup shows the verified tracked URL count and the note, per store", async ({ page }) => {
  await page.goto("/product-intel?tab=prices");
  await page.getByTestId("product-scan-open").click();
  await expect(page.getByTestId("product-scan-dialog")).toBeVisible();

  const kiki = page.getByTestId("scan-row-kikibeauty.lk");
  await expect(kiki).toBeVisible();
  // The row states the verified tracked URL count (the "verified matches only" note
  // now lives on the Price Changes tab, asserted below).
  await expect(kiki).toContainText("21 tracked URLs");

  const beautyHarbour = page.getByTestId("scan-row-beautyharbour.lk");
  await expect(beautyHarbour).toContainText("5 tracked URLs");
});

test("our own catalogue is listed separately from the competitors", async ({ page }) => {
  await page.goto("/product-intel?tab=prices");
  await page.getByTestId("product-scan-open").click();
  const own = page.getByTestId("scan-own-row");
  await expect(own).toBeVisible();
  await expect(own).toContainText("our store");
  await expect(page.getByTestId("scan-row-cosmetics.lk")).toHaveCount(0);
});

test("Price Changes explains a small verified tracked slice", async ({ page }) => {
  await page.goto("/product-intel?tab=changes");
  const note = page.getByTestId("changes-tracked-note");
  await expect(note).toBeVisible();
  // CHECKPOINT 14 D14.4a: the note is now ONE line, and the store list lives behind
  // "Show stores" so it stops taking four lines on every visit.
  await expect(note).toContainText("Price changes are only tracked for verified matches");
  await expect(note).toContainText("fewer than 50 URLs");

  // Expanding reveals the per-store detail the old note always showed.
  await note.getByRole("button", { name: /Show stores/ }).click();
  await expect(note).toContainText("beautyharbour.lk (5)");
});

test("the tracked note never claims a store with a small slice tracks the whole catalogue", async ({ page }) => {
  await page.goto("/product-intel?tab=changes");
  const note = page.getByTestId("changes-tracked-note");
  await expect(note).not.toContainText("full catalogue");
  await expect(note).not.toContainText("all products");
});

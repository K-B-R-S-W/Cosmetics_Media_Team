/**
 * Scan popup rows carry the Settings-driven tags: "Reference only" (non-direct),
 * "Needs setup" (pending platform detection; cannot be ticked or scanned) and
 * "Switched off". Plain stores carry none.
 */
import { test, expect } from "@playwright/test";
import { createProductIntelFixture, installProductIntelMocks } from "./support/productIntelMock.mjs";
import { watchErrors, assertNoErrors } from "./support/mockApi.mjs";

const VIEWPORTS = [{ width: 1440, height: 900 }, { width: 820, height: 1000 }, { width: 390, height: 844 }];

function fixtureWithTags() {
  const fixture = createProductIntelFixture();
  const base = fixture.stores.find((store) => store.domain === "kikibeauty.lk");
  fixture.stores = [
    ...fixture.stores.filter((store) => store.domain !== "kikibeauty.lk"),
    { ...base, counts_in_analysis: false },
    {
      ...base, id: "s-new", domain: "newshop.lk", display_name: "New Shop", needs_setup: true,
      is_enabled: false, setup_note: "Pending: waiting for platform detection.", latest: null, last_complete: null,
      tracked_urls: 0,
    },
    { ...base, id: "s-off", domain: "paused.lk", display_name: "Paused", is_enabled: false, latest: null, last_complete: null, tracked_urls: 0 },
  ];
  return fixture;
}

test("tags show on the right rows; a needs-setup store cannot be ticked or scanned", async ({ page }) => {
  const errors = watchErrors(page);
  const scanBodies = [];
  const fixture = fixtureWithTags();
  await installProductIntelMocks(page, { fixture });
  page.on("request", (request) => {
    if (request.method() === "POST" && request.url().endsWith("/api/product-intel/scans")) scanBodies.push(request.postDataJSON());
  });
  await page.goto("/product-intel?tab=prices");
  await page.getByTestId("product-scan-open").click();
  await expect(page.getByTestId("product-scan-dialog")).toBeVisible();

  await expect(page.getByTestId("scan-row-kikibeauty.lk").getByTestId("reference-only-tag")).toBeVisible();
  await expect(page.getByTestId("scan-row-beautyharbour.lk").getByTestId("reference-only-tag")).toHaveCount(0);
  await expect(page.getByTestId("scan-needs-setup-newshop.lk")).toBeVisible();
  await expect(page.getByTestId("scan-switched-off-paused.lk")).toBeVisible();
  await expect(page.getByTestId("scan-needs-setup-kikibeauty.lk")).toHaveCount(0);

  // A needs-setup row cannot be ticked, by checkbox or by clicking the row.
  const newRow = page.getByTestId("scan-row-newshop.lk");
  await expect(page.getByTestId("scan-check-newshop.lk")).toBeDisabled();
  await expect(page.getByTestId("scan-one-newshop.lk")).toBeDisabled();
  await newRow.click();
  await expect(newRow).toHaveAttribute("data-selected", "false");

  for (const viewport of VIEWPORTS) {
    await page.setViewportSize(viewport);
    await page.getByTestId("scan-row-newshop.lk").scrollIntoViewIfNeeded();
    await page.getByTestId("product-scan-dialog").screenshot({ path: `test-results/screens/store-tags/tags-${viewport.width}.png`, animations: "disabled" });
  }

  // Scan all never sends the needs-setup store.
  await page.setViewportSize(VIEWPORTS[0]);
  await page.getByTestId("scan-all").click();
  await expect.poll(() => scanBodies.length).toBeGreaterThan(0);
  expect(scanBodies[0].storeIds).not.toContain("s-new");
  await assertNoErrors(errors.filter((message) => !/status of 40[34]|503/i.test(message)));
});

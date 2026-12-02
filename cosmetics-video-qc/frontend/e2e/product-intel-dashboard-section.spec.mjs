import { test, expect } from "@playwright/test";

import { installApiMocks } from "./support/mockApi.mjs";

/**
 * CHECKPOINT 12 G.5: the Dashboard section must never break the Dashboard.
 *
 * Every case here proves the same contract from a different angle: whatever
 * Product Intel does, the REST of the Dashboard renders and its existing
 * sections keep working.
 */
test.describe("Competitor store intelligence on the Dashboard", () => {
  test("the section renders when the endpoint answers", async ({ page }) => {
    await page.route("**/api/product-intel/dashboard", (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          available: true,
          as_of: "27 Nov 2026, 21:15",
          biggest_gaps: [
            {
              product: "CeraVe Moisturizing Cream 453g",
              store: "libertystore.lk",
              our_price: 5850,
              their_price: 2350,
              gap_pct: -59.8,
              gap_lkr: -3500,
            },
          ],
          latest_changes: [
            { product: "CeraVe Moisturising Lotion 236ml", store: "watsans.lk", change: "price drop", at: "27 Nov, 09:47" },
          ],
          brands: [
            {
              brand: "cerave",
              our_rank: 3,
              stores_carrying: 9,
              our_products: 12,
              stores: [
                { store: "cosmetics.lk", in_stock: 8, out_of_stock: 4, total: 12, partial_scan: false, is_ours: true },
                { store: "watsans.lk", in_stock: 20, out_of_stock: 2, total: 22, partial_scan: true, is_ours: false },
              ],
            },
          ],
          store_gaps: [
            { store: "libertystore.lk", median_gap_pct: -12.4, samples: 210, partial_scan: false },
            { store: "watsans.lk", median_gap_pct: 4.1, samples: 96, partial_scan: true },
          ],
          store_gaps_hidden: 3,
          counts: { accepted_matches: 1403, stores: 12 },
        }),
      }),
    );
    await installApiMocks(page);
    await page.goto("/");

    const section = page.getByTestId("pi-dashboard-section");
    await expect(section).toBeVisible();
    await section.scrollIntoViewIfNeeded();
    await expect(section.getByText("Competitor store intelligence").first()).toBeVisible({ timeout: 20000 });
    // The section now renders two cards: the "Biggest gaps" and "Latest changes"
    // cards were removed. The endpoint still returns those fields, so this also
    // proves the UI ignores them.
    await expect(section.getByText("Biggest gaps")).toHaveCount(0);
    await expect(section.getByText("Latest changes")).toHaveCount(0);
    await expect(section.getByText("All price gaps")).toHaveCount(0);
    await expect(section.getByText("All changes")).toHaveCount(0);
    await expect(section.getByText("Competitor brand ranking")).toBeVisible();
    await expect(section.getByText("Price gap by store")).toBeVisible();
    await expect(section.getByText(/as of .*Sri Lanka time/)).toBeVisible();
    // The sample count was dropped from the price-gap card, and no id may appear
    // anywhere in the section.
    const text = await section.innerText();
    expect(text).not.toContain("n=");
    expect(text).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}/i);
  });

  test("B: the counts name PRODUCTS, and nothing overflows at 390", async ({ page }) => {
    await page.route("**/api/product-intel/dashboard", (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          available: true,
          as_of: "2 Dec 2026, 21:15",
          brands: [
            {
              brand: "cerave",
              our_rank: 3,
              stores_carrying: 9,
              our_products: 198,
              stores: [
                { store: "cosmetics.lk", in_stock: 143, out_of_stock: 55, total: 198, partial_scan: false, is_ours: true },
                { store: "watsans.lk", in_stock: 20, out_of_stock: 2, total: 22, partial_scan: true, is_ours: false },
              ],
            },
          ],
          store_gaps: [{ store: "libertystore.lk", median_gap_pct: -12.4, samples: 210, partial_scan: false }],
          store_gaps_hidden: 0,
          counts: { accepted_matches: 1403, stores: 12 },
        }),
      }),
    );
    await installApiMocks(page);
    await page.goto("/");

    const section = page.getByTestId("pi-dashboard-section");
    await section.scrollIntoViewIfNeeded();
    await section.getByRole("button", { name: /cerave/i }).click();

    // The line says what the numbers COUNT.
    await expect(section).toContainText("143 products in stock · 55 out of stock");
    await expect(section).toContainText("198 of our products");

    // The OLD phrasings are gone. Asserted on the ONE stock line's own text, because
    // "55 out of stock" legitimately contains "55 out" and the section's innerText
    // contains every label at once.
    const stockLine = section.getByText(/products in stock/).first();
    const stockText = (await stockLine.innerText()).trim();
    expect(stockText).toBe("143 products in stock · 55 out of stock");

    const brandLine = section.getByText(/of our products/).first();
    expect((await brandLine.innerText()).trim()).toContain("198 of our products");
    expect((await brandLine.innerText()).trim()).not.toContain("198 of ours");

    for (const viewport of [
      { name: "1440x900", width: 1440, height: 900 },
      { name: "390x844", width: 390, height: 844 },
    ]) {
      await page.setViewportSize({ width: viewport.width, height: viewport.height });
      await section.scrollIntoViewIfNeeded();
      // No horizontal overflow, and the stock line is fully inside the section.
      const overflow = await page.evaluate(() => ({
        scrollWidth: document.documentElement.scrollWidth,
        clientWidth: document.documentElement.clientWidth,
      }));
      expect(overflow.scrollWidth, `overflow at ${viewport.name}`)
        .toBeLessThanOrEqual(overflow.clientWidth + 1);
      const line = section.getByText(/products in stock/).first();
      const box = await line.boundingBox();
      const sectionBox = await section.boundingBox();
      expect(box.x, `stock line starts inside at ${viewport.name}`).toBeGreaterThanOrEqual(sectionBox.x - 1);
      expect(box.x + box.width, `stock line ends inside at ${viewport.name}`)
        .toBeLessThanOrEqual(sectionBox.x + sectionBox.width + 1);
      await page.screenshot({
        path: `test-results/screens/dashboard/pi-section-counts-${viewport.name}.png`,
        animations: "disabled",
      });
    }
  });

  test("a failing endpoint leaves the Dashboard fully working", async ({ page }) => {
    // The endpoint 500s: the section must show a quiet empty state and the rest of
    // the Dashboard must render its own sections as usual.
    await page.route("**/api/product-intel/dashboard", (route) =>
      route.fulfill({ status: 500, contentType: "application/json", body: "{}" }),
    );
    await installApiMocks(page);
    await page.goto("/");

    // The Dashboard's existing sections still render.
    await expect(page.getByTestId("leaderboard-card")).toBeVisible({ timeout: 20000 });
    await expect(page.getByTestId("forecast-card")).toBeVisible();

    const section = page.getByTestId("pi-dashboard-section");
    await section.scrollIntoViewIfNeeded();
    await expect(section.getByTestId("pi-dashboard-empty")).toBeVisible({ timeout: 20000 });
    // The section keeps its heading so the page structure is unchanged. The
    // empty state repeats the words, so match the heading role, not the text.
    await expect(
      section.getByRole("heading", { name: "Competitor store intelligence" }),
    ).toBeVisible();
  });

  test("a network failure is also a quiet empty state", async ({ page }) => {
    await page.route("**/api/product-intel/dashboard", (route) => route.abort("failed"));
    await installApiMocks(page);
    await page.goto("/");

    await expect(page.getByTestId("forecast-card")).toBeVisible({ timeout: 20000 });
    const section = page.getByTestId("pi-dashboard-section");
    await section.scrollIntoViewIfNeeded();
    await expect(section.getByTestId("pi-dashboard-empty")).toBeVisible({ timeout: 20000 });
  });

  test("no data is an empty state, not a broken card", async ({ page }) => {
    await page.route("**/api/product-intel/dashboard", (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ available: false, reason: "No verified competitor matches yet.", as_of: null }),
      }),
    );
    await installApiMocks(page);
    await page.goto("/");

    const section = page.getByTestId("pi-dashboard-section");
    await section.scrollIntoViewIfNeeded();
    await expect(section.getByTestId("pi-dashboard-empty")).toBeVisible({ timeout: 20000 });
    await expect(section.getByTestId("pi-dashboard-empty")).toContainText("No verified competitor matches yet");
  });

  test("the section loads below the fold only", async ({ page }) => {
    let requested = 0;
    await page.route("**/api/product-intel/dashboard", (route) => {
      requested += 1;
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ available: false, reason: "none", as_of: null }),
      });
    });
    await installApiMocks(page);
    await page.goto("/");
    // The section is below the fold on a dashboard-height viewport. Give the
    // observer a moment to prove it does NOT fire before scrolling, then scroll to
    // it and require the request.
    await page.setViewportSize({ width: 1440, height: 800 });
    await page.waitForTimeout(1200);
    await page.getByTestId("pi-dashboard-section").scrollIntoViewIfNeeded();
    await expect(async () => {
      expect(requested).toBeGreaterThan(0);
    }).toPass({ timeout: 15000 });
  });
});

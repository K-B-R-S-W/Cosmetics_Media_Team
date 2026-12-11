import { expect, test } from "@playwright/test";

import { installProductIntelMocks } from "./support/productIntelMock.mjs";

/**
 * STEP D1 - clicking anywhere on a price row toggles its offers dropdown.
 *
 * The chevron remains the keyboard-accessible control. A click on a link inside the
 * expanded panel must not collapse it, a click on an interactive child must not
 * toggle, and a text selection must not either.
 *
 * NOTE ON SCOPING: the page renders BOTH a table row and a mobile card for the same
 * product (CSS hides one of them), so `data-testid="offers-panel-p1"` exists twice in
 * the DOM. Every locator here is therefore scoped to the visible container rather
 * than the document.
 */
test.describe("Price Comparison row click", () => {
  /** The panel belonging to the desktop table. */
  const desktopPanel = (page) => page.getByTestId("prices-table").getByTestId("offers-panel-p1");
  /** The panel belonging to the mobile card. */
  const cardPanel = (page) => page.getByTestId("prices-cards").getByTestId("offers-panel-p1");

  test.beforeEach(async ({ page }) => {
    await installProductIntelMocks(page);
    await page.goto("/product-intel?tab=prices");
    await expect(page.getByTestId("prices-tab")).toBeVisible();
  });

  test("clicking the product name expands and collapses the offers", async ({ page }) => {
    const row = page.getByTestId("price-row-p1");
    await expect(row).toBeVisible();
    await expect(desktopPanel(page)).toHaveCount(0);

    // Click the product NAME cell, not the chevron.
    await row.getByText("CeraVe SA Smoothing Cleanser 473ml").first().click();
    await expect(desktopPanel(page)).toBeVisible();
    await expect(page.getByTestId("prices-table").getByRole("button", { name: /Collapse CeraVe/ }))
      .toHaveAttribute("aria-expanded", "true");

    // A second click on the row closes it again.
    await row.getByText("CeraVe SA Smoothing Cleanser 473ml").first().click();
    await expect(desktopPanel(page)).toHaveCount(0);
  });

  test("the chevron still works and does not double-toggle", async ({ page }) => {
    // Two CeraVe products exist, so the chevron is addressed through p1's own row.
    const chevron = page.getByTestId("price-row-p1").getByRole("button", { name: /Expand CeraVe/ });
    await chevron.click();
    // One toggle, not two: the row handler ignores the button.
    await expect(desktopPanel(page)).toBeVisible();
    await expect(page.getByTestId("price-row-p1").getByRole("button", { name: /Collapse CeraVe/ }))
      .toHaveAttribute("aria-expanded", "true");
  });

  test("a click inside the expanded panel does not collapse it", async ({ page }) => {
    await page.getByTestId("price-row-p1").getByText("CeraVe SA Smoothing Cleanser 473ml").first().click();
    const panel = desktopPanel(page);
    await expect(panel).toBeVisible();

    // Click the offers table's own header/text area, away from any link.
    await panel.getByText("Their title").click();
    await expect(panel).toBeVisible();
  });

  test("selecting text in the row does not toggle it", async ({ page }) => {
    const cell = page.getByTestId("price-row-p1").locator("td").nth(1);
    const box = await cell.boundingBox();
    expect(box).not.toBeNull();

    // Drag-select across the product name.
    await page.mouse.move(box.x + 8, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width - 8, box.y + box.height / 2, { steps: 8 });
    await page.mouse.up();
    // Give a real selection a moment, then assert the panel stayed closed.
    await page.waitForTimeout(200);
    await expect(desktopPanel(page)).toHaveCount(0);
  });

  test("the mobile card toggles from the card body", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/product-intel?tab=prices");
    await expect(page.getByTestId("prices-cards")).toBeVisible();

    const card = page.getByTestId("prices-cards").getByTestId("price-card-p1");
    await card.getByText("CeraVe SA Smoothing Cleanser 473ml").first().click();
    await expect(cardPanel(page)).toBeVisible();

    // Clicking inside the panel keeps it open.
    await cardPanel(page).getByText("Their title").click();
    await expect(cardPanel(page)).toBeVisible();

    await page.screenshot({ path: "test-results/screens/product-intel/price-card-click-390.png", animations: "disabled" });
  });

  test("there is no layout shift when a row expands", async ({ page }) => {
    const row = page.getByTestId("price-row-p1");
    const before = await row.boundingBox();
    await row.getByText("CeraVe SA Smoothing Cleanser 473ml").first().click();
    await expect(desktopPanel(page)).toBeVisible();
    const after = await row.boundingBox();
    // The row itself keeps its height and position; only a sleeve is added below it.
    expect(Math.round(after.height)).toBe(Math.round(before.height));
    expect(Math.round(after.y)).toBe(Math.round(before.y));
  });

  test("D2: Edition is gone from the table, the filters and the chips", async ({ page }) => {
    // The offers table has no Edition column.
    await page.getByTestId("price-row-p1").getByText("CeraVe SA Smoothing Cleanser 473ml").first().click();
    const panel = desktopPanel(page);
    await expect(panel).toBeVisible();
    await expect(panel.getByRole("columnheader", { name: "Edition" })).toHaveCount(0);

    // The More filters popover has no Edition control.
    await page.getByRole("button", { name: /More filters/ }).click();
    await expect(page.getByLabel("Edition", { exact: true })).toHaveCount(0);
    // The other filters are still there, so the popover is not empty.
    await expect(page.getByLabel("Record status", { exact: true })).toBeVisible();
    await expect(page.getByLabel("Family", { exact: true })).toBeVisible();
  });

  test("a single-variant header holds only the two product actions", async ({ page }) => {
    await page.getByTestId("price-row-p1").getByText("CeraVe SA Smoothing Cleanser 473ml").first().click();
    const head = desktopPanel(page).locator(".pi-variant-head").first();
    await expect(head).toBeVisible();
    const text = await head.innerText();
    // No title, no "473 ml", no SKU repeated.
    expect(text).not.toContain("Smoothing Cleanser");
    expect(text).not.toContain("473");
    expect(text).not.toContain("CER01");
    // The grey summary line is gone; the two actions use its row.
    expect(text).not.toContain("Ours");
    expect(text).not.toContain("Unit");
    await expect(head.getByTestId("search-stores-p1")).toBeVisible();
    await expect(head.getByTestId("check-price-p1")).toBeVisible();
    // A single variant carries no badge, so the cards are not cluttered.
    await expect(desktopPanel(page).locator(".pi-variant-badge")).toHaveCount(0);
  });
});

/**
 * D3 for a MULTI-variant product. The shared mock deliberately holds only
 * single-variant products, so this spec answers the offers endpoint itself with two
 * variants of the same product rather than editing a fixture every other spec reads.
 */
test.describe("Price Comparison multi-variant header", () => {
  test("each variant leads with a small badge so the cards stay distinguishable", async ({ page }) => {
    await installProductIntelMocks(page);

    // Answer the offers call for p1 with TWO variants: different sizes, same product.
    await page.route(/\/api\/product-intel\/prices\/p1(\?.*)?$/, (route) => route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        product_id: "p1",
        name: "CeraVe SA Smoothing Cleanser",
        variants: [
          {
            id: "v-small",
            title: "CeraVe SA Smoothing Cleanser 236ml",
            size: { unit: "ml", value: 236, text: "236ml" },
            effective_price_lkr: 2450,
            unit_price_lkr: 1038.14,
            candidates_rejected: 0,
            offers: [{
              id: "o-small",
              store_domain: "kikibeauty.lk",
              title: "CeraVe SA 236ml",
              source_url: "https://kikibeauty.lk/a",
              effective_price_lkr: 2300,
              stock_state: "in_stock",
              available: true,
              observed_at: "2026-11-25T08:10:00Z",
            }],
          },
          {
            id: "v-large",
            title: "CeraVe SA Smoothing Cleanser 473ml",
            size: { unit: "ml", value: 473, text: "473ml" },
            effective_price_lkr: 3950,
            unit_price_lkr: 835.1,
            candidates_rejected: 0,
            offers: [],
          },
        ],
      }),
    }));

    await page.goto("/product-intel?tab=prices");
    await page.getByTestId("price-row-p1").getByText("CeraVe SA Smoothing Cleanser 473ml").first().click();

    const panel = page.getByTestId("prices-table").getByTestId("offers-panel-p1");
    await expect(panel).toBeVisible();

    // Both cards exist and each carries its own size badge.
    await expect(panel.getByTestId("variant-badge-v-small")).toHaveText("236 ml");
    await expect(panel.getByTestId("variant-badge-v-large")).toHaveText("473 ml");

    // The second card has NO verified offer and still shows the badge.
    await expect(panel.getByText("No verified competitor offer for this variant.")).toBeVisible();

    // The badges are what tell the two cards apart: the titles are not repeated.
    const heads = await panel.locator(".pi-variant-head").allInnerTexts();
    for (const head of heads) {
      expect(head).not.toContain("CeraVe");
    }

    await page.screenshot({
      path: "test-results/screens/product-intel/price-variant-badges-1440.png",
      animations: "disabled",
    });
  });
});

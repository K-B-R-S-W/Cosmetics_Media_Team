import { test, expect } from "@playwright/test";

import { installProductIntelMocks } from "./support/productIntelMock.mjs";

/** Desktop polish: control sizes, the history panel, panel errors and Back. */
test.use({ viewport: { width: 1440, height: 900 } });

const value = (price, stock = "in_stock") => ({ price, stock });

test("buttons beside inputs share their size", async ({ page }) => {
  await installProductIntelMocks(page);
  await page.goto("/product-intel?tab=prices");
  for (const button of [
    page.getByTestId("check-link-form").getByRole("button", { name: "Check price" }),
    page.getByRole("button", { name: /More filters/ }),
  ]) {
    await expect(button).toHaveCSS("font-size", "13px");
    await expect(button).toHaveCSS("height", "40px");
  }
});

test("price history shows a dated chart with stock markers, and says when nothing is recorded", async ({ page }) => {
  await installProductIntelMocks(page);
  const histories = [
    {
      offer: { title: "A", created_at: "2026-10-01T00:00:00Z", observed_at: "2026-11-25T00:00:00Z", effective_price_lkr: 900, stock_state: "in_stock" },
      history: [
        { event_type: "price_decrease", observed_at: "2026-10-20T00:00:00Z", previous_value: value(1000), current_value: value(900) },
        { event_type: "sold_out", observed_at: "2026-11-01T00:00:00Z", previous_value: value(900), current_value: value(900, "out_of_stock") },
        { event_type: "back_in_stock", observed_at: "2026-11-10T00:00:00Z", previous_value: value(900, "out_of_stock"), current_value: value(900) },
      ],
    },
    { offer: { title: "B", created_at: "2026-11-20T00:00:00Z", observed_at: "2026-11-20T00:00:00Z", effective_price_lkr: 750, stock_state: "in_stock" }, history: [] },
    { offer: { title: "C", effective_price_lkr: null }, history: [] },
  ];
  let next = 0;
  await page.route(/\/api\/product-intel\/changes\?.*offer_id=/, (route) => route.fulfill({ json: histories[next++] }));
  const panel = page.getByTestId("changes-history");
  // A reload each time: one offer's history is cached for the page.
  const open = async () => {
    await page.goto("/product-intel?tab=changes");
    await page.getByRole("button", { name: /^Price history for/ }).first().click();
  };

  await open();
  await expect(panel.getByRole("img", { name: "Product price history" })).toBeVisible();
  await expect(panel.getByTestId("history-x-tick")).toHaveCount(4);
  await expect(panel.getByTestId("history-stock-marker")).toHaveCount(2);
  await expect(panel).toContainText("First seen");
  await expect(panel).toContainText("Last seen");

  await open();
  await expect(panel).toContainText("Price has not changed since");
  await expect(panel.getByTestId("history-x-tick")).toHaveCount(1);

  await open();
  await expect(panel).toContainText("No price has been recorded for this listing yet.");

  await panel.getByRole("button", { name: "Close history" }).click();
  await expect(panel).toHaveCount(0);
});

test("a rejected link has no Retry, a server failure keeps it", async ({ page }) => {
  await installProductIntelMocks(page);
  let status = 400;
  await page.route("**/api/product-intel/checks", (route) => route.fulfill({ status, json: { error: "That is not a product link." } }));
  await page.goto("/product-intel?tab=prices");
  const submit = async () => {
    await page.getByTestId("check-link-input").fill("nonsense");
    await page.getByTestId("check-link-form").getByRole("button", { name: "Check price" }).click();
  };
  const panel = page.getByTestId("check-price-panel");

  await submit();
  await expect(panel.getByRole("alert")).toContainText("That is not a product link.");
  await expect(panel.getByRole("button", { name: "Retry" })).toHaveCount(0);

  await panel.getByRole("button", { name: "Close" }).click();
  status = 503;
  await submit();
  await expect(panel.getByRole("button", { name: "Retry" })).toBeVisible();
});

test("a failed check is shown as an error", async ({ page }) => {
  await installProductIntelMocks(page);
  const check = { id: "c1", own_product_id: "p1", status: "failed", stores: [], error_message: "No listing could be read" };
  await page.route("**/api/product-intel/checks**", (route) => route.fulfill({ json: { check, product: { id: "p1", title: "A" }, created: true } }));
  await page.goto("/product-intel?tab=prices");
  await page.getByTestId("check-link-input").fill("https://cosmetics.lk/products/a");
  await page.getByTestId("check-link-form").getByRole("button", { name: "Check price" }).click();
  await expect(page.getByTestId("check-headline")).toHaveClass(/pi-notice-error/);
});

test("Back returns to the previous tab", async ({ page }) => {
  await installProductIntelMocks(page);
  await page.goto("/product-intel?tab=prices");
  await page.getByRole("button", { name: "Brand Presence" }).or(page.getByRole("tab", { name: "Brand Presence" })).click();
  await expect(page).toHaveURL(/tab=brands/);
  await expect(page.getByTestId("brands-matrix")).toBeVisible();
  await page.goBack();
  await expect(page).toHaveURL(/tab=prices/);
  await expect(page.getByTestId("prices-table")).toBeVisible();
  await page.goForward();
  await expect(page.getByTestId("brands-matrix")).toBeVisible();
});

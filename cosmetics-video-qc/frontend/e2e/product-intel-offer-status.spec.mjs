import { expect, test } from "@playwright/test";

import { createProductIntelFixture, installProductIntelMocks } from "./support/productIntelMock.mjs";

/** Competitor status and our priority on Price Changes and Price Comparison. */
const since = "2026-10-01T00:00:00Z";
const status = (key, label, from = null) => ({ key, label, since: from, fresh: true });

function statusFixture() {
  const fixture = structuredClone(createProductIntelFixture());
  const [price, stock] = fixture.changeRows;
  Object.assign(price, { their_status: status("in_stock", "In stock"), priority: "normal" });
  Object.assign(stock, { their_status: status("out_30", "Out 30+ days", since), priority: "opportunity" });
  // A status change on a listing that is not one of our products: status, no priority.
  fixture.changeRows.push({
    ...stock,
    id: "e3",
    offer_id: "o3",
    title: "Anua Heartleaf Toner 250ml",
    brand_key: "anua",
    event_type: "low_stock",
    previous_value: { price: 5000, stock: "in_stock" },
    current_value: { price: 5000, stock: "in_stock", low_stock_left: 2 },
    their_status: status("low_stock", "Low stock (2 left)"),
    priority: null,
    matched: false,
  });
  const row = fixture.priceRows[0];
  row.priority = "restock";
  row.variants[0].priority = "restock";
  Object.assign(row.variants[0].offers[0], {
    image_url: null,
    status: status("low_stock", "Low stock (3 left)"),
    back_in_stock: true,
  });
  return fixture;
}

// The app-wide health badge answers 503 here: the test server has no live worker.
const UNRELATED = "/api/health/detail";

function watch(page) {
  const problems = [];
  page.on("console", (message) => {
    if (!["error", "warning"].includes(message.type()) || message.location().url.includes(UNRELATED)) return;
    problems.push(message.text());
  });
  page.on("pageerror", (error) => problems.push(error.message));
  page.on("requestfailed", (request) => {
    const reason = request.failure()?.errorText || "";
    if (!reason.includes("ERR_ABORTED")) problems.push(`${request.url()} ${reason}`);
  });
  page.on("response", (response) => {
    if (response.status() >= 400 && !response.url().includes(UNRELATED)) problems.push(`${response.status()} ${response.url()}`);
  });
  return problems;
}

const overflow = (page) => page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 2);

for (const width of [1440, 820, 390]) {
  test(`Price Changes shows status and priority at ${width}px`, async ({ page }, info) => {
    const problems = watch(page);
    await page.setViewportSize({ width, height: 900 });
    await installProductIntelMocks(page, { fixture: statusFixture() });
    await page.goto("/product-intel?tab=changes");
    const list = page.getByTestId("changes-tab").locator(
      '[data-testid="changes-table"]:visible, [data-testid="changes-cards"]:visible',
    );
    await expect(list.getByText("Out 30+ days since 1 Oct")).toBeVisible();
    await expect(list.getByText("Low stock (2 left)")).toBeVisible();
    await expect(list.getByText("Opportunity", { exact: true })).toBeVisible();
    await expect(page.getByTestId("changes-range")).toHaveText("Showing 1–3 of 3");
    await list.scrollIntoViewIfNeeded();
    await page.screenshot({ path: info.outputPath(`changes-${width}.png`), fullPage: true });
    expect(await overflow(page), "no horizontal scroll").toBe(false);

    await page.getByRole("combobox", { name: "Priority" }).selectOption("opportunity");
    await expect(list.getByText("Keune Tinta Color 60ml")).toBeVisible();
    await expect(list.getByText("Anua Heartleaf Toner 250ml")).toHaveCount(0);
    await page.getByRole("combobox", { name: "Priority" }).selectOption("");
    await page.getByRole("combobox", { name: "Their status" }).selectOption("low_stock");
    await expect(list.getByText("Anua Heartleaf Toner 250ml")).toBeVisible();
    await expect(list.getByText("Keune Tinta Color 60ml")).toHaveCount(0);
    await page.getByRole("combobox", { name: "Their status" }).selectOption("preorder");
    await page.screenshot({ path: info.outputPath(`changes-empty-${width}.png`), fullPage: true });
    expect(problems).toEqual([]);
  });

  test(`Price Comparison shows status and priority at ${width}px`, async ({ page }, info) => {
    const problems = watch(page);
    await page.setViewportSize({ width, height: 900 });
    await installProductIntelMocks(page, { fixture: statusFixture() });
    await page.goto("/product-intel?tab=prices");
    const list = page.getByTestId("prices-tab").locator(
      '[data-testid="prices-table"]:visible, [data-testid="prices-cards"]:visible',
    );
    await expect(list.getByTestId("priority-p1")).toHaveText("Restock now");
    await list.getByText("CeraVe SA Smoothing Cleanser 473ml").first().click();
    await expect(list.getByTestId("offer-status-o1")).toHaveText("Low stock (3 left)");
    await expect(list.getByText("Back in stock")).toBeVisible();
    await page.screenshot({ path: info.outputPath(`prices-${width}.png`), fullPage: true });
    expect(await overflow(page), "no horizontal scroll").toBe(false);
    expect(problems).toEqual([]);
  });
}

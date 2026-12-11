import { expect, test } from "@playwright/test";

import { installApiMocks } from "./support/mockApi.mjs";
import { installProductIntelMocks } from "./support/productIntelMock.mjs";

/**
 * "Check price" for one product: the two entry points, live progress, the
 * per-store results with read times and flags, and the error states.
 * Every /checks call is mocked; nothing reaches a store or a database.
 */

const OBSERVED = "2026-12-04T06:00:00Z";

const listing = (key, extra) => ({
  key,
  own_variant_id: "v1",
  variant_label: "473ml",
  title: "CeraVe SA Smoothing Cleanser 473ml",
  url: "https://example.test/listing",
  status: "price_read",
  price_lkr: 8900,
  previous_price_lkr: 8900,
  observed_at: new Date().toISOString(),
  stock_state: "in_stock",
  flags: [],
  ...extra,
});

const store = (id, domain, status, listings = [], extra = {}) => ({
  store_id: id,
  domain,
  name: domain,
  is_own: false,
  status,
  listings,
  ...extra,
});

const RUNNING = [
  store("own", "cosmetics.lk", "price_read", [listing("own:v1", { price_lkr: 9500, previous_price_lkr: 9500 })], { is_own: true }),
  store("s1", "essentials.lk", "queued", [listing("match:1", { status: "queued", observed_at: OBSERVED })]),
];

const DONE = [
  RUNNING[0],
  store("s1", "essentials.lk", "price_read", [
    listing("match:1", {
      title: "CeraVe SA Smoothing Cleanser & Moisturiser Pack 473ml with a deliberately long listing title",
      previous_price_lkr: 9200,
      flags: [{ code: "bundle", label: "Bundle vs single" }],
    }),
  ]),
  store("s2", "kikibeauty.lk", "blocked", [
    listing("match:2", { status: "blocked", observed_at: OBSERVED, message: "http_429", retry_after_sec: 180 }),
  ]),
  store("s3", "realcosmetics.lk", "listing_gone", [
    listing("match:3", { status: "listing_gone", observed_at: OBSERVED, match_state: "pending", message: "HTTP 404" }),
  ]),
  store("s4", "janet.lk", "not_matched"),
];

const check = (status, stores, extra = {}) => ({
  id: "c1",
  own_product_id: "p1",
  status,
  stores,
  changed: false,
  ...extra,
});

async function mockChecks(page, answers, { waiting = false, queuedFor = 0 } = {}) {
  const posts = [];
  let reads = 0;
  await page.route("**/api/product-intel/checks**", async (route) => {
    if (route.request().method() === "POST") {
      posts.push(route.request().postDataJSON());
      return route.fulfill({
        json: {
          check: check("queued", []),
          product: { id: "p1", title: "CeraVe SA Smoothing Cleanser 473ml" },
          created: true,
          wake: { started: true },
        },
      });
    }
    const answer = answers[Math.min(reads, answers.length - 1)];
    reads += 1;
    return route.fulfill({ json: { check: answer, waiting_for_scan: waiting, queued_for_sec: queuedFor } });
  });
  return posts;
}

let problems;

test.beforeEach(async ({ page }) => {
  problems = [];
  page.on("pageerror", (error) => problems.push(error.message));
  page.on("console", (message) => {
    // Failed requests are judged by URL below, not by this generic message.
    const text = message.text();
    if (["error", "warning"].includes(message.type()) && !text.startsWith("Failed to load resource")) {
      problems.push(text);
    }
  });
  page.on("response", (response) => {
    const path = new URL(response.url()).pathname;
    // The app header's health pill has no backend behind it in the fake suite.
    if (response.status() >= 400 && path !== "/api/health/detail") {
      problems.push(`HTTP ${response.status()} ${path}`);
    }
  });
  await installProductIntelMocks(page);
});

for (const width of [1440, 820, 390]) {
  test.describe(`at ${width}px`, () => {
    test.use({ viewport: { width, height: 900 } });

    test("a product row opens the check and shows progress then results", async ({ page }) => {
      const posts = await mockChecks(page, [check("running", RUNNING), check("complete", DONE)]);
      await page.goto("/product-intel?tab=prices");
      const container = page.getByTestId(width > 900 ? "prices-table" : "prices-cards");
      if (width > 900) {
        await page.getByTestId("price-row-p1").getByRole("button", { name: /Expand CeraVe/ }).click();
      } else {
        await page.getByTestId("price-card-p1").getByRole("button", { name: "Show offers" }).click();
      }
      await container.getByTestId("check-price-p1").click();

      const panel = page.getByTestId("check-price-panel");
      await expect(panel.getByTestId("check-headline")).toContainText("Reading stores: 1 of 2 done");
      await expect(panel.getByText("Reading…")).toBeVisible();
      await expect(panel.getByTestId("check-headline")).toContainText("Check complete");
      expect(posts).toEqual([{ productId: "p1" }]);

      await expect(panel.getByTestId("check-flag")).toHaveText("Bundle vs single");
      await expect(panel.getByTestId("check-store-kikibeauty.lk")).toContainText("Blocked, try later");
      await expect(panel.getByTestId("check-store-kikibeauty.lk")).toContainText("Last saved price, observed");
      await expect(panel.getByTestId("check-store-realcosmetics.lk")).toContainText("Listing gone");
      await expect(panel.getByTestId("check-not-matched")).toContainText("janet.lk");

      const overflow = await panel.evaluate((node) => node.scrollWidth - node.clientWidth);
      expect(overflow).toBeLessThanOrEqual(1);
      await page.screenshot({ path: `test-results/claude/check-price-${width}.png` });

      await page.keyboard.press("Escape");
      await expect(panel).toHaveCount(0);
      expect(problems).toEqual([]);
    });

    test("a pasted link says when it is waiting for a scan", async ({ page }) => {
      const posts = await mockChecks(page, [check("queued", [])], { waiting: true });
      await page.goto("/product-intel?tab=prices");
      await page.getByTestId("check-link-input").fill("https://cosmetics.lk/products/our-serum");
      await page.getByTestId("check-link-form").getByRole("button", { name: "Check price" }).click();

      const panel = page.getByTestId("check-price-panel");
      await expect(panel.getByTestId("check-headline")).toContainText("Waiting for scan");
      // The saved matches are listed before the worker has started.
      await expect(panel).not.toContainText("Loading saved matches");
      expect(posts).toEqual([{ url: "https://cosmetics.lk/products/our-serum" }]);
      await page.screenshot({ path: `test-results/claude/check-price-waiting-${width}.png` });
      expect(problems).toEqual([]);
    });
  });
}

test("a refused link shows the reason and no retry", async ({ page }) => {
  await page.route("**/api/product-intel/checks**", (route) =>
    route.fulfill({
      status: 404,
      json: { error: "Product not found." },
    }),
  );
  await page.goto("/product-intel?tab=prices");
  await page.getByTestId("check-link-input").fill("cosmetics.lk/products/brand-new");
  await page.getByTestId("check-link-input").press("Enter");

  const panel = page.getByTestId("check-price-panel");
  await expect(panel.getByRole("alert")).toContainText("Product not found");
  await expect(panel.getByRole("button", { name: "Retry" })).toHaveCount(0);
  expect(problems).toEqual(["HTTP 404 /api/product-intel/checks"]);
});

test("the new row button shares the Competitor Intel button geometry", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const geometry = (locator) =>
    locator.evaluate((node) => {
      const style = getComputedStyle(node);
      return [style.height, style.borderTopLeftRadius, style.fontSize];
    });

  await installApiMocks(page);
  await page.goto("/competitors");
  const reference = page.getByTestId("scan-trends-now");
  await expect(reference).toBeVisible({ timeout: 20000 });
  const expected = await geometry(reference);

  await installProductIntelMocks(page);
  await page.goto("/product-intel?tab=prices");
  await page.getByTestId("price-row-p1").getByRole("button", { name: /Expand CeraVe/ }).click();
  const button = page.getByTestId("prices-table").getByTestId("check-price-p1");
  expect(await geometry(button)).toEqual(expected);
});

for (const width of [1440, 820, 390]) {
  test(`a check nobody picks up says so at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await mockChecks(page, [check("queued", [])], { queuedFor: 300 });
    await page.goto("/product-intel?tab=prices");
    await page.getByTestId("check-link-input").fill("cosmetics.lk/products/our-serum");
    await page.getByTestId("check-link-input").press("Enter");
    await expect(page.getByTestId("check-headline")).toContainText("Still queued after 5 minutes");
    await page.screenshot({ path: `test-results/claude/check-price-stuck-${width}.png` });
    expect(problems).toEqual([]);
  });
}

const ADDED = [
  store("own", "cosmetics.lk", "added", [listing("own:v1", { status: "saved", price_lkr: 3500 })], { is_own: true }),
  store("s1", "essentials.lk", "matched", [
    listing("match:1", {
      status: "saved",
      price_lkr: 3000,
      match_state: "accepted",
      title: "COSRX Advanced Snail 96 Mucin Essence 96ml Twin Pack with a long listing title",
      flags: [{ code: "bundle", label: "Bundle vs single" }],
    }),
  ]),
  store("s4", "janet.lk", "not_matched"),
];

for (const width of [1440, 820, 390]) {
  test(`a new product is added, matched, then checked at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    const job = (status, stores, extra) => check(status, stores, { product_handle: "brand-new", ...extra });
    const posts = [];
    await page.route("**/api/product-intel/checks**", (route) => {
      const request = route.request();
      if (request.method() === "POST") {
        posts.push(request.postDataJSON());
        const first = posts.length === 1;
        return route.fulfill({
          json: {
            check: first ? job("queued", [], { own_product_id: null }) : check("queued", []),
            product: first ? null : { id: "p1", title: "CeraVe SA Smoothing Cleanser 473ml" },
            created: true,
            wake: { started: true },
          },
        });
      }
      const answer = posts.length === 1 ? job("complete", ADDED, { changed: true }) : check("complete", DONE);
      return route.fulfill({ json: { check: answer, waiting_for_scan: false, queued_for_sec: null } });
    });
    await page.goto("/product-intel?tab=prices");
    await page.getByTestId("check-link-input").fill("cosmetics.lk/products/brand-new");
    await page.getByTestId("check-link-input").press("Enter");

    const panel = page.getByTestId("check-price-panel");
    await expect(panel.getByTestId("check-headline")).toContainText("Added and matched");
    await expect(panel.getByRole("heading", { name: "Add and match" })).toBeVisible();
    await expect(panel.getByTestId("check-flag")).toHaveText("Bundle vs single");
    await expect(panel.getByTestId("check-not-matched")).toContainText("No match found");
    await expect(panel.getByRole("alert")).toHaveCount(0);
    const overflow = await panel.evaluate((node) => node.scrollWidth - node.clientWidth);
    expect(overflow).toBeLessThanOrEqual(1);
    await page.screenshot({ path: `test-results/claude/add-product-${width}.png` });

    await panel.getByTestId("check-added-price").click();
    await expect(panel.getByTestId("check-headline")).toContainText("Check complete");
    expect(posts).toEqual([{ url: "cosmetics.lk/products/brand-new" }, { productId: "p1" }]);
    expect(problems).toEqual([]);
  });
}

test("a product our store does not have shows why and can be retried", async ({ page }) => {
  const failed = check("failed", [], {
    product_handle: "gone",
    own_product_id: null,
    error_message: "Our store has no published product at that link.",
  });
  await page.route("**/api/product-intel/checks**", (route) =>
    route.request().method() === "POST"
      ? route.fulfill({ json: { check: failed, product: null, created: true, wake: null } })
      : route.fulfill({ json: { check: failed } }),
  );
  await page.goto("/product-intel?tab=prices");
  await page.getByTestId("check-link-input").fill("cosmetics.lk/products/gone");
  await page.getByTestId("check-link-input").press("Enter");
  const panel = page.getByTestId("check-price-panel");
  await expect(panel.getByTestId("check-headline")).toContainText("no published product");
  await expect(panel.getByRole("button", { name: "Try again" })).toBeVisible();
  expect(problems).toEqual([]);
});

import { expect, test } from "@playwright/test";

import { installProductIntelMocks } from "./support/productIntelMock.mjs";

/**
 * "Search stores" for one product: progress, suggestions with flags, accept and
 * reject, skipped and empty stores, and errors. Every call is mocked; nothing
 * reaches a store or a database.
 */

const IMAGE =
  "data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' width='44' height='44'><rect width='44' height='44' fill='%237c8aa5'/></svg>";

const store = (id, domain, status, extra = {}) => ({
  store_id: id,
  domain,
  status,
  message: null,
  found: 0,
  ...extra,
});

const suggestion = (id, extra) => ({
  id,
  store_id: "s1",
  title: "CeraVe SA Smoothing Cleanser 473ml",
  url: "https://example.test/listing",
  image_url: IMAGE,
  size_text: "473ml",
  for_size: "473ml",
  price: 8900,
  stock_state: "in_stock",
  flags: [],
  can_accept: true,
  status: "suggested",
  ...extra,
});

const SUGGESTIONS = [
  suggestion("a"),
  suggestion("b", {
    title: "CeraVe SA Smoothing Cleanser and Moisturising Cream Twin Pack with a deliberately long listing title 2x473ml",
    image_url: null,
    price: 15900,
    flags: [{ code: "bundle", label: "Bundle vs single" }],
  }),
  suggestion("c", {
    title: "CeraVe SA Smoothing Cleanser 236ml",
    size_text: "236ml",
    price: 4900,
    stock_state: "out_of_stock",
    flags: [{ code: "size", label: "Size differs" }],
    can_accept: false,
  }),
];

const RUNNING = [store("s1", "essentials.lk", "queued"), store("s2", "kikibeauty.lk", "queued")];

const DONE = [
  store("s1", "essentials.lk", "found", { found: 3 }),
  store("s2", "kikibeauty.lk", "none"),
  store("s3", "janet.lk", "already_matched"),
  store("s4", "orionxoxo.lk", "skipped", {
    message: "Not searched: this store's robots.txt does not allow search.",
  }),
  store("s5", "realcosmetics.lk", "blocked", { message: "rate limited" }),
];

const search = (status, stores, extra = {}) => ({
  id: "q1",
  own_product_id: "p1",
  status,
  stores,
  credits_used: 2,
  ...extra,
});

async function mockSearch(page, answers, { waiting = false } = {}) {
  const posts = [];
  const decisions = [];
  let reads = 0;
  await page.route("**/api/product-intel/searches**", (route) => {
    if (route.request().method() === "POST") {
      posts.push(route.request().postDataJSON());
      return route.fulfill({
        json: {
          search: search("queued", []),
          product: { id: "p1", title: "CeraVe SA Smoothing Cleanser 473ml" },
          created: true,
          wake: { started: true },
        },
      });
    }
    const answer = answers[Math.min(reads, answers.length - 1)];
    reads += 1;
    return route.fulfill({
      json: {
        search: answer,
        suggestions: answer.status === "complete" || answer.status === "partial" ? SUGGESTIONS : [],
        waiting_for_scan: waiting,
        queued_for_sec: 0,
      },
    });
  });
  await page.route("**/api/product-intel/suggestions/*", (route) => {
    const { decision } = route.request().postDataJSON();
    decisions.push([new URL(route.request().url()).pathname.split("/").pop(), decision]);
    return route.fulfill({
      json: { status: decision === "confirm" ? "accepted" : "rejected", own_product_id: "p1" },
    });
  });
  return { posts, decisions };
}

let problems;

test.beforeEach(async ({ page }) => {
  problems = [];
  page.on("pageerror", (error) => problems.push(error.message));
  page.on("console", (message) => {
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

async function openSearch(page, width) {
  await page.goto("/product-intel?tab=prices");
  const container = page.getByTestId(width > 900 ? "prices-table" : "prices-cards");
  if (width > 900) {
    await page.getByTestId("price-row-p1").getByRole("button", { name: /Expand CeraVe/ }).click();
  } else {
    await page.getByTestId("price-card-p1").getByRole("button", { name: "Show offers" }).click();
  }
  await container.getByTestId("search-stores-p1").click();
  return page.getByTestId("search-stores-panel");
}

const overflowOf = (locator) => locator.evaluate((node) => node.scrollWidth - node.clientWidth);

for (const width of [1440, 820, 390]) {
  test.describe(`at ${width}px`, () => {
    test.use({ viewport: { width, height: 900 } });

    test("progress, suggestions with flags, then accept and reject", async ({ page }) => {
      const { posts, decisions } = await mockSearch(page, [search("running", RUNNING), search("partial", DONE)]);
      const panel = await openSearch(page, width);

      await expect(panel.getByTestId("search-headline")).toContainText("Searching stores: 0 of 2 done");
      await expect(panel.getByTestId("search-headline")).toContainText("some stores could not be searched");
      expect(posts).toEqual([{ productId: "p1" }]);

      await expect(panel.getByTestId("suggestion")).toHaveCount(3);
      await expect(panel.getByTestId("suggestion-flag")).toHaveText(["Bundle vs single", "Size differs"]);
      await expect(panel.getByTestId("search-store-kikibeauty.lk")).toContainText("No new listings found");
      await expect(panel.getByTestId("search-store-janet.lk")).toContainText("Already matched");
      await expect(panel.getByTestId("search-store-orionxoxo.lk")).toContainText("robots.txt");
      await expect(panel.getByTestId("search-store-realcosmetics.lk")).toContainText("Blocked, try later");
      // Differing barcodes: only Reject is offered.
      await expect(panel.getByTestId("suggestion").nth(2).getByRole("button", { name: "Accept" })).toBeDisabled();

      expect(await overflowOf(panel)).toBeLessThanOrEqual(1);
      await page.screenshot({ path: `test-results/claude/search-stores-${width}.png` });

      await panel.getByTestId("suggestion").nth(0).getByRole("button", { name: "Accept" }).click();
      await expect(panel.getByTestId("suggestion")).toHaveCount(2);
      await panel.getByTestId("suggestion").nth(0).getByRole("button", { name: "Reject" }).click();
      await expect(panel.getByTestId("suggestion")).toHaveCount(1);
      await expect(panel.getByTestId("search-decided")).toContainText("Accepted:");
      await expect(panel.getByTestId("search-decided")).toContainText("Rejected:");
      expect(decisions).toEqual([
        ["a", "confirm"],
        ["b", "reject"],
      ]);
      await page.screenshot({ path: `test-results/claude/search-stores-decided-${width}.png` });

      await page.keyboard.press("Escape");
      await expect(panel).toHaveCount(0);
      expect(problems).toEqual([]);
    });

    test("a search waiting behind a scan says so", async ({ page }) => {
      await mockSearch(page, [search("queued", [])], { waiting: true });
      const panel = await openSearch(page, width);
      await expect(panel.getByTestId("search-headline")).toContainText("Waiting for scan");
      expect(await overflowOf(panel)).toBeLessThanOrEqual(1);
      await page.screenshot({ path: `test-results/claude/search-stores-waiting-${width}.png` });
      expect(problems).toEqual([]);
    });
  });
}

test("a failed start shows the reason and a retry", async ({ page }) => {
  await page.route("**/api/product-intel/searches**", (route) =>
    route.fulfill({ status: 404, json: { error: "Product not found." } }),
  );
  const panel = await openSearch(page, 1440);
  await expect(panel.getByRole("alert")).toContainText("Product not found");
  await expect(panel.getByRole("button", { name: "Retry" })).toBeVisible();
  expect(problems).toEqual(["HTTP 404 /api/product-intel/searches"]);
});

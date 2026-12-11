import { expect, test } from "@playwright/test";

import { buildPriceRows, buildProductOffers, buildReviewQueue } from "../src/lib/productIntel/data.js";
import { toCompactPayload } from "../src/lib/productIntel/priceRows.js";
import { installProductIntelMocks } from "./support/productIntelMock.mjs";

/**
 * Suspect-match warnings on Price Comparison and the Review Queue. The rows are
 * made by the app's own builders from the fixtures below; every call is mocked.
 */

const M1 = "11111111-1111-4111-8111-111111111111";

const offer = (id, store, title, price) => ({
  id,
  store_id: store,
  title,
  source_url: "https://example.test/listing",
  effective_price_lkr: price,
  price_lkr: price,
  currency: "LKR",
  stock_state: "in_stock",
  observed_at: new Date().toISOString(),
});

const match = (id, store, offerId, variant = "v1") => ({
  id,
  own_variant_id: variant,
  store_id: store,
  offer_id: offerId,
  state: "accepted",
  confidence: "confirmed",
  system_rule: "name_confirmed",
  evidence: { edition: { relation: "same" } },
  created_at: new Date().toISOString(),
});

const DATA = {
  ownProducts: [
    { id: "p1", title: "OGX Biotin and Collagen Shampoo 385ml", brand_key: "ogx" },
    { id: "p2", title: "The Ordinary Retinol 1% In Squalane 30ml", brand_key: "theordinary" },
  ],
  ownVariants: [
    { id: "v1", own_product_id: "p1", title: "OGX Biotin and Collagen Shampoo 385ml", effective_price_lkr: 5950 },
    { id: "v2", own_product_id: "p2", title: "The Ordinary Retinol 1% In Squalane 30ml", effective_price_lkr: 8950 },
  ],
  offers: [
    offer("o1", "s1", "OGX Biotin & Collagen Shampoo & Conditioner 385ml with a deliberately long listing title", 11800),
    offer("o2", "s2", "OGX Biotin and Collagen Shampoo 250ml Old Version Ex2027/05", 3900),
    offer("o3", "s1", "The Ordinary Retinol 1% In Squalane 30ml", 8500),
  ],
  matches: [match(M1, "s1", "o1"), match("m2", "s2", "o2"), match("m3", "s1", "o3", "v2")],
  stores: [
    { id: "s1", domain: "libertystore.lk" },
    { id: "s2", domain: "realcosmetics.lk" },
  ],
};

async function mock(page) {
  await installProductIntelMocks(page);
  const rows = buildPriceRows(DATA);
  const decisions = [];
  await page.route("**/api/product-intel/prices?**", (route) =>
    route.fulfill({ json: toCompactPayload({ rows, stores: DATA.stores }) }),
  );
  await page.route("**/api/product-intel/prices/p1", (route) =>
    route.fulfill({
      json: buildProductOffers({
        ...DATA,
        product: DATA.ownProducts[0],
        variants: [DATA.ownVariants[0]],
        matches: DATA.matches.slice(0, 2),
      }),
    }),
  );
  await page.route("**/api/product-intel/review**", (route) => {
    const request = route.request();
    if (request.method() === "POST") {
      decisions.push([new URL(request.url()).pathname.split("/").pop(), request.postDataJSON().decision]);
      return route.fulfill({ json: { match: null } });
    }
    const wanted = new URL(request.url()).searchParams.get("match");
    const matches = wanted
      ? DATA.matches.filter((item) => item.id === wanted)
      : [{ ...DATA.matches[0], state: "pending", system_rule: null }];
    const list = buildReviewQueue({ ...DATA, matches, anyState: Boolean(wanted) });
    return route.fulfill({
      json: {
        view: wanted ? "match" : "pending",
        rows: list,
        total: list.length,
        page: 1,
        pages: 1,
        counts: wanted ? {} : { pending: list.length, decided_by_rules: 0 },
      },
    });
  });
  return decisions;
}

let problems;

test.beforeEach(({ page }) => {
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
    if (response.status() >= 400 && path !== "/api/health/detail") problems.push(`HTTP ${response.status()} ${path}`);
  });
});

const noOverflow = async (page) =>
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(1);

for (const width of [1440, 820, 390]) {
  test.describe(`at ${width}px`, () => {
    test.use({ viewport: { width, height: 900 } });

    test("flags, the count, the filter, then the review of one match", async ({ page }) => {
      const decisions = await mock(page);
      await page.goto("/product-intel?tab=prices");
      const wide = width > 900;
      const list = page.getByTestId(wide ? "prices-table" : "prices-cards");
      const row = (id) => list.getByTestId(`${wide ? "price-row" : "price-card"}-${id}`);

      await expect(row("p1").getByTestId("suspect-count-p1")).toHaveText("2 suspect matches");
      // The cheapest price stays on screen, with its warnings beside it.
      await expect(row("p1")).toContainText("3,900");
      await expect(row("p1").getByTestId("suspect-flag")).toHaveText(["Different size", "Old version"]);
      // Two on the row, the rest behind "+N".
      await expect(row("p1").getByTestId("suspect-flag-more")).toHaveText("+1");
      await expect(row("p1").getByTestId("suspect-flag-more")).toHaveAttribute("title", "Expiry dated");
      await expect(row("p2").getByTestId("suspect-flag")).toHaveCount(0);
      await expect(row("p2").getByTestId("suspect-count-p2")).toHaveCount(0);

      const toggle = page.getByTestId("suspect-toggle");
      await expect(toggle).toContainText("1");
      await toggle.click();
      await expect(toggle).toHaveAttribute("aria-pressed", "true");
      await expect(row("p2")).toHaveCount(0);
      await expect(row("p1")).toBeVisible();

      if (wide) await row("p1").getByRole("button", { name: /Expand OGX/ }).click();
      else await row("p1").getByRole("button", { name: "Show offers" }).click();
      const offers = list.getByTestId("offers-panel-p1");
      await expect(offers).toContainText("Bundle vs single");
      await expect(offers).toContainText("11,800");
      await page.screenshot({ path: `test-results/claude/suspect-prices-${width}.png`, fullPage: true });
      await noOverflow(page);

      await offers.getByTestId(`review-match-${M1}`).click();
      const review = page.getByTestId("review-tab");
      await expect(review.getByRole("heading", { name: "Reviewing one match" })).toBeVisible();
      await expect(review.getByTestId("review-match-state")).toContainText("accepted");
      await expect(review.getByTestId("suspect-flag").first()).toHaveText("Bundle vs single");
      await noOverflow(page);
      await page.screenshot({ path: `test-results/claude/suspect-review-${width}.png`, fullPage: true });
      expect(decisions).toEqual([]); // looking at a flag writes nothing

      await review.getByRole("button", { name: "Different product" }).click();
      await expect(review).toContainText("Rejected.");
      expect(decisions).toEqual([[M1, "reject"]]);

      await review.getByTestId("review-back-to-prices").click();
      await expect(page.getByTestId("suspect-toggle")).toHaveAttribute("aria-pressed", "true");
      expect(problems).toEqual([]);
    });

    test("the pending queue shows the same warnings", async ({ page }) => {
      await mock(page);
      await page.goto("/product-intel?tab=review");
      const queue = page.getByTestId("review-queue");
      await expect(queue.getByTestId("suspect-flag").first()).toHaveText("Bundle vs single");
      await noOverflow(page);
      await page.screenshot({ path: `test-results/claude/suspect-queue-${width}.png`, fullPage: true });
      expect(problems).toEqual([]);
    });
  });
}

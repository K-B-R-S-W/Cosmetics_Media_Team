import fs from "node:fs/promises";
import path from "node:path";

import { test, expect } from "@playwright/test";

import { installProductIntelMocks } from "./support/productIntelMock.mjs";

/**
 * The Bright Data fallback facts in the Scan popup, at three viewports.
 *
 * MOCKED UI PASS: no store is contacted, no scan is started and the provider is
 * never called. The mock carries the worker's real `details.brightdata` shape,
 * so this proves the rendering only.
 *
 * Screenshots -> docs/product-intel/19-brightdata-*.png
 */
const OUT = path.resolve("..", "docs", "product-intel");

function json(route, payload, status = 200) {
  return route.fulfill({ status, contentType: "application/json", body: JSON.stringify(payload) });
}

const FALLBACK_OK = {
  pages_by_method: { direct: 3, brightdata_fallback: 6 },
  pages: [{ page: 4, method: "brightdata_fallback" }],
  credits_reserved: 6,
  budget_remaining: 4494,
  monthly_ceiling: 4500,
  page_cap_reached: false,
  failure_reason: null,
  activated_by: "http_429_after_retry",
  requests: 6,
};

const FALLBACK_FAILED = {
  pages_by_method: { direct: 0, brightdata_fallback: 1 },
  credits_reserved: 1,
  budget_remaining: 4499,
  monthly_ceiling: 4500,
  page_cap_reached: false,
  failure_reason: "brightdata_page_html",
  activated_by: "direct_blocked_within_window",
  requests: 1,
};

function store(overrides) {
  return {
    is_enabled: true,
    platform: "shopify",
    brand_source: "vendor",
    barcode_source: "none",
    stock_source: "feed",
    brand_scope_available: false,
    background_job: false,
    apify_fallback_enabled: false,
    tracked_urls: 0,
    rate_limited_until: null,
    rate_limit: null,
    brightdata: null,
    errors: [],
    ...overrides,
  };
}

function ownStore(brightdata, latest) {
  return store({
    id: "s-own",
    domain: "cosmetics.lk",
    display_name: "Cosmetics.lk",
    is_own: true,
    extraction_route: "shopify_feed_country_lk",
    products: 1240,
    latest,
    last_complete: {
      id: "ss-own",
      store_id: "s-own",
      status: "complete",
      scope: "full_catalogue",
      finished_at: "2026-12-02T08:00:00Z",
      records_read: 1240,
      pages_read: 9,
    },
    brightdata,
  });
}

const COMPETITOR = store({
  id: "s-kiki",
  domain: "kikibeauty.lk",
  display_name: "Kiki Beauty",
  is_own: false,
  extraction_route: "shopify_feed",
  products: 365,
  latest: {
    id: "ss-kiki",
    store_id: "s-kiki",
    status: "complete",
    scope: "full_catalogue",
    finished_at: "2026-12-02T08:05:00Z",
    records_read: 365,
    errors: [],
  },
});

function ownLatest(overrides = {}) {
  return {
    id: "ss-own",
    store_id: "s-own",
    status: "complete",
    scope: "full_catalogue",
    finished_at: "2026-12-02T08:00:00Z",
    records_read: 1240,
    errors: [],
    ...overrides,
  };
}

async function install(page, own) {
  await installProductIntelMocks(page);
  await page.route("**/api/product-intel/**", async (route) => {
    const pathname = new URL(route.request().url()).pathname;
    if (pathname.endsWith("/api/product-intel/stores")) {
      return json(route, {
        stores: [own, COMPETITOR],
        tracked_urls: { "s-own": 0, "s-kiki": 0 },
        counts: { verified_matches: 1439, competitors: 1 },
        scans: [],
      });
    }
    if (pathname.endsWith("/api/product-intel/scans/estimate")) {
      return json(route, {
        stores: [own, COMPETITOR],
        first_scan: false,
        apify_cap_usd: 0,
        wake: { enabled: true, provider: "fly" },
      });
    }
    return route.fallback();
  });
}

async function openPopup(page, own, width, height) {
  await page.setViewportSize({ width, height });
  await install(page, own);
  await page.goto("/product-intel?tab=prices");
  await expect(page.getByTestId("product-intel-status-card")).toBeVisible({ timeout: 30000 });
  await page.getByTestId("product-scan-open").click();
  await expect(page.getByTestId("product-scan-dialog")).toBeVisible();
}

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  await fs.mkdir(OUT, { recursive: true });
});

test("a fallback scan says so, with pages, credits and budget left", async ({ page }) => {
  await openPopup(page, ownStore(FALLBACK_OK, ownLatest()), 1440, 900);

  const row = page.getByTestId("scan-own-row");
  await expect(row.getByTestId("scan-brightdata-chip")).toContainText(
    "Via Bright Data",
  );
  await expect(row.getByTestId("scan-brightdata-facts")).toContainText(
    "6 of 9 pages via fallback",
  );
  await expect(row.getByTestId("scan-brightdata-facts")).toContainText("6 credits used");
  // The budget left is one click away, in Details.
  await row.getByRole("button", { name: "Details" }).click();
  await expect(row).toContainText("4,494 of 4,500 left");

  await page.getByTestId("product-scan-dialog").screenshot({
    path: path.join(OUT, "19-brightdata-1440.png"),
  });
});

test("a provider failure names the reason behind Details", async ({ page }) => {
  await openPopup(
    page,
    ownStore(
      FALLBACK_FAILED,
      ownLatest({
        status: "blocked",
        records_read: 0,
        error_class: "brightdata_page_html",
        errors: [
          { class: "brightdata_page_html", message: "Bright Data record has no page_html" },
        ],
      }),
    ),
    1024,
    768,
  );

  const row = page.getByTestId("scan-own-row");
  await expect(row.getByTestId("scan-brightdata-chip")).toBeVisible();
  await row.getByRole("button", { name: "Details" }).click();
  await row.getByText("Technical details").click();
  await expect(row.getByText(/Bright Data record has no page_html/)).toBeVisible();

  await page.getByTestId("product-scan-dialog").screenshot({
    path: path.join(OUT, "19-brightdata-1024.png"),
  });
});

test("the same facts fit the phone viewport", async ({ page }) => {
  await openPopup(page, ownStore(FALLBACK_OK, ownLatest()), 390, 844);

  const row = page.getByTestId("scan-own-row");
  await expect(row.getByTestId("scan-brightdata-facts")).toContainText("6 of 9 pages via fallback");
  await row.getByRole("button", { name: "Details" }).click();
  await expect(row).toContainText("4,494 of 4,500 left");
  await page.getByTestId("product-scan-dialog").screenshot({
    path: path.join(OUT, "19-brightdata-390.png"),
  });
});

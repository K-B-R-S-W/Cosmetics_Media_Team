import fs from "node:fs/promises";
import path from "node:path";

import { test, expect } from "@playwright/test";

import { installProductIntelMocks } from "./support/productIntelMock.mjs";

/**
 * PART B — Stop for a queued scan that a newer Partial row was hiding.
 *
 * Reported on production data: the header said Scanning and the banner said
 * the scan was queued, but the Scan popup had no Stop. The popup seeded its
 * live scan only from each store's `latest` store-scan row; a NEWER partial row
 * for the same store hid the older queued parent, so Stop never rendered.
 *
 * This spec reproduces that exact shape with the existing fake-Supabase/mocked
 * Product Intel harness: no real scan, no Apify call, no worker.
 *
 * Screenshots -> docs/product-intel/18-live-scan-*.png
 */

const OUT = path.resolve("..", "docs", "product-intel");

const STORE_OWN = {
  id: "s-own",
  domain: "cosmetics.lk",
  display_name: "Cosmetics.lk",
  is_own: true,
  is_enabled: true,
  platform: "shopify",
  extraction_route: "shopify_feed_country_lk",
  brand_scope_available: false,
  estimate: { duration_sec: 10, duration_source: "first_run", max_records: 1239, cost_usd: 0 },
  latest: {
    id: "ss-own",
    scan_id: "scan-old",
    store_id: "s-own",
    status: "complete",
    scope: "full_catalogue",
    finished_at: "2026-11-25T08:00:00Z",
    duration_sec: 10,
    records_read: 1239,
    errors: [],
  },
  products: 1239,
  tracked_urls: 0,
};

const STORE_ANGELS = {
  id: "s-angels",
  domain: "angelsbeauty.lk",
  display_name: "Angels Beauty",
  is_own: false,
  is_enabled: true,
  platform: "shopify",
  extraction_route: "shopify_feed",
  brand_scope_available: false,
  estimate: { duration_sec: 90, duration_source: "test", max_records: 510, cost_usd: 0 },
  // The NEWER row: this is what hid the older queued parent scan.
  latest: {
    id: "ss-angels-new",
    scan_id: "scan-new",
    store_id: "s-angels",
    status: "partial",
    scope: "full_catalogue",
    finished_at: "2026-11-30T10:30:00Z",
    duration_sec: 62,
    records_read: 480,
    errors: [],
  },
  products: 480,
  tracked_urls: 0,
};

const STORE_KIKI = {
  id: "s-kiki",
  domain: "kikibeauty.lk",
  display_name: "Kiki Beauty",
  is_own: false,
  is_enabled: true,
  platform: "woocommerce",
  extraction_route: "woo_store_api",
  brand_scope_available: false,
  estimate: { duration_sec: 120, duration_source: "test", max_records: 365, cost_usd: 0 },
  latest: {
    id: "ss-kiki",
    scan_id: "scan-old",
    store_id: "s-kiki",
    status: "complete",
    scope: "full_catalogue",
    finished_at: "2026-11-25T08:10:00Z",
    duration_sec: 120,
    records_read: 365,
    errors: [],
  },
  products: 365,
  tracked_urls: 0,
};

const STORES = [STORE_OWN, STORE_ANGELS, STORE_KIKI];

function json(route, payload, status = 200) {
  return route.fulfill({
    status,
    contentType: "application/json",
    body: JSON.stringify(payload),
  });
}

function liveStores(state) {
  return state.stuck ? [] : [{ store_id: "s-angels", status: state.status, scope: "full_catalogue" }];
}

function storesPayload(state) {
  return {
    stores: STORES,
    tracked_urls: {},
    tracked_note: "tracked from verified matches only",
    counts: { verified_matches: 0, competitors: 2 },
    scans: [
      {
        id: "scan-new",
        mode: "full_catalogue",
        scope: "full_catalogue",
        status: "partial",
        created_at: "2026-11-30T10:00:00Z",
        stores: [
          { id: "ss-angels-new", store_id: "s-angels", domain: "angelsbeauty.lk", status: "partial" },
        ],
      },
      {
        // The older parent, still live when the page loaded.
        id: "scan-live",
        mode: "full_catalogue",
        scope: "full_catalogue",
        status: state.status,
        created_at: "2026-11-29T09:00:00Z",
        stores: liveStores(state),
      },
    ],
  };
}

function scanPayload(state) {
  return {
    scan: {
      id: "scan-live",
      mode: "full_catalogue",
      scope: "full_catalogue",
      status: state.status,
      created_at: "2026-11-29T09:00:00Z",
      stop_requested_at: state.status === "stopped" ? "2026-11-30T12:00:00Z" : null,
    },
    stores: liveStores(state).map((row) => ({
      ...row,
      id: "ss-angels-live",
      domain: "angelsbeauty.lk",
    })),
    jobs: state.stuck ? [] : [{ id: "job-1", store_id: "s-angels", status: "queued" }],
    worker: null,
  };
}

async function installLiveScanMocks(page, state) {
  await installProductIntelMocks(page);
  await page.route("**/api/product-intel/**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const pathname = url.pathname;
    const method = request.method();

    if (pathname.endsWith("/api/product-intel/stores")) {
      return json(route, storesPayload(state));
    }
    if (pathname.endsWith("/api/product-intel/scans/estimate")) {
      return json(route, {
        stores: STORES,
        first_scan: false,
        apify_cap_usd: 0,
        wake: { enabled: true, provider: "fly" },
      });
    }
    if (pathname.endsWith("/api/product-intel/scans") && method === "POST") {
      return json(route, { error: "no start expected in this spec" }, 500);
    }
    if (pathname.includes("/api/product-intel/scans/scan-live/stop") && method === "POST") {
      state.stopRequests.push("scan-live");
      state.status = "stopped";
      return json(route, { scan: { id: "scan-live", status: "stopped" } });
    }
    if (pathname.includes("/api/product-intel/scans/") && method === "GET") {
      return json(route, scanPayload(state));
    }
    return route.fallback();
  });
}

async function openPopup(page) {
  await page.goto("/product-intel?tab=prices");
  await expect(page.getByTestId("product-intel-status-card")).toBeVisible({ timeout: 30000 });
  await page.getByTestId("product-scan-open").click();
  await expect(page.getByTestId("product-scan-dialog")).toBeVisible();
}

test.beforeAll(async () => {
  await fs.mkdir(OUT, { recursive: true });
});

test("Stop is visible for a queued scan hidden behind a newer partial row", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const state = { status: "queued", stuck: false, stopRequests: [] };
  await installLiveScanMocks(page, state);
  await openPopup(page);

  // The page resumes the live parent, so the banner reports the queued scan.
  const banner = page.getByTestId("scan-banner");
  await expect(banner).toBeVisible({ timeout: 20000 });

  // THE FIX: Stop renders from the live parent id, not from a store's latest row.
  const stop = page.getByTestId("scan-footer-stop");
  await expect(stop).toBeVisible({ timeout: 15000 });

  // The progress area and the row badges use the LIVE scan's store rows.
  await expect(page.getByTestId("scan-progress")).toBeVisible({ timeout: 15000 });
  await expect(page.getByTestId("scan-progress")).toContainText("0 of 1 stores finished");
  await expect(page.getByTestId("scan-row-angelsbeauty.lk")).toContainText("Queued");
  await page.screenshot({ path: path.join(OUT, "18-live-scan-stop-visible.png"), fullPage: false });

  // Stop goes through the existing dialog and the existing stop API.
  await stop.click();
  await expect(page.getByTestId("stop-product-scan-dialog")).toBeVisible();
  await page.getByTestId("stop-product-scan-confirm").click();

  await expect.poll(() => state.stopRequests).toEqual(["scan-live"]);
  await expect(page.getByTestId("scan-footer-stop")).toBeHidden();
  // The banner clears once the page's own poll sees the stopped scan.
  await expect(banner).toBeHidden({ timeout: 20000 });
  await page.screenshot({ path: path.join(OUT, "18-live-scan-stopped.png"), fullPage: false });
});

test("a stuck parent with no live store rows still offers Stop and closes", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const state = { status: "queued", stuck: true, stopRequests: [] };
  await installLiveScanMocks(page, state);
  await openPopup(page);

  const stop = page.getByTestId("scan-footer-stop");
  await expect(stop).toBeVisible({ timeout: 15000 });

  await stop.click();
  await expect(page.getByTestId("stop-product-scan-dialog")).toBeVisible();
  await page.getByTestId("stop-product-scan-confirm").click();

  await expect.poll(() => state.stopRequests).toEqual(["scan-live"]);
  await expect(page.getByTestId("scan-footer-stop")).toBeHidden();
  await expect(page.getByTestId("scan-banner")).toBeHidden({ timeout: 20000 });
});

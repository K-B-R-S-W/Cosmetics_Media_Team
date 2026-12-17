import fs from "node:fs/promises";
import path from "node:path";

import { test, expect } from "@playwright/test";

import { installProductIntelMocks } from "./support/productIntelMock.mjs";

const PHASE = process.env.PI_UI_SHOT_PHASE || "after";
const OUT = path.resolve("test-results", "pi-scan-popup-ui", PHASE);

const STORE_OWN = {
  id: "s-own",
  domain: "cosmetics.lk",
  display_name: "Cosmetics.lk",
  is_own: true,
  is_enabled: true,
  platform: "shopify",
  extraction_route: "shopify_feed_country_lk",
  brand_scope_available: false,
  estimate: { duration_sec: 150, duration_source: "shopify_feed_30s_page", max_records: 1239, cost_usd: 0 },
  latest: {
    id: "ss-own",
    scan_id: "scan-prev",
    store_id: "s-own",
    status: "complete",
    scope: "full_catalogue",
    finished_at: "2026-12-03T10:00:00Z",
    duration_sec: 42,
    records_read: 1239,
    pages_read: 5,
    note: "retrieved via Bright Data fallback: 5 pages (0 direct), 5 credits, 4479 of 4500 left",
    errors: [],
  },
  last_complete: {
    id: "ss-own",
    scan_id: "scan-prev",
    store_id: "s-own",
    status: "complete",
    scope: "full_catalogue",
    finished_at: "2026-12-03T10:00:00Z",
    duration_sec: 42,
    records_read: 1239,
    pages_read: 5,
    errors: [],
  },
  brightdata: {
    pages_by_method: { direct: 0, brightdata_fallback: 5 },
    credits_reserved: 5,
    budget_remaining: 4479,
    monthly_ceiling: 4500,
    page_cap_reached: false,
    failure_reason: null,
  },
  products: 1239,
  tracked_urls: 0,
};

const STORE_LIBERTY = {
  id: "s-liberty",
  domain: "libertystore.lk",
  display_name: "Liberty Store",
  is_own: false,
  is_enabled: true,
  platform: "shopify",
  extraction_route: "shopify_feed",
  brand_scope_available: false,
  estimate: { duration_sec: 480, duration_source: "shopify_feed_30s_page", max_records: 3931, cost_usd: 0 },
  latest: {
    id: "ss-liberty",
    scan_id: "scan-prev",
    store_id: "s-liberty",
    status: "complete",
    scope: "full_catalogue",
    finished_at: "2026-12-03T09:00:00Z",
    duration_sec: 210,
    records_read: 3931,
    pages_read: 16,
    errors: [],
  },
  last_complete: {
    id: "ss-liberty",
    scan_id: "scan-prev",
    store_id: "s-liberty",
    status: "complete",
    scope: "full_catalogue",
    finished_at: "2026-12-03T09:00:00Z",
    duration_sec: 210,
    records_read: 3931,
    pages_read: 16,
    errors: [],
  },
  brightdata: {
    pages_by_method: { direct: 2, brightdata_fallback: 14 },
    credits_reserved: 14,
    budget_remaining: 4462,
    monthly_ceiling: 4500,
    page_cap_reached: false,
    failure_reason: null,
  },
  products: 3931,
  tracked_urls: 84,
};

const STORE_FAILED = {
  id: "s-angels",
  domain: "angelsbeauty.lk",
  display_name: "Angels Beauty",
  is_own: false,
  is_enabled: true,
  platform: "shopify",
  extraction_route: "shopify_feed",
  brand_scope_available: false,
  estimate: { duration_sec: 90, duration_source: "shopify_feed_30s_page", max_records: 510, cost_usd: 0 },
  latest: {
    id: "ss-angels",
    scan_id: "scan-prev",
    store_id: "s-angels",
    status: "failed",
    scope: "full_catalogue",
    finished_at: "2026-12-03T08:30:00Z",
    duration_sec: 120,
    records_read: 220,
    expected_records: 510,
    pages_read: 1,
    error_class: "stale",
    errors: [{ class: "stale", message: "Product Intel worker heartbeat expired" }],
  },
  last_complete: {
    id: "ss-angels-ok",
    scan_id: "scan-older",
    store_id: "s-angels",
    status: "complete",
    scope: "full_catalogue",
    finished_at: "2026-11-30T08:00:00Z",
    duration_sec: 90,
    records_read: 510,
    pages_read: 3,
    errors: [],
  },
  products: 510,
  tracked_urls: 109,
};

const STORE_WATSANS = {
  id: "s-watsans",
  domain: "watsans.lk",
  display_name: "Watsans",
  is_own: false,
  is_enabled: true,
  platform: "custom",
  extraction_route: "custom_watsans",
  brand_scope_available: true,
  estimate: { duration_sec: 4860, duration_source: "last_scan", max_records: 2786, cost_usd: 0 },
  latest: {
    id: "ss-watsans",
    scan_id: "scan-prev",
    store_id: "s-watsans",
    status: "partial",
    scope: "brand_scoped",
    finished_at: "2026-12-02T08:00:00Z",
    duration_sec: 1800,
    records_read: 1200,
    expected_records: 2786,
    pages_read: 120,
    error_class: "stopped",
    note: "Stopped by user; the worker went offline",
    errors: [],
  },
  last_complete: {
    id: "ss-watsans-ok",
    scan_id: "scan-older",
    store_id: "s-watsans",
    status: "complete",
    scope: "full_catalogue",
    finished_at: "2026-11-28T08:00:00Z",
    duration_sec: 4769,
    records_read: 2786,
    errors: [],
  },
  products: 2786,
  tracked_urls: 67,
};

const EXTRA_STORES = Array.from({ length: 12 }, (_, idx) => {
  const n = idx + 1;
  return {
    id: `s-extra-${n}`,
    domain: `beautyshop${n}.lk`,
    display_name: `Beauty Shop ${n}`,
    is_own: false,
    is_enabled: true,
    platform: "shopify",
    extraction_route: "shopify_feed",
    brand_scope_available: false,
    estimate: { duration_sec: 60, duration_source: "shopify_feed_30s_page", max_records: 154, cost_usd: 0 },
    latest: {
      id: `ss-extra-${n}`,
      scan_id: "scan-prev",
      store_id: `s-extra-${n}`,
      status: "complete",
      scope: "full_catalogue",
      finished_at: "2026-12-01T08:00:00Z",
      duration_sec: 30,
      records_read: 154,
      pages_read: 1,
      errors: [],
    },
    last_complete: {
      id: `ss-extra-${n}`,
      scan_id: "scan-prev",
      store_id: `s-extra-${n}`,
      status: "complete",
      scope: "full_catalogue",
      finished_at: "2026-12-01T08:00:00Z",
      duration_sec: 30,
      records_read: 154,
      pages_read: 1,
      errors: [],
    },
    products: 154,
    tracked_urls: 31,
  };
});

const STORES = [STORE_OWN, STORE_LIBERTY, STORE_FAILED, STORE_WATSANS, ...EXTRA_STORES];

function json(route, payload, status = 200) {
  return route.fulfill({
    status,
    contentType: "application/json",
    body: JSON.stringify(payload),
  });
}

function buildRunningScan(mode) {
  const now = Date.now();
  const startedAt = new Date(now - 23 * 60_000 - 1_000).toISOString();
  const retryAt = new Date(now + 44_000).toISOString();
  const competitors = STORES.filter((s) => !s.is_own);
  const storeRows = competitors.map((store, index) => {
    if (index < 5) {
      return {
        id: `ss-live-${store.id}`,
        scan_id: "scan-live",
        store_id: store.id,
        domain: store.domain,
        status: "complete",
        scope: "full_catalogue",
        records_read: store.products,
      };
    }
    if (index === 5) {
      if (mode === "rate_limit") {
        return {
          id: `ss-live-${store.id}`,
          scan_id: "scan-live",
          store_id: store.id,
          domain: store.domain,
          status: "running",
          scope: "full_catalogue",
          records_read: 100,
          rate_limited_until: retryAt,
          rate_limit: { host: store.domain, retry_after_sec: 44, retry_at: retryAt },
          progress: { phase: "waiting_rate_limit", waiting_until: retryAt, pages_read: 3, pages_expected: 16 },
        };
      }
      return {
        id: `ss-live-${store.id}`,
        scan_id: "scan-live",
        store_id: store.id,
        domain: store.domain,
        status: "running",
        scope: "full_catalogue",
        records_read: 154,
        progress: { phase: "matching", pages_read: 6, pages_expected: 6 },
      };
    }
    return {
      id: `ss-live-${store.id}`,
      scan_id: "scan-live",
      store_id: store.id,
      domain: store.domain,
      status: "queued",
      scope: "full_catalogue",
      records_read: 0,
    };
  });
  return {
    scan: {
      id: "scan-live",
      mode: "full_catalogue",
      scope: "full_catalogue",
      status: "running",
      started_at: startedAt,
      created_at: startedAt,
      stop_requested_at: null,
    },
    stores: storeRows,
    jobs: storeRows.map((row) => ({
      id: `job-${row.store_id}`,
      scan_id: "scan-live",
      store_id: row.store_id,
      status: row.status,
    })),
    worker: {
      heartbeat_fresh: true,
      running_job_kind: "product_intel",
      active_job_id: `job-${competitors[5].id}`,
      active_job_kind: "product_intel",
      active_store_id: competitors[5].id,
    },
  };
}

function buildFailedTerminalScan() {
  return {
    scan: {
      id: "scan-failed",
      mode: "full_catalogue",
      scope: "full_catalogue",
      status: "failed",
      started_at: "2026-12-04T09:00:00Z",
      finished_at: "2026-12-04T09:05:00Z",
      stop_requested_at: null,
    },
    stores: [
      {
        id: "ss-f-1",
        scan_id: "scan-failed",
        store_id: "s-angels",
        domain: "angelsbeauty.lk",
        status: "failed",
        error_class: "stale",
        errors: [{ class: "stale", message: "Product Intel worker heartbeat expired" }],
      },
      {
        id: "ss-f-2",
        scan_id: "scan-failed",
        store_id: "s-liberty",
        domain: "libertystore.lk",
        status: "complete",
        records_read: 3931,
      },
    ],
    jobs: [],
    worker: { heartbeat_fresh: true, running_job_kind: null },
  };
}

async function installHarness(page, state) {
  await installProductIntelMocks(page);
  await page.route("**/api/health/detail", async (route) =>
    json(route, {
      status: "ok",
      reason: "ready",
      worker: "online",
      busy: state.mode === "rate_limit" || state.mode === "matching",
      onDemandWorker: true,
      displayState: state.mode === "rate_limit" || state.mode === "matching" ? "busy" : "online",
      heartbeatFreshness: "fresh",
    }),
  );
  await page.route("**/api/product-intel/**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const pathname = url.pathname;
    const method = request.method();

    if (pathname.endsWith("/api/product-intel/stores")) {
      const scans =
        state.mode === "rate_limit" || state.mode === "matching"
          ? [buildRunningScan(state.mode).scan]
          : state.mode === "failed_banner"
            ? [{ id: "scan-failed", status: "running", created_at: "2026-12-04T09:00:00Z" }]
            : [];
      return json(route, {
        stores: state.stores || STORES,
        tracked_urls: {},
        tracked_note: "tracked from verified matches only",
        counts: { verified_matches: 668, competitors: STORES.length - 1 },
        scans,
      });
    }
    if (pathname.endsWith("/api/product-intel/scans/estimate")) {
      return json(route, {
        stores: state.stores || STORES,
        first_scan: false,
        apify_cap_usd: 0,
        wake: { enabled: true, provider: "fly" },
      });
    }
    if (pathname.includes("/api/product-intel/scans/") && method === "GET") {
      if (state.mode === "failed_banner") {
        return json(route, buildFailedTerminalScan());
      }
      return json(route, buildRunningScan(state.mode));
    }
    return route.fallback();
  });
}

test.beforeAll(async () => {
  await fs.mkdir(OUT, { recursive: true });
});

test("Capture Scan popup UI states: idle, Bright Data, failed, Details, running rate-limit & matching, page banner", async ({ page }) => {
  const consoleErrors = [];
  const pageErrors = [];
  page.on("console", (msg) => {
    if (msg.type() === "error") consoleErrors.push(msg.text());
  });
  page.on("pageerror", (err) => pageErrors.push(String(err)));

  await page.setViewportSize({ width: 1280, height: 860 });
  const state = { mode: "idle" };
  await installHarness(page, state);

  await page.goto("/product-intel?tab=prices");
  await expect(page.getByTestId("product-intel-status-card")).toBeVisible({ timeout: 30000 });
  await page.getByTestId("product-scan-open").click();
  await expect(page.getByTestId("product-scan-dialog")).toBeVisible();
  await page.getByTestId("scan-check-libertystore.lk").click();
  await page.getByTestId("scan-check-angelsbeauty.lk").click();
  await page.screenshot({ path: path.join(OUT, "01-idle-popup-1280.png"), fullPage: false });

  const angelsRow = page.getByTestId("scan-row-angelsbeauty.lk");
  await angelsRow.getByRole("button", { name: /Details/i }).click();
  await expect(angelsRow.getByTestId("scan-store-notice-detail")).toBeVisible();
  if (PHASE === "after") {
    await expect(angelsRow.getByTestId("scan-store-notice-detail")).toContainText(
      /worker stopped before this store finished/i,
    );
    const libertyRow = page.getByTestId("scan-row-libertystore.lk");
    await expect(libertyRow.getByTestId("scan-brightdata-chip")).toHaveText("Via Bright Data");
    await expect(libertyRow.getByTestId("scan-brightdata-facts")).toHaveText(
      "14 of 16 pages via fallback · 14 credits used",
    );
  }
  await page.screenshot({ path: path.join(OUT, "02-failed-details-1280.png"), fullPage: false });

  if (PHASE === "after") {
    const bodyOverflow1280 = await page.evaluate(() => {
      const dialog = document.querySelector('[data-testid="product-scan-dialog"]');
      return dialog ? dialog.scrollWidth - dialog.clientWidth : 0;
    });
    expect(bodyOverflow1280).toBeLessThanOrEqual(1);

    await page.getByTestId("scan-tracked-disclosure").scrollIntoViewIfNeeded();
    await page.getByTestId("scan-tracked-disclosure").click();
    await page.screenshot({ path: path.join(OUT, "08-scope-and-bottom-1280.png"), fullPage: false });

    await page.getByTestId("scan-close").click();
    await expect(page.getByTestId("product-scan-dialog")).toBeHidden();
    await page.getByTestId("product-scan-open").click();
    await expect(page.getByTestId("product-scan-dialog")).toBeVisible();
  }

  await page.setViewportSize({ width: 1024, height: 800 });
  await page.screenshot({ path: path.join(OUT, "03-idle-popup-1024.png"), fullPage: false });
  if (PHASE === "after") {
    const overflow1024 = await page.evaluate(() => {
      const dialog = document.querySelector('[data-testid="product-scan-dialog"]');
      return dialog ? dialog.scrollWidth - dialog.clientWidth : 0;
    });
    expect(overflow1024).toBeLessThanOrEqual(1);
  }

  await page.setViewportSize({ width: 390, height: 844 });
  await page.screenshot({ path: path.join(OUT, "04-idle-popup-390.png"), fullPage: false });
  if (PHASE === "after") {
    const overflow390 = await page.evaluate(() => {
      const dialog = document.querySelector('[data-testid="product-scan-dialog"]');
      return dialog ? dialog.scrollWidth - dialog.clientWidth : 0;
    });
    expect(overflow390).toBeLessThanOrEqual(1);
  }

  await page.setViewportSize({ width: 1280, height: 860 });
  state.mode = "rate_limit";
  await page.goto("/product-intel?tab=prices");
  await expect(page.getByTestId("scan-banner")).toBeVisible({ timeout: 20000 });
  await page.getByTestId("product-scan-open").click();
  await expect(page.getByTestId("scan-progress")).toBeVisible({ timeout: 15000 });
  if (PHASE === "after") {
    await expect(page.getByTestId("scan-footer-stop")).toContainText("Stop scan");
    await expect(page.getByTestId("scan-footer-reason")).toContainText("A scan is running");
  }
  await page.screenshot({ path: path.join(OUT, "05-running-rate-limit-1280.png"), fullPage: false });

  if (PHASE === "after") {
    await page.getByTestId("scan-footer-stop").click();
    const stopDlg = page.getByTestId("stop-product-scan-dialog");
    await expect(stopDlg).toBeVisible();
    await stopDlg.getByRole("button", { name: "Cancel" }).click();
    await expect(stopDlg).toBeHidden();
  }

  state.mode = "matching";
  await expect(page.getByTestId("scan-progress")).toContainText(/Matching/i, { timeout: 15000 });
  await page.screenshot({ path: path.join(OUT, "06-running-matching-1280.png"), fullPage: false });
  if (PHASE === "after") {
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("product-scan-dialog")).toBeHidden();
  }

  state.mode = "failed_banner";
  await page.goto("/product-intel?tab=prices");
  await expect(page.getByTestId("scan-result-banner")).toBeVisible({ timeout: 20000 });
  if (PHASE === "after") {
    await page.getByTestId("scan-result-banner").getByRole("button", { name: "Details" }).click();
    await expect(page.getByTestId("scan-result-detail")).toContainText(
      /worker stopped before this store finished/i,
    );
  }
  await page.screenshot({ path: path.join(OUT, "07-page-failed-banner-1280.png"), fullPage: false });

  expect(consoleErrors).toEqual([]);
  expect(pageErrors).toEqual([]);
});

const NEEDS_SETUP_STORES = [
  {
    domain: "ubuy.com.lk",
    note: "Needs setup: not scanned. Ubuy refuses automated requests (HTTP 403 on its homepage, sitemap and robots.txt, checked 17 Dec).",
  },
  {
    domain: "lk.iherb.com",
    note: "Needs setup: not scanned. No single product URL pattern was found in its 78,719 sitemap URLs, and its homepage refused our request (HTTP 403, checked 17 Dec). Reference only: not used in price comparisons.",
    counts_in_analysis: false,
  },
].map(({ domain, note, counts_in_analysis = true }) => ({
  id: `s-${domain}`,
  domain,
  display_name: domain,
  is_own: false,
  is_enabled: false,
  counts_in_analysis,
  needs_setup: true,
  setup_note: note,
  platform: "custom",
  extraction_route: "custom_generic",
  brand_scope_available: false,
  estimate: { duration_sec: 120, duration_source: "default", max_records: 0, cost_usd: 0 },
  latest: null,
  last_complete: null,
  products: 0,
  tracked_urls: 0,
}));

for (const [width, height] of [[1440, 900], [820, 1000], [390, 844]]) {
  test(`A store that needs setup shows its reason in the row at ${width}px`, async ({ page }) => {
    const consoleErrors = [];
    const pageErrors = [];
    page.on("console", (msg) => {
      if (msg.type() === "error") consoleErrors.push(msg.text());
    });
    page.on("pageerror", (err) => pageErrors.push(String(err)));

    await page.setViewportSize({ width, height });
    await installHarness(page, {
      mode: "idle",
      stores: [STORE_OWN, ...NEEDS_SETUP_STORES, STORE_LIBERTY],
    });
    await page.goto("/product-intel?tab=prices");
    await expect(page.getByTestId("product-intel-status-card")).toBeVisible({ timeout: 30000 });
    await page.getByTestId("product-scan-open").click();
    const dialog = page.getByTestId("product-scan-dialog");
    await expect(dialog).toBeVisible();

    for (const store of NEEDS_SETUP_STORES) {
      const row = page.getByTestId(`scan-row-${store.domain}`);
      const note = page.getByTestId(`scan-setup-note-${store.domain}`);
      await note.scrollIntoViewIfNeeded();
      await expect(note).toHaveText(store.setup_note);
      await expect(row).not.toContainText(/est\./);
      await expect(page.getByTestId(`scan-one-${store.domain}`)).toBeDisabled();
      expect(await note.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
      await row.screenshot({ path: path.join(OUT, `09-needs-setup-${store.domain}-${width}.png`) });
    }

    const liberty = page.getByTestId("scan-row-libertystore.lk");
    await expect(liberty).toContainText(/est\./);
    await expect(liberty.locator('[data-testid^="scan-setup-note-"]')).toHaveCount(0);
    expect(await dialog.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
    expect(consoleErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
  });
}

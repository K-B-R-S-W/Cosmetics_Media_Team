import fs from "node:fs/promises";
import path from "node:path";

import { test, expect } from "@playwright/test";

import { installProductIntelMocks } from "./support/productIntelMock.mjs";

const OUT = path.resolve("test-results", "pi-stop-fix");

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
    finished_at: "2026-12-01T08:00:00Z",
    duration_sec: 10,
    records_read: 1239,
    errors: [],
  },
  last_complete: {
    id: "ss-own",
    scan_id: "scan-old",
    store_id: "s-own",
    status: "complete",
    scope: "full_catalogue",
    finished_at: "2026-12-01T08:00:00Z",
    duration_sec: 10,
    records_read: 1239,
    errors: [],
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
  estimate: { duration_sec: 240, duration_source: "test", max_records: 3931, cost_usd: 0 },
  latest: {
    id: "ss-liberty-prev",
    scan_id: "scan-old",
    store_id: "s-liberty",
    status: "complete",
    scope: "full_catalogue",
    finished_at: "2026-12-01T08:10:00Z",
    duration_sec: 240,
    records_read: 3931,
    errors: [],
  },
  last_complete: {
    id: "ss-liberty-prev",
    scan_id: "scan-old",
    store_id: "s-liberty",
    status: "complete",
    scope: "full_catalogue",
    finished_at: "2026-12-01T08:10:00Z",
    duration_sec: 240,
    records_read: 3931,
    errors: [],
  },
  products: 3931,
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
    id: "ss-kiki-prev",
    scan_id: "scan-old",
    store_id: "s-kiki",
    status: "complete",
    scope: "full_catalogue",
    finished_at: "2026-12-01T08:20:00Z",
    duration_sec: 120,
    records_read: 365,
    errors: [],
  },
  last_complete: {
    id: "ss-kiki-prev",
    scan_id: "scan-old",
    store_id: "s-kiki",
    status: "complete",
    scope: "full_catalogue",
    finished_at: "2026-12-01T08:20:00Z",
    duration_sec: 120,
    records_read: 365,
    errors: [],
  },
  products: 365,
  tracked_urls: 0,
};

const STORES = [STORE_OWN, STORE_LIBERTY, STORE_KIKI];

function json(route, payload, status = 200) {
  return route.fulfill({
    status,
    contentType: "application/json",
    body: JSON.stringify(payload),
  });
}

function buildScanPayload(state) {
  const isStopped = state.phase === "stopped";
  const isStopping = state.phase === "stopping_online" || state.phase === "stopping_offline";
  const stopRequestedAt = isStopping || isStopped ? "2026-12-04T10:05:00.000Z" : null;
  const workerFresh = state.phase !== "stopping_offline";
  return {
    scan: {
      id: "scan-live",
      mode: "full_catalogue",
      scope: "full_catalogue",
      status: isStopped ? "stopped" : "running",
      started_at: "2026-12-04T10:00:00.000Z",
      created_at: "2026-12-04T10:00:00.000Z",
      finished_at: isStopped ? "2026-12-04T10:05:10.000Z" : null,
      stop_requested_at: stopRequestedAt,
    },
    stores: [
      {
        id: "ss-liberty-live",
        scan_id: "scan-live",
        store_id: "s-liberty",
        domain: "libertystore.lk",
        status: isStopped ? "partial" : "running",
        scope: "full_catalogue",
        records_read: 750,
        error_class: isStopped ? "stopped" : null,
        note: isStopped ? "Stopped by user; the worker went offline" : null,
        progress: { phase: "reading_catalogue", pages_read: 3, pages_expected: 16 },
      },
      {
        id: "ss-kiki-live",
        scan_id: "scan-live",
        store_id: "s-kiki",
        domain: "kikibeauty.lk",
        status: isStopped || isStopping ? "partial" : "queued",
        scope: "full_catalogue",
        records_read: 0,
        error_class: isStopped || isStopping ? "stopped" : null,
        note: isStopped || isStopping ? "Stopped before the worker claimed this store" : null,
      },
    ],
    jobs: [
      {
        id: "job-liberty",
        scan_id: "scan-live",
        store_id: "s-liberty",
        status: isStopped ? "stopped" : "running",
        cancel_requested: isStopping || isStopped,
      },
      {
        id: "job-kiki",
        scan_id: "scan-live",
        store_id: "s-kiki",
        status: isStopped || isStopping ? "stopped" : "queued",
      },
    ],
    worker: {
      heartbeat_fresh: workerFresh,
      running_job_kind: workerFresh ? "product_intel" : null,
      active_job_id: workerFresh ? "job-liberty" : null,
      active_job_kind: workerFresh ? "product_intel" : null,
      active_store_id: workerFresh ? "s-liberty" : null,
    },
  };
}

function buildStoresPayload(state) {
  const payload = buildScanPayload(state);
  return {
    stores: STORES,
    tracked_urls: {},
    tracked_note: "tracked from verified matches only",
    counts: { verified_matches: 120, competitors: 2 },
    scans: [
      {
        ...payload.scan,
        stores: payload.stores,
      },
    ],
  };
}

async function installStopMocks(page, state) {
  await installProductIntelMocks(page);
  await page.route("**/api/health/detail", async (route) => {
    const offline = state.phase === "stopping_offline";
    return json(route, {
      status: "ok",
      reason: offline ? "clean_idle_exit" : "ready",
      worker: offline ? "standby" : "online",
      busy: !offline && state.phase !== "stopped",
      onDemandWorker: true,
      displayState: offline ? "standby" : state.phase === "stopped" ? "online" : "busy",
      heartbeatFreshness: offline ? "stale" : "fresh",
    });
  });
  await page.route("**/api/product-intel/**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const pathname = url.pathname;
    const method = request.method();

    if (pathname.endsWith("/api/product-intel/stores")) {
      return json(route, buildStoresPayload(state));
    }
    if (pathname.endsWith("/api/product-intel/scans/estimate")) {
      return json(route, {
        stores: STORES,
        first_scan: false,
        apify_cap_usd: 0,
        wake: { enabled: true, provider: "fly" },
      });
    }
    if (pathname.includes("/api/product-intel/scans/scan-live/stop") && method === "POST") {
      state.stopClicks += 1;
      state.phase = state.nextPhaseOnStop || "stopping_online";
      return json(route, { scan: buildScanPayload(state).scan });
    }
    if (pathname.includes("/api/product-intel/scans/") && method === "GET") {
      return json(route, buildScanPayload(state));
    }
    return route.fallback();
  });
}

test.beforeAll(async () => {
  await fs.mkdir(OUT, { recursive: true });
});

test("Product Intel Stop feedback: running, dialog, Stopping, offline Stopping, and final Stopped", async ({ page }) => {
  const consoleErrors = [];
  const pageErrors = [];
  page.on("console", (msg) => {
    if (msg.type() === "error") consoleErrors.push(msg.text());
  });
  page.on("pageerror", (err) => pageErrors.push(String(err)));

  await page.setViewportSize({ width: 1440, height: 900 });
  const state = { phase: "running", nextPhaseOnStop: "stopping_online", stopClicks: 0 };
  await installStopMocks(page, state);

  await page.goto("/product-intel?tab=prices");
  await expect(page.getByTestId("product-intel-status-card")).toBeVisible({ timeout: 30000 });
  const banner = page.getByTestId("scan-banner");
  await expect(banner).toBeVisible({ timeout: 20000 });
  await expect(banner).toContainText("Running libertystore.lk");
  await page.screenshot({ path: path.join(OUT, "01-scan-running-page.png"), fullPage: false });

  await page.getByTestId("product-scan-open").click();
  await expect(page.getByTestId("product-scan-dialog")).toBeVisible();
  await expect(page.getByTestId("scan-progress")).toContainText("libertystore.lk");
  await expect(page.getByTestId("scan-footer-stop")).toBeEnabled();
  await page.screenshot({ path: path.join(OUT, "02-scan-running-popup.png"), fullPage: false });

  await page.getByTestId("scan-footer-stop").click();
  const stopDialog = page.getByTestId("stop-product-scan-dialog");
  await expect(stopDialog).toBeVisible();
  await expect(stopDialog).toContainText("Rows already read are saved before the store stops");
  await page.screenshot({ path: path.join(OUT, "03-stop-dialog.png"), fullPage: false });

  await page.getByTestId("stop-product-scan-confirm").click();
  await expect(stopDialog).toBeHidden();
  await expect.poll(() => state.stopClicks).toBe(1);

  await expect(page.getByTestId("scan-progress")).toContainText("Stopping…");
  await expect(page.getByTestId("scan-status-line")).toContainText(
    "Finishing the current store. Products already read are kept.",
  );
  await expect(page.getByTestId("scan-footer-stop")).toBeDisabled();
  await expect(page.getByTestId("scan-footer-stop")).toContainText("Stopping…");
  await page.screenshot({ path: path.join(OUT, "04-stopping-online-popup.png"), fullPage: false });

  await page.getByTestId("scan-close").click();
  await expect(banner).toContainText("Stopping…");
  await expect(banner).toContainText("Finishing the current store. Products already read are kept.");
  await expect(page.getByTestId("product-intel-status-card")).toContainText("Stopping…");
  await page.screenshot({ path: path.join(OUT, "05-stopping-online-page.png"), fullPage: false });

  state.phase = "stopping_offline";
  await expect(banner).toContainText(
    "Worker is offline. The scan will close when it is back or after the heartbeat expires.",
    { timeout: 15000 },
  );
  await page.screenshot({ path: path.join(OUT, "06-stopping-offline-page.png"), fullPage: false });

  await page.getByTestId("product-scan-open").click();
  await expect(page.getByTestId("scan-status-line")).toContainText(
    "Worker is offline. The scan will close when it is back or after the heartbeat expires.",
    { timeout: 15000 },
  );
  await expect(page.getByTestId("scan-footer-stop")).toBeDisabled();
  await page.screenshot({ path: path.join(OUT, "07-stopping-offline-popup.png"), fullPage: false });
  await page.getByTestId("scan-close").click();

  state.phase = "stopped";
  const resultBanner = page.getByTestId("scan-result-banner");
  await expect(resultBanner).toBeVisible({ timeout: 15000 });
  await expect(resultBanner).toHaveAttribute("data-tone", "partial");
  await expect(resultBanner).toContainText("Scan stopped");
  await expect(resultBanner).not.toContainText("couldn't be scanned");
  await expect(banner).toBeHidden();
  await page.screenshot({ path: path.join(OUT, "08-final-stopped-page.png"), fullPage: false });

  expect(consoleErrors).toEqual([]);
  expect(pageErrors).toEqual([]);
});

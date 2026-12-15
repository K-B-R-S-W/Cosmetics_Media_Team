import fs from "node:fs/promises";
import path from "node:path";

import { test, expect } from "@playwright/test";

import { buildHealthResponse } from "../src/lib/healthContract.js";
import { installProductIntelMocks } from "./support/productIntelMock.mjs";

/**
 * CHECKPOINT 17 (single worker) — the UI pass.
 *
 * Covers the four changed surfaces and nothing else:
 *
 *   1. the watsans.lk confirmation appears for EVERY start path, Cancel starts
 *      nothing, and the tracked variant shows the real tracked estimate;
 *   2. the Scan popup footer has one button geometry (asserted on computed
 *      styles, not on class names);
 *   3. the page banner shows Queued / Starting / Running from real-shaped data
 *      (no "Automatic start-up is off" build flag);
 *   4. the sidebar badge reads SYSTEM ONLINE while a Product Intel job runs.
 *
 * The scan POST is mocked: no Apify call, no store request, no worker start.
 * The fixture data mirrors the production payload shapes (Product Intel mock
 * plus a watsans row with the measured durations).
 *
 * Screenshots -> docs/product-intel/17-*.png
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
    store_id: "s-kiki",
    status: "complete",
    scope: "full_catalogue",
    finished_at: "2026-11-25T08:10:00Z",
    duration_sec: 120,
    records_read: 365,
    errors: [],
  },
  products: 365,
  tracked_urls: 8,
};

const STORE_WATSANS = {
  id: "s-watsans",
  domain: "watsans.lk",
  display_name: "Watsans",
  is_own: false,
  is_enabled: true,
  platform: "custom",
  extraction_route: "custom_jsonld",
  brand_scope_available: true,
  estimate: { duration_sec: 4769, duration_source: "first_run", max_records: 2786, cost_usd: 0 },
  latest: {
    id: "ss-watsans",
    store_id: "s-watsans",
    status: "partial",
    scope: "full_catalogue",
    finished_at: "2026-11-25T08:20:00Z",
    duration_sec: 4769,
    records_read: 2700,
    errors: [],
  },
  products: 2700,
  tracked_urls: 21,
};

const STORES = [STORE_OWN, STORE_KIKI, STORE_WATSANS];
const COMPETITOR_IDS = STORES.filter((store) => !store.is_own).map((store) => store.id);

function json(route, payload, status = 200) {
  return route.fulfill({
    status,
    contentType: "application/json",
    body: JSON.stringify(payload),
  });
}

function storesPayload(state = {}) {
  const latestStatus = state.latestStatus || "partial";
  const stores = STORES.map((store) =>
    store.id === "s-watsans"
      ? { ...store, latest: { ...store.latest, status: latestStatus } }
      : store,
  );
  return {
    stores,
    tracked_urls: Object.fromEntries(STORES.map((store) => [store.id, store.tracked_urls])),
    tracked_note: "tracked from verified matches only",
    counts: { verified_matches: 1439, competitors: 2 },
    // A finished scan, so the page does not resume anything on load unless a
    // test asks for a running store row.
    scans: [
      {
        id: latestStatus === "running" ? "scan-w" : "scan-old",
        mode: "full_catalogue",
        scope: "full_catalogue",
        status: latestStatus === "running" ? "running" : "partial",
        created_at: "2026-11-25T08:00:00Z",
        stores: stores.map((store) => ({
          id: `ss-${store.id}`,
          store_id: store.id,
          domain: store.domain,
          status: store.latest.status,
          scope: store.latest.scope,
          duration_sec: store.latest.duration_sec,
        })),
      },
    ],
  };
}

/**
 * The watsans fixture plus a controllable scan POST/progress/health surface.
 * Registered AFTER the shared Product Intel mock so these handlers win; every
 * unrelated endpoint falls back to the shared mock.
 */
async function installSingleWorkerMocks(page, state) {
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
      const body = request.postDataJSON();
      state.posts.push(body);
      return json(
        route,
        {
          scan: {
            id: "scan-w",
            mode: body.mode,
            scope: body.scope,
            status: "queued",
            created_at: "2026-11-30T09:00:00Z",
            requested_store_ids: body.storeIds,
          },
          stores: (body.storeIds || []).map((storeId) => ({
            id: `ss-${storeId}`,
            store_id: storeId,
            status: "queued",
            scope: body.scope,
          })),
          jobs_created: (body.storeIds || []).length,
          wake: state.wake,
        },
        201,
      );
    }
    if (pathname.includes("/api/product-intel/scans/") && pathname.endsWith("/stop") && method === "POST") {
      return json(route, { scan: { id: "scan-w", status: "stopped" } });
    }
    if (pathname.includes("/api/product-intel/scans/") && method === "GET") {
      return json(route, {
        scan: {
          id: "scan-w",
          mode: "full_catalogue",
          scope: "full_catalogue",
          status: state.scanStatus,
          created_at: "2026-11-30T09:00:00Z",
        },
        stores: (state.startedIds.length ? state.startedIds : COMPETITOR_IDS).map((storeId) => ({
          id: `ss-${storeId}`,
          store_id: storeId,
          domain: STORES.find((store) => store.id === storeId)?.domain,
          status: state.scanStatus === "complete" ? "complete" : state.scanStatus,
          scope: "full_catalogue",
        })),
        jobs: [],
        worker: state.worker,
      });
    }
    return route.fallback();
  });
}

function newState(overrides = {}) {
  return {
    posts: [],
    startedIds: [],
    scanStatus: "queued",
    worker: null,
    wake: {
      enabled: true,
      provider: "fly",
      started: true,
      already_running: false,
      reason: "started",
      message: "Worker start requested.",
    },
    ...overrides,
  };
}

async function installHealthMock(page, workerRunning) {
  const now = Date.now();
  const health = buildHealthResponse({
    databaseOk: true,
    now,
    onDemandWorker: true,
    queue: {
      analysisQueued: 0,
      analysisRunning: 0,
      scraperQueued: 0,
      scraperRunning: 0,
      checkQueued: 0,
      checkRunning: 0,
      productIntelQueued: 0,
      productIntelRunning: workerRunning ? 1 : 0,
      oldestQueuedAt: null,
    },
    heartbeatRow: workerRunning
      ? {
          updated_at: new Date(now - 5_000).toISOString(),
          value: {
            system_status: "SYSTEM ONLINE",
            status: "200 OK",
            last_poll_at: (now - 10 * 60_000) / 1000,
            running_job_kind: "product_intel",
            active_work: {
              kind: "product_intel",
              id: "pi-1",
              started_at: (now - 10 * 60_000) / 1000,
              hard_timeout_sec: 6000,
            },
          },
        }
      : null,
  });
  await page.route("**/api/health/detail", (route) => json(route, health.body));
}

async function openScanPopup(page) {
  await page.goto("/product-intel?tab=prices");
  await expect(page.getByTestId("product-intel-status-card")).toBeVisible({ timeout: 30000 });
  await page.getByTestId("product-scan-open").click();
  await expect(page.getByTestId("product-scan-dialog")).toBeVisible();
}

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  await fs.mkdir(OUT, { recursive: true });
});

test("the watsans confirmation appears from every start path and Cancel starts nothing", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const state = newState();
  await installSingleWorkerMocks(page, state);
  await openScanPopup(page);

  const dialog = page.getByTestId("watsans-slow-scan-dialog");

  // 1. The per-row refresh icon.
  await page.getByTestId("scan-one-watsans.lk").click();
  await expect(dialog).toBeVisible();
  await dialog.getByTestId("watsans-slow-scan-cancel").click();
  await expect(dialog).toBeHidden();
  expect(state.posts, "Cancel must send nothing").toHaveLength(0);

  // 2. A manually picked row, then Scan selected.
  await page.getByTestId("scan-check-watsans.lk").click();
  await page.getByTestId("product-scan-start").click();
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText("Estimate: 40 minutes or more");
  await expect(dialog).toContainText("Other stores in this scan run before or after it");
  await expect(dialog).toContainText("Closing this popup leaves the worker running");
  await dialog.getByTestId("watsans-slow-scan-cancel").click();
  expect(state.posts).toHaveLength(0);

  // 3. Scan all.
  await page.getByTestId("scan-all").click();
  await expect(dialog).toBeVisible();
  await dialog.getByTestId("watsans-slow-scan-cancel").click();
  expect(state.posts).toHaveLength(0);

  // 4. Rescan failed or partial (watsans is Partial in the fixture).
  await page.getByTestId("scan-rescan-failed").click();
  await expect(dialog).toBeVisible();
  await dialog.getByTestId("watsans-slow-scan-cancel").click();
  expect(state.posts).toHaveLength(0);

  // One warning only: the old inline long-scan sentence is gone.
  await expect(page.getByTestId("product-scan-dialog")).not.toContainText("about 77 minutes");
  // The per-store estimate is still visible.
  await expect(page.getByTestId("scan-row-watsans.lk")).toContainText("est.");
  await page.screenshot({ path: path.join(OUT, "17-scan-popup-watsans.png"), fullPage: false });
});

test("a scan without watsans starts immediately", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const state = newState();
  await installSingleWorkerMocks(page, state);
  await openScanPopup(page);

  await page.getByTestId("scan-check-kikibeauty.lk").click();
  await page.getByTestId("product-scan-start").click();

  await expect(page.getByTestId("watsans-slow-scan-dialog")).toBeHidden();
  await expect.poll(() => state.posts.length).toBe(1);
  expect(state.posts[0].storeIds).toEqual(["s-kiki"]);
  expect(state.posts[0].mode).toBe("full_catalogue");
});

test("Continue sends exactly the request that was pending", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const state = newState();
  await installSingleWorkerMocks(page, state);
  await openScanPopup(page);

  await page.getByTestId("scan-all").click();
  const dialog = page.getByTestId("watsans-slow-scan-dialog");
  await expect(dialog).toBeVisible();
  await dialog.getByTestId("watsans-slow-scan-continue").click();

  await expect.poll(() => state.posts.length).toBe(1);
  expect(state.posts[0].storeIds).toEqual(COMPETITOR_IDS);
  expect(state.posts[0].mode).toBe("full_catalogue");
  expect(state.posts[0].scope).toBe("full_catalogue");
});

test("the tracked refresh uses the real tracked estimate, not 40 minutes", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const state = newState();
  await installSingleWorkerMocks(page, state);
  await openScanPopup(page);

  await page.getByTestId("scan-check-watsans.lk").click();
  await page.getByRole("button", { name: "Tracked", exact: true }).click();
  await page.getByTestId("product-scan-start").click();

  const dialog = page.getByTestId("watsans-slow-scan-dialog");
  await expect(dialog).toBeVisible();
  await expect(dialog).toHaveAttribute("data-mode", "tracked");
  await expect(dialog).toContainText("21 tracked URLs");
  await expect(dialog).toContainText("about 2 minutes");
  await expect(dialog).not.toContainText("40 minutes");
  await page.screenshot({ path: path.join(OUT, "17-scan-popup-watsans-tracked.png"), fullPage: false });

  await dialog.getByTestId("watsans-slow-scan-continue").click();
  await expect.poll(() => state.posts.length).toBe(1);
  expect(state.posts[0].mode).toBe("tracked");
  expect(state.posts[0].scope).toBe("tracked");
});

test("the footer buttons share one computed geometry", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const state = newState({ scanStatus: "running" });
  await installSingleWorkerMocks(page, state);
  await openScanPopup(page);

  // Select everything so Scan selected and Clear are both enabled.
  await page.getByTestId("scan-select-all").click();
  const measure = (ids) => page.evaluate((list) => {
    const out = {};
    for (const id of list) {
      const element = document.querySelector(`[data-testid="${id}"]`);
      if (!element) { out[id] = null; continue; }
      const style = window.getComputedStyle(element);
      const rect = element.getBoundingClientRect();
      out[id] = {
        fontFamily: style.fontFamily, fontSize: style.fontSize, fontWeight: style.fontWeight,
        lineHeight: style.lineHeight, height: Math.round(rect.height),
        borderRadius: style.borderRadius, className: element.className,
      };
    }
    return out;
  }, ids);
  // The idle footer carries Clear / Scan selected / Scan all / Rescan failed; the running
  // footer swaps them for Stop. Measure each footer in its own mode.
  const idle = await measure(["scan-clear", "product-scan-start", "scan-all", "scan-rescan-failed"]);
  // Start the scan: the popup attaches to it, the mocked progress reports a
  // running store, and the Stop button (pi-btn-warn) joins the footer.
  await page.getByTestId("product-scan-start").click();
  const confirm = page.getByTestId("watsans-slow-scan-dialog");
  await expect(confirm).toBeVisible();
  await confirm.getByTestId("watsans-slow-scan-continue").click();
  await expect(page.getByTestId("scan-footer-stop")).toBeVisible({ timeout: 15000 });

  const measured = { ...idle, ...(await measure(["scan-footer-stop"])) };

  for (const [id, style] of Object.entries(measured)) {
    expect(style, `${id} must be present in the footer`).not.toBeNull();
    expect(style.fontSize, `${id} font-size`).toBe("12px");
    // Stop is the one deliberately emphasised footer button (filled amber, bold).
    expect(style.fontWeight, `${id} font-weight`).toBe(id === "scan-footer-stop" ? "700" : "600");
    expect(style.height, `${id} height`).toBe(44);
    expect(style.borderRadius, `${id} radius`).toBe("10px");
    expect(style.fontFamily, `${id} family`).toBe(measured["scan-all"].fontFamily);
  }
  expect(measured["scan-clear"].className).toBe("pi-btn-ghost");
  expect(measured["scan-footer-stop"].className).toBe("pi-btn-warn");
  expect(measured["product-scan-start"].className).toBe("pi-btn-primary");
  expect(measured["scan-all"].className).toBe("pi-btn-secondary");
  expect(measured["scan-rescan-failed"].className).toBe("pi-btn-secondary");

  await page.getByTestId("scan-footer").screenshot({ path: path.join(OUT, "17-scan-footer-buttons.png") });
});

test("the banner says the worker is not started when the wake is disabled", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const state = newState({
    wake: {
      enabled: false,
      provider: "off",
      started: false,
      already_running: false,
      reason: "disabled",
      message:
        "Automatic start-up is off, so the scan waits for a worker to be started by hand.",
    },
  });
  await installSingleWorkerMocks(page, state);
  await openScanPopup(page);

  await page.getByTestId("scan-all").click();
  await page.getByTestId("watsans-slow-scan-continue").click();

  const banner = page.getByTestId("scan-banner");
  await expect(banner).toHaveAttribute("data-state", "not_started");
  await expect(banner).toContainText("Queued - worker not started");
  await expect(banner).toContainText("Nothing is lost");
  await page.screenshot({ path: path.join(OUT, "17-banner-not-started.png"), fullPage: false });
});

test("the banner is Waking after a start request and Running on a live heartbeat", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const state = newState();
  await installSingleWorkerMocks(page, state);
  await openScanPopup(page);

  await page.getByTestId("scan-all").click();
  await page.getByTestId("watsans-slow-scan-continue").click();

  const banner = page.getByTestId("scan-banner");
  await expect(banner).toHaveAttribute("data-state", "waking");
  await expect(banner).not.toContainText("Nothing is lost");
  await page.screenshot({ path: path.join(OUT, "18-banner-waking.png"), fullPage: false });

  // The worker picks the scan up: a fresh heartbeat names a product_intel job.
  state.scanStatus = "running";
  state.worker = { heartbeat_fresh: true, running_job_kind: "product_intel" };
  await expect(banner).toHaveAttribute("data-state", "running", { timeout: 20000 });
  await expect(banner).toContainText("Reading catalogue");
  await page.screenshot({ path: path.join(OUT, "18-banner-running.png"), fullPage: false });
});

test("an idle page renders no banner at all", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const state = newState();
  await installSingleWorkerMocks(page, state);
  await page.goto("/product-intel?tab=prices");
  await expect(page.getByTestId("product-intel-status-card")).toBeVisible({ timeout: 30000 });
  await expect(page.getByTestId("scan-banner")).toHaveCount(0);
});

test("the sidebar badge reads WORKER BUSY while a product_intel job runs", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const state = newState();
  await installSingleWorkerMocks(page, state);
  await installHealthMock(page, true);

  await page.goto("/product-intel?tab=prices");
  const badge = page.getByTestId("system-status-badge");
  await expect(badge).toHaveAttribute("data-status", "busy", { timeout: 30000 });
  await expect(page.getByTestId("system-status-label")).toContainText("WORKER BUSY");
  await badge.screenshot({ path: path.join(OUT, "18-sidebar-worker-busy.png") });
});

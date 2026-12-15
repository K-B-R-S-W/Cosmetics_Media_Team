import fs from "node:fs/promises";
import path from "node:path";

import { test, expect } from "@playwright/test";

import { installProductIntelMocks } from "./support/productIntelMock.mjs";

/**
 * The rate-limit and progress states, at 1440x900, with the real payload shape
 * the worker now writes (job details.rate_limit / details.progress).
 *
 * This is a MOCKED UI pass: no store is contacted, no scan is started against a
 * worker, and the Fly machine is never woken. It proves the rendering of each
 * state; the live behaviour is the manual check in the report.
 *
 * Screenshots -> docs/product-intel/18-*.png
 */
const OUT = path.resolve("..", "docs", "product-intel");
const NOW = Date.now();
const iso = (ms) => new Date(ms).toISOString();
const COOLDOWN = iso(NOW + 60_000);

const OWN = {
  id: "s-own",
  domain: "cosmetics.lk",
  display_name: "Cosmetics.lk",
  is_own: true,
  is_enabled: true,
  platform: "shopify",
  extraction_route: "shopify_feed_country_lk",
  tracked_urls: 0,
  products: 1239,
  latest: { id: "ss-own", store_id: "s-own", status: "complete", scope: "full_catalogue", finished_at: "2026-11-25T08:00:00Z", records_read: 1239, errors: [] },
  last_complete: { id: "ss-own", store_id: "s-own", status: "complete", scope: "full_catalogue", finished_at: "2026-11-25T08:00:00Z", records_read: 1239, pages_read: 5 },
  rate_limited_until: null,
  rate_limit: null,
};

const KIKI = {
  id: "s-kiki",
  domain: "kikibeauty.lk",
  display_name: "Kiki Beauty",
  is_own: false,
  is_enabled: true,
  platform: "woocommerce",
  extraction_route: "woo_store_api",
  tracked_urls: 8,
  products: 365,
  latest: { id: "ss-kiki", store_id: "s-kiki", status: "complete", scope: "full_catalogue", finished_at: "2026-11-25T08:10:00Z", records_read: 365, errors: [] },
  last_complete: { id: "ss-kiki", store_id: "s-kiki", status: "complete", scope: "full_catalogue", finished_at: "2026-11-25T08:10:00Z", records_read: 365, pages_read: 4 },
  rate_limited_until: null,
  rate_limit: null,
};

const LIB = {
  id: "s-lib",
  domain: "libertystore.lk",
  display_name: "Liberty Store",
  is_own: false,
  is_enabled: true,
  platform: "shopify",
  extraction_route: "shopify_feed",
  tracked_urls: 0,
  products: 796,
  latest: {
    id: "ss-lib",
    store_id: "s-lib",
    status: "blocked",
    scope: "full_catalogue",
    finished_at: "2026-12-01T09:59:00Z",
    records_read: 796,
    error_class: "http_429",
    errors: [{ class: "http_429", message: "blocked with HTTP 429 after 1 retries (waited 61s)" }],
  },
  last_complete: { id: "ss-lib-old", store_id: "s-lib", status: "complete", scope: "full_catalogue", finished_at: "2026-11-26T08:00:00Z", records_read: 4072, pages_read: 16 },
  rate_limited_until: COOLDOWN,
  rate_limit: { host: "libertystore.lk", retry_after_sec: 60, request_ordinal: 7, host_elapsed_sec: 4.2, pages_read: 3 },
};

const STORES = [OWN, KIKI, LIB];
const COMPETITORS = [KIKI, LIB];

function json(route, payload, status = 200) {
  return route.fulfill({ status, contentType: "application/json", body: JSON.stringify(payload) });
}

function progressStore(state) {
  const progress = {
    phase: state.phase,
    store_index: 1,
    stores_total: state.storesTotal || 2,
    pages_read: state.pagesRead ?? 3,
    pages_expected: state.pagesExpected ?? null,
    records_read: 796,
    records_expected: 4072,
    waiting_until: state.phase === "waiting_rate_limit" ? iso(Date.now() + 42_000) : null,
    updated_at: iso(Date.now()),
  };
  return {
    id: "ss-live",
    scan_id: "scan-live",
    store_id: "s-lib",
    domain: "libertystore.lk",
    status: state.phase === "waiting_rate_limit" ? "running" : "running",
    scope: "full_catalogue",
    records_read: state.pagesRead ? 796 : 0,
    progress,
    rate_limit: state.phase === "waiting_rate_limit" ? LIB.rate_limit : null,
    rate_limited_until: state.phase === "waiting_rate_limit" ? iso(Date.now() + 42_000) : null,
  };
}

function storesPayload(state) {
  const live = state.live
    ? [{ id: "scan-live", mode: "full_catalogue", scope: "full_catalogue", status: "running", created_at: "2026-12-01T09:58:00Z" }]
    : [];
  // The result-banner test must be able to START the scan, so its store list
  // has an elapsed cooldown; the terminal GET then carries the 429 that ended
  // it. Every other test keeps the cooldown live.
  const stores = state.result
    ? [OWN, KIKI, { ...LIB, rate_limited_until: null, rate_limit: null }]
    : STORES;
  return {
    stores,
    tracked_urls: Object.fromEntries(STORES.map((store) => [store.id, store.tracked_urls])),
    counts: { verified_matches: 1439, competitors: 2 },
    scans: live,
  };
}

async function install(page, state) {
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
      state.started = true;
      return json(
        route,
        {
          scan: { id: "scan-live", mode: "full_catalogue", scope: "full_catalogue", status: "queued", created_at: iso(Date.now()) },
          stores: (request.postDataJSON()?.storeIds || []).map((storeId) => ({
            id: `ss-${storeId}`,
            store_id: storeId,
            status: "queued",
            scope: "full_catalogue",
          })),
          jobs_created: 1,
          wake: { enabled: true, provider: "fly", started: true, message: "Worker start requested." },
        },
        201,
      );
    }
    if (pathname.includes("/api/product-intel/scans/") && method === "GET") {
      if (state.result) {
        return json(route, {
          scan: { id: "scan-live", mode: "full_catalogue", scope: "full_catalogue", status: "failed", created_at: iso(Date.now()), started_at: iso(Date.now() - 60_000), finished_at: iso(Date.now()) },
          stores: [
            {
              id: "ss-lib",
              scan_id: "scan-live",
              store_id: "s-lib",
              domain: "libertystore.lk",
              status: "blocked",
              scope: "full_catalogue",
              records_read: 796,
              error_class: "http_429",
              errors: [{ class: "http_429", message: "blocked with HTTP 429 after 1 retries (waited 61s)" }],
              rate_limit: LIB.rate_limit,
              rate_limited_until: iso(Date.now() + 55_000),
              progress: { phase: "done", records_read: 796, records_expected: 4072 },
            },
          ],
          jobs: [],
          worker: null,
        });
      }
      return json(route, {
        scan: { id: "scan-live", mode: "full_catalogue", scope: "full_catalogue", status: "running", created_at: iso(Date.now()), started_at: iso(Date.now() - 60_000) },
        stores: [progressStore(state), { id: "ss-own", store_id: "s-own", domain: "cosmetics.lk", status: "queued", scope: "full_catalogue" }],
        jobs: [
          {
            id: "job-1",
            store_id: "s-lib",
            status: "running",
            details: { progress: progressStore(state).progress },
          },
        ],
        worker: {
          heartbeat_fresh: true,
          running_job_kind: "product_intel",
          active_job_id: "job-1",
        },
      });
    }
    return route.fallback();
  });
}

async function openPage(page, state) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await install(page, state);
  await page.goto("/product-intel?tab=prices");
  await expect(page.getByTestId("product-intel-status-card")).toBeVisible({ timeout: 30000 });
}

async function openScanPopup(page) {
  await page.getByTestId("product-scan-open").click();
  await expect(page.getByTestId("product-scan-dialog")).toBeVisible();
}

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  await fs.mkdir(OUT, { recursive: true });
});

test("the running card is determinate when the last complete scan gives a page count", async ({ page }) => {
  const state = { live: true, phase: "reading_catalogue", pagesRead: 3, pagesExpected: 16, storesTotal: 2 };
  await openPage(page, state);

  const banner = page.getByTestId("scan-banner");
  await expect(banner).toHaveAttribute("data-state", "running", { timeout: 20000 });
  await expect(banner).toContainText("page 4 of about 16");
  await page.screenshot({ path: path.join(OUT, "18-banner-running.png"), fullPage: false });

  await openScanPopup(page);
  const card = page.getByTestId("scan-progress");
  await expect(card).toHaveAttribute("data-determinate", "true");
  await expect(page.getByTestId("scan-status-line")).toContainText("page 4 of about 16");
  await card.screenshot({ path: path.join(OUT, "18-progress-determinate.png") });
});

test("the running card is indeterminate when the page count is unknown", async ({ page }) => {
  const state = { live: true, phase: "reading_catalogue", pagesRead: 2, pagesExpected: null, storesTotal: 2 };
  await openPage(page, state);
  await openScanPopup(page);

  const card = page.getByTestId("scan-progress");
  await expect(card).toHaveAttribute("data-determinate", "false");
  await card.screenshot({ path: path.join(OUT, "18-progress-indeterminate.png") });
});

test("the waiting state names the cooldown and counts it down", async ({ page }) => {
  const state = { live: true, phase: "waiting_rate_limit", pagesRead: 3, pagesExpected: 16, storesTotal: 2 };
  await openPage(page, state);

  const banner = page.getByTestId("scan-banner");
  await expect(banner).toHaveAttribute("data-state", "waiting", { timeout: 20000 });
  await expect(banner).toContainText("Resuming at");
  await page.screenshot({ path: path.join(OUT, "18-banner-waiting.png"), fullPage: false });

  await openScanPopup(page);
  await expect(page.getByTestId("scan-status-line")).toContainText("Waiting out a rate limit");
  await expect(page.getByTestId("scan-status-line")).toContainText("resuming in");
  await page.getByTestId("scan-progress").screenshot({ path: path.join(OUT, "18-progress-waiting.png") });
});

test("the popup row shows the amber rate-limit chip with Details", async ({ page }) => {
  const state = { live: false };
  await openPage(page, state);
  await openScanPopup(page);

  const row = page.getByTestId("scan-row-libertystore.lk");
  await expect(row).toContainText("Rate limited");
  const chip = row.getByTestId("scan-rate-limited-chip");
  await expect(chip).toContainText("retry at");
  await row.getByRole("button", { name: "Details" }).click();
  await row.getByText("Technical details").click();
  await expect(row.getByText(/blocked with HTTP 429/)).toBeVisible();
  await page.getByTestId("product-scan-dialog").screenshot({ path: path.join(OUT, "18-popup-rate-limited.png") });
});

test("Scan all skips a store inside its cooldown and says until when", async ({ page }) => {
  const state = { live: false };
  await openPage(page, state);
  await openScanPopup(page);
  await page.getByTestId("scan-all").click();
  const notice = page.getByTestId("scan-cooldown-notice");
  await expect(notice).toContainText("Skipped libertystore.lk until");
  await notice.screenshot({ path: path.join(OUT, "18-cooldown-skip.png") });
});

test("a scan that ends on a 429 shows the named rate-limit result banner", async ({ page }) => {
  const state = { live: false, result: true };
  await openPage(page, state);
  await openScanPopup(page);
  await page.getByTestId("scan-one-libertystore.lk").click();

  const result = page.getByTestId("scan-result-banner");
  await expect(result).toBeVisible({ timeout: 20000 });
  await expect(result).toContainText("libertystore.lk is rate limiting us");
  await expect(result).toContainText("Read 796 of about 4,072 products");
  await expect(result).toContainText("wait 60 seconds");
  // Close the popup so the result banner is the subject of the screenshot.
  await page.getByTestId("scan-close").click();
  await expect(page.getByTestId("product-scan-dialog")).toBeHidden();
  await page.screenshot({ path: path.join(OUT, "18-result-rate-limited.png"), fullPage: false });
});

test("the sidebar pill distinguishes a busy worker from standby", async ({ page }) => {
  const state = { live: false };
  await openPage(page, state);
  await page.route("**/api/health/detail", (route) =>
    json(route, {
      status: "ok",
      reason: "ready",
      worker: "online",
      busy: true,
      onDemandWorker: true,
      displayState: "busy",
      heartbeatFreshness: "fresh",
    }),
  );
  await page.goto("/product-intel?tab=prices");
  const badge = page.getByTestId("system-status-badge");
  await expect(badge).toHaveAttribute("data-status", "busy", { timeout: 30000 });
  await badge.screenshot({ path: path.join(OUT, "18-worker-busy.png") });

  await page.route("**/api/health/detail", (route) =>
    json(route, {
      status: "ok",
      reason: "clean_idle_exit",
      worker: "standby",
      onDemandWorker: true,
      displayState: "standby",
      heartbeatFreshness: "fresh",
    }),
  );
  await page.reload();
  await expect(badge).toHaveAttribute("data-status", "standby", { timeout: 30000 });
  await badge.screenshot({ path: path.join(OUT, "18-worker-standby.png") });
});

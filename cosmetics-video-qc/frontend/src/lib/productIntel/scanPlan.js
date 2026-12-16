import { ACTIVE_SCAN_STATUSES, TERMINAL_SCAN_STATUSES } from "./constants.js";
import { plural } from "./format.js";
import { BRAND } from "../brand.js";

// The per-store figures below were measured for the original company's scans. Another
// company starts with none and gets its own numbers from its own scan history.
const measuredFor = (figures) => (BRAND.isDefault ? figures : {});

export const MAX_RECORDS = measuredFor({
  "cosmetics.lk": 1239,
  "angelsbeauty.lk": 510,
  "beautyharbour.lk": 771,
  "blushme.lk": 623,
  "essentials.lk": 2716,
  "glowskinlk.com": 313,
  "hibeauty.lk": 34,
  "janet.lk": 154,
  "kikibeauty.lk": 365,
  "libertystore.lk": 3931,
  "luxessebeauty.lk": 154,
  "naturalcosmeticslk.com": 274,
  "orionxoxo.lk": 396,
  "realcosmetics.lk": 1196,
  "runrabbit.lk": 216,
  "lk.spaceylon.com": 1202,
  "watsans.lk": 2786,
});

export const TEST_DURATIONS_SEC = measuredFor({
  "cosmetics.lk": 120,
  "angelsbeauty.lk": 90,
  "beautyharbour.lk": 810,
  "blushme.lk": 90,
  "essentials.lk": 180,
  "glowskinlk.com": 120,
  "hibeauty.lk": 60,
  "janet.lk": 60,
  "kikibeauty.lk": 120,
  "libertystore.lk": 240,
  "luxessebeauty.lk": 60,
  "naturalcosmeticslk.com": 90,
  "orionxoxo.lk": 90,
  "realcosmetics.lk": 180,
  "runrabbit.lk": 90,
  "lk.spaceylon.com": 180,
  "watsans.lk": 4860,
});

export function storeScopeFor(store, requestedScope) {
  const scope = String(requestedScope || "full_catalogue");
  if (scope === "tracked") return "tracked";
  if (scope === "brand_scoped" && store?.brand_scope_available) return "brand_scoped";
  return "full_catalogue";
}

export function storeDeadlines(store, mode, scope) {
  let soft = 3600;
  const domain = String(store?.domain || "");
  if (domain === "watsans.lk") {
    if (mode === "tracked") soft = 3000;
    else if (scope === "brand_scoped") soft = 4200;
    else if (scope === "full_catalogue") soft = 5400;
  }
  if (mode === "tracked") soft = Math.min(soft, 2400);
  return { soft, hard: soft + 600 };
}

/** First-run measurements of 26 Nov 2026, used until a local scan is recorded. */
export const MEASURED_DURATIONS_SEC = measuredFor({
  "cosmetics.lk": 10,
  "angelsbeauty.lk": 4,
  "beautyharbour.lk": 552,
  "blushme.lk": 6,
  "essentials.lk": 21,
  "glowskinlk.com": 44,
  "hibeauty.lk": 37,
  "janet.lk": 2,
  "kikibeauty.lk": 22,
  "libertystore.lk": 25,
  "luxessebeauty.lk": 3,
  "naturalcosmeticslk.com": 5,
  "orionxoxo.lk": 4,
  "realcosmetics.lk": 209,
  "runrabbit.lk": 3,
  "lk.spaceylon.com": 9,
  "watsans.lk": 4769,
});

export const LONG_SCAN_SEC = 600;

/**
 * Tracked-refresh estimate, from the two real measurements recorded in
 * docs/product-intel/WORKER_ISOLATION.md: 21 tracked URLs took 111 s and 246
 * took 472 s. This line reproduces both within a second. It is used for the
 * watsans confirmation so a tracked refresh is never described as a 40-minute
 * full scan.
 */
export const TRACKED_BASE_SEC = 77;
export const TRACKED_SEC_PER_URL = 1.6;

export function estimateTrackedStore(store) {
  const urls = Math.max(0, Number(store?.tracked_urls || 0));
  const latest = store?.latest || null;
  const measured = Number(latest?.duration_sec);
  // A real tracked run is better than any model.
  if (latest && String(latest.scope || "") === "tracked" && Number.isFinite(measured) && measured > 0) {
    return { duration_sec: Math.round(measured), duration_source: "last_tracked_scan", urls };
  }
  if (!urls) {
    return { duration_sec: 0, duration_source: "tracked_model", urls };
  }
  return {
    duration_sec: Math.max(60, Math.round(TRACKED_BASE_SEC + urls * TRACKED_SEC_PER_URL)),
    duration_source: "tracked_model",
    urls,
  };
}

/** Mirrors backend/polite_http.SHOPIFY_FEED_INTERVAL_DEFAULT_SEC (30 s). */
export const SHOPIFY_FEED_SECONDS_PER_PAGE = 30;

export function estimateStore(store, lastScan, checkpoint = null) {
  if (String(store?.extraction_route || "").startsWith("shopify_feed")) {
    // Only a Complete scan knows how many pages the catalogue has. A blocked
    // run read 3 pages; using that would promise a 30 s scan for 4,000 products.
    const isComplete = !lastScan?.status || String(lastScan.status) === "complete";
    const pages = isComplete ? Number(lastScan?.pages_read) : NaN;
    const records = Number(
      (isComplete ? lastScan?.records_read : null) ?? MAX_RECORDS[store.domain] ?? 0,
    );
    const pageCount = Number.isFinite(pages) && pages > 0
      ? Math.max(1, Math.round(pages))
      : Math.max(1, Math.ceil((Number.isFinite(records) && records > 0 ? records : 0) / 250));
    // A resume does not read the pages already saved, so the estimate must
    // count only what is left. Offering the full-catalogue time for a store
    // that is 3 pages in would overstate the next attempt by that much.
    const resumeFrom = Math.max(1, Number(checkpoint?.next_page) || 1);
    const pagesRemaining = Math.max(1, pageCount - (resumeFrom - 1));
    const duration = pagesRemaining * SHOPIFY_FEED_SECONDS_PER_PAGE;
    return {
      duration_sec: duration,
      duration_source: "shopify_feed_30s_page",
      pages_expected: pageCount,
      pages_remaining: pagesRemaining,
      resume_from: resumeFrom > 1 ? resumeFrom : null,
      long_scan: duration >= LONG_SCAN_SEC,
      max_records: MAX_RECORDS[store.domain] ?? null,
      cost_usd: 0,
    };
  }
  const measured = Number(lastScan?.duration_sec);
  const firstRun = Number(MEASURED_DURATIONS_SEC[store.domain] || 0);
  const test = Number(TEST_DURATIONS_SEC[store.domain] || 120);
  const source = Number.isFinite(measured) && measured > 0
    ? "last_scan"
    : firstRun > 0
      ? "first_run"
      : "test";
  const duration = source === "last_scan" ? measured : source === "first_run" ? firstRun : test;
  return {
    duration_sec: duration,
    duration_source: source,
    long_scan: duration >= LONG_SCAN_SEC,
    max_records: MAX_RECORDS[store.domain] ?? null,
    cost_usd: 0,
  };
}

export function buildScanPlan(stores, estimates = {}, { mode = "full_catalogue", scope = "full_catalogue", selectedIds = [] } = {}) {
  const selected = new Set(selectedIds);
  return stores
    .filter((store) => store.is_enabled !== false)
    .map((store) => {
      const effectiveScope = storeScopeFor(store, scope);
      const estimate = estimates[store.id] || estimateStore(store, null);
      const deadlines = storeDeadlines(store, mode, effectiveScope);
      return {
        store,
        selected: selected.size ? selected.has(store.id) : true,
        scope: effectiveScope,
        mode,
        duration_sec: estimate.duration_sec,
        duration_source: estimate.duration_source,
        long_scan: Boolean(estimate.long_scan ?? estimate.duration_sec >= LONG_SCAN_SEC),
        max_records: estimate.max_records,
        cost_usd: 0,
        soft_deadline_sec: deadlines.soft,
        hard_deadline_sec: deadlines.hard,
      };
    });
}

export function validateScanRequest({ storeIds, mode, scope } = {}) {
  if (!Array.isArray(storeIds) || !storeIds.length) return "Select at least one store.";
  if (!["full_catalogue", "tracked"].includes(mode)) return "Choose a scan type.";
  if (!["full_catalogue", "brand_scoped", "tracked"].includes(scope)) return "Choose a valid scope.";
  return null;
}

export function scanTotals(storeRows = []) {
  const counts = {};
  for (const row of storeRows) {
    const status = String(row.status || "not_checked");
    counts[status] = (counts[status] || 0) + 1;
  }
  return {
    total: storeRows.length,
    counts,
    finished: storeRows.filter((row) => TERMINAL_SCAN_STATUSES.has(String(row.status || ""))).length,
  };
}

export function scanIsActive(scan, storeRows = []) {
  if (scan?.status && ACTIVE_SCAN_STATUSES.has(String(scan.status))) return true;
  return storeRows.some((row) => ACTIVE_SCAN_STATUSES.has(String(row.status || "")));
}

export function progressPercent(storeRows = []) {
  if (!storeRows.length) return 0;
  const finished = storeRows.filter((row) => TERMINAL_SCAN_STATUSES.has(String(row.status || ""))).length;
  return Math.round((finished * 100) / storeRows.length);
}

export function summariseScan(scan, storeRows = []) {
  const totals = scanTotals(storeRows);
  const failed = storeRows.filter(
    (row) => ["failed", "blocked"].includes(String(row.status || ""))
      && String(row.error_class || "") !== "stopped",
  ).length;
  const complete = totals.counts.complete || 0;
  const stopped = String(scan?.status || "") === "stopped"
    || Boolean(scan?.stop_requested_at)
    || storeRows.some((row) => String(row.error_class || "") === "stopped");
  if (!totals.total) return { tone: "neutral", text: "No stores selected." };
  if (failed && failed === totals.total) {
    return {
      tone: "red",
      text: `${plural(failed, "store")} couldn't be scanned.`,
    };
  }
  if (failed) {
    return {
      tone: "amber",
      text: `${complete} complete, ${failed} failed or blocked, ${totals.total - complete - failed} partial.`,
    };
  }
  if (complete === totals.total) {
    return { tone: "green", text: `${plural(complete, "store")} completed.` };
  }
  if (stopped) {
    return {
      tone: "neutral",
      text: complete > 0
        ? `Scan stopped. ${plural(complete, "store")} completed.`
        : "Scan stopped. Products already read are kept.",
    };
  }
  return { tone: "neutral", text: `${totals.finished} of ${totals.total} stores finished.` };
}

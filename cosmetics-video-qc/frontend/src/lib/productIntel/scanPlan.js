import { ACTIVE_SCAN_STATUSES, TERMINAL_SCAN_STATUSES } from "./constants.js";

export const MAX_RECORDS = {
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
};

export const TEST_DURATIONS_SEC = {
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
};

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

export function estimateStore(store, lastScan) {
  const measured = Number(lastScan?.duration_sec);
  const test = Number(TEST_DURATIONS_SEC[store.domain] || 120);
  const duration = Number.isFinite(measured) && measured > 0 ? measured : test;
  return {
    duration_sec: duration,
    duration_source: Number.isFinite(measured) && measured > 0 ? "last_scan" : "test",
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
  const failed = (totals.counts.failed || 0) + (totals.counts.blocked || 0);
  const complete = totals.counts.complete || 0;
  if (!totals.total) return { tone: "neutral", text: "No stores selected." };
  if (failed && failed === totals.total) {
    return { tone: "red", text: `All ${totals.total} stores failed or were blocked.` };
  }
  if (failed) {
    return { tone: "amber", text: `${complete} complete, ${failed} failed/blocked, ${totals.total - complete - failed} partial.` };
  }
  if (complete === totals.total) {
    return { tone: "green", text: `All ${totals.total} stores completed.` };
  }
  return { tone: "neutral", text: `${totals.finished} of ${totals.total} stores finished.` };
}

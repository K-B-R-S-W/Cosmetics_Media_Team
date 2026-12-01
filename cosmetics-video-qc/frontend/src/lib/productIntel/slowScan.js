import { estimateTrackedStore } from "./scanPlan.js";

/**
 * CHECKPOINT 17 Step 4: the watsans.lk confirmation.
 *
 * Team members do not know this store is slow, so a scan that includes it must
 * ask first - no matter HOW it was included (a picked row, Scan selected, Scan
 * all, Rescan failed or partial, or the per-row refresh icon). There is no
 * setting to turn the popup off.
 *
 * The wording is deliberately different for a tracked refresh: about 21 URLs
 * are read and the estimate comes from scanPlan's measured tracked model, so a
 * two-minute refresh is never described as a 40-minute full scan.
 */
export const SLOW_SCAN_DOMAIN = "watsans.lk";

const OTHER_STORES_NOTE =
  "Other stores in this scan run before or after it, one store at a time.";
const CLOSE_NOTE =
  "Closing this popup leaves the worker running: the scan continues.";

/** The watsans row among the stores about to be scanned, or null. */
export function slowStoreInScan(stores = [], storeIds = []) {
  const wanted = new Set((storeIds || []).map(String));
  return (
    (stores || []).find(
      (store) =>
        String(store.domain || "") === SLOW_SCAN_DOMAIN && wanted.has(String(store.id)),
    ) || null
  );
}

function minutesLabel(seconds) {
  const minutes = Math.max(1, Math.round(Number(seconds || 0) / 60));
  return `${minutes} minute${minutes === 1 ? "" : "s"}`;
}

/**
 * The exact copy for the confirmation, returned as lines so a unit test can
 * assert both modes and neither can drift.
 */
export function slowScanCopy({ mode = "full_catalogue", store = null } = {}) {
  if (mode === "tracked") {
    const estimate = estimateTrackedStore(store || {});
    let estimateLine;
    if (!estimate.duration_sec) {
      estimateLine =
        "This store takes longer. A tracked refresh has no verified tracked URLs for it yet, so it has nothing to read.";
    } else {
      const urls = estimate.urls ? `${estimate.urls} tracked URL${estimate.urls === 1 ? "" : "s"}` : "the tracked URLs";
      estimateLine =
        `This store takes longer. A tracked refresh reads ${urls}: ` +
        `estimate about ${minutesLabel(estimate.duration_sec)}.`;
    }
    return {
      title: "Scan watsans.lk?",
      domain: SLOW_SCAN_DOMAIN,
      mode,
      estimate_sec: estimate.duration_sec,
      estimate_source: estimate.duration_source,
      lines: [estimateLine, OTHER_STORES_NOTE, CLOSE_NOTE],
      confirm_label: "Continue",
      cancel_label: "Cancel",
    };
  }

  return {
    title: "Scan watsans.lk?",
    domain: SLOW_SCAN_DOMAIN,
    mode,
    estimate_sec: null,
    estimate_source: "full_scan",
    lines: [
      "This store takes longer. Estimate: 40 minutes or more (a full scan can take over an hour).",
      OTHER_STORES_NOTE,
      CLOSE_NOTE,
    ],
    confirm_label: "Continue",
    cancel_label: "Cancel",
  };
}

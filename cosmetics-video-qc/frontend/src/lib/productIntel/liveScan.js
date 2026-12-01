/**
 * PART B: the live Product Intel scan, from the SAME source of truth as the page.
 *
 * The Scan popup used to seed its Stop state only from each store's `latest`
 * store-scan row. `latest` is the newest store row, so an OLDER parent scan
 * that is still queued or running can be hidden behind a NEWER partial row for
 * the same store. The page already finds the live parent from the scans list;
 * these helpers make both surfaces agree.
 *
 * A live parent is a `product_intel_scans` row with status queued or running,
 * whatever its store rows say. That is what also covers a stuck parent: a row
 * with no queued/running store rows and no queued/running jobs is still live
 * and must still offer Stop.
 */
import { ACTIVE_SCAN_STATUSES } from "./constants.js";

export const LIVE_SCAN_STATUSES = ACTIVE_SCAN_STATUSES;

export function scanIsLive(scan) {
  return Boolean(scan) && LIVE_SCAN_STATUSES.has(String(scan.status || ""));
}

/** The live parent scan among the scans list, or null. */
export function liveScanFromScans(scans = []) {
  return (scans || []).find((scan) => scanIsLive(scan)) || null;
}

/** Its id as a string, or null. */
export function liveScanIdFrom(scans = []) {
  const scan = liveScanFromScans(scans);
  return scan?.id ? String(scan.id) : null;
}

/**
 * The old per-store fallback, used only when the caller has no live parent id.
 *
 * `latest` is a `product_intel_store_scans` row, so its parent id is `scan_id`;
 * `latest.id` is the store row's own id and is kept only as a last resort for a
 * payload that predates the field.
 */
export function fallbackScanIdFromStores(stores = []) {
  const row = (stores || []).find((store) =>
    LIVE_SCAN_STATUSES.has(String(store.latest?.status || "")),
  );
  const latest = row?.latest;
  if (!latest) return null;
  const id = latest.scan_id || latest.id;
  return id ? String(id) : null;
}

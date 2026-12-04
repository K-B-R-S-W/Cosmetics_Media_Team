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

/**
 * The header pill's state, derived from REAL rows only.
 *
 * THE DEFECT THIS FIXES
 *   `page.jsx` rendered `background || scanId ? "scanning" : ...`. On a terminal
 *   poll the effect stores the finished scan in `background` so the summary
 *   notice can render, and nothing ever cleared it — so once a scan finished the
 *   pill went on saying "Scanning" until a full reload, while `scanId` was
 *   already null and no scan existed.
 *
 * THE RULE
 *   A scan is in progress exactly when we hold a tracking id AND that scan's own
 *   status is still queued or running. `background` never votes: it is a
 *   FINISHED scan kept only for its notice. When nothing is live the answer falls
 *   through to the real store data, so "Needs attention" is shown when a store
 *   has never scanned or last failed, and "Idle" otherwise.
 *
 * @param {object} args
 * @param {object|null} args.scan        the live scan row (or null)
 * @param {string|null} args.trackedId   the id we are polling (scanId/liveScanId)
 * @param {number|null} args.attention   stores needing attention, null = unknown
 */
export function headerState({ scan = null, trackedId = null, attention = null } = {}) {
  if (trackedId && scanIsLive(scan)) {
    return scan?.stop_requested_at ? "stopping" : "scanning";
  }
  const needsAttention = Number.isFinite(Number(attention)) && Number(attention) > 0;
  return needsAttention ? "attention" : "idle";
}

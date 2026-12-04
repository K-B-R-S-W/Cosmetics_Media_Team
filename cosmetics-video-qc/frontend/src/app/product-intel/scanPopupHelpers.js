export function footerStateFor({
  running = false,
  stopRequested = false,
  stopping = false,
  busy = false,
  selectedCount = 0,
  competitorCount = 0,
  failedCount = 0,
} = {}) {
  if (running) {
    return {
      mode: "running",
      reason: stopRequested ? "Stopping the current scan…" : "A scan is running",
      stopLabel: stopRequested || stopping ? "Stopping…" : "Stop scan",
      stopDisabled: Boolean(stopping || stopRequested),
      stopTitle: stopRequested
        ? "Stop already requested; waiting for the current store to finish"
        : "Stop the active scan",
    };
  }
  return {
    mode: "idle",
    clearDisabled: selectedCount === 0,
    clearTitle: selectedCount === 0 ? "No stores selected" : "Clear selected stores",
    scanSelectedDisabled: Boolean(busy || selectedCount === 0),
    scanSelectedTitle: busy
      ? "Starting scan…"
      : selectedCount === 0
        ? "Select at least one store to scan"
        : `Scan ${selectedCount} selected ${selectedCount === 1 ? "store" : "stores"}`,
    scanAllDisabled: Boolean(busy || competitorCount === 0),
    scanAllTitle: busy
      ? "Starting scan…"
      : competitorCount === 0
        ? "No competitor stores available"
        : "Scan all competitor stores",
    rescanFailedCount: failedCount,
    rescanFailedLabel: failedCount > 0 ? `Rescan failed or partial (${failedCount})` : "Rescan failed or partial",
    rescanFailedDisabled: Boolean(busy || failedCount === 0),
    rescanFailedTitle: busy ? "Starting scan…" : "Rescan stores that failed or finished partially",
  };
}

export function brightDataSummary(brightdata) {
  if (!brightdata || typeof brightdata !== "object") return "";
  const pagesByMethod = brightdata.pages_by_method || {};
  const fallback = Math.max(0, Number(pagesByMethod.brightdata_fallback) || 0);
  if (fallback <= 0) return "";
  const direct = Math.max(0, Number(pagesByMethod.direct) || 0);
  const total = fallback + direct;
  const credits = Math.max(0, Number(brightdata.credits_reserved) || 0);
  const parts = [
    direct > 0
      ? `${fallback} of ${total} pages via fallback`
      : `${fallback} ${fallback === 1 ? "page" : "pages"} via fallback`,
  ];
  if (credits > 0) {
    parts.push(`${credits} ${credits === 1 ? "credit" : "credits"} used`);
  }
  if (brightdata.page_cap_reached) {
    parts.push("page cap reached");
  }
  return parts.join(" · ");
}

export function friendlyScanError({
  errorClass = "",
  message = "",
  note = "",
  status = "",
  brightdata = null,
} = {}) {
  const cls = String(errorClass || brightdata?.failure_reason || "").toLowerCase();
  const raw = String(message || note || "");
  const lower = raw.toLowerCase();

  if (cls === "stopped" || String(status || "") === "stopped" || lower.includes("stopped by user")) {
    return "Stopped before finishing. Products already read were saved; rescan anytime to read the rest.";
  }
  if (cls === "stale" || lower.includes("heartbeat expired") || lower.includes("dead or timed-out")) {
    return "The worker stopped before this store finished. Rescan it to continue where it left off.";
  }
  if (cls === "http_429" || cls === "http_429_cooldown" || lower.includes("429") || lower.includes("rate limit")) {
    return "The store asked us to slow down temporarily. Wait for the cooldown to end, then rescan to continue.";
  }
  if (cls === "http_403" || cls === "http_401" || cls === "captcha" || lower.includes("403") || lower.includes("captcha")) {
    return "The store blocked direct access to its pages. Try rescanning later or check whether the store changed its protection.";
  }
  if (cls === "robots" || lower.includes("robots.txt") || lower.includes("disallowed")) {
    return "The store's robots.txt rules prevented automated reading of these pages.";
  }
  if (cls === "exception" || lower.includes("persistence failed")) {
    return "Products were read, but saving them was interrupted. Rescan this store to finish saving.";
  }
  if (cls === "deadline" || lower.includes("deadline")) {
    return "This store reached its scan time limit before finishing. Products read so far were saved; rescan to continue.";
  }
  if (cls === "brightdata_budget") {
    return "The monthly Bright Data fallback budget is used up. Wait for the next reset before retrying.";
  }
  if (cls === "brightdata_reserve") {
    return "Remaining Bright Data credits are reserved for our own store. Try rescanning later when direct reads succeed.";
  }
  if (cls === "brightdata_page_cap" || brightdata?.page_cap_reached) {
    return "This store reached the per-scan Bright Data page limit. Rescan to continue reading the remaining pages.";
  }
  if (cls === "brightdata_page_html") {
    return "Bright Data returned a page without readable HTML. Rescan this store to try again.";
  }
  if (cls.startsWith("brightdata") || lower.includes("snapshot") || lower.includes("timed out")) {
    return "The fallback reader took too long or returned an error. Rescan this store to try again.";
  }
  if (!cls && !raw && brightdata) {
    return "Completed using the Bright Data fallback for pages that could not be read directly.";
  }
  if (!cls && !raw) {
    return "This scan finished with partial results. Rescan to read any remaining pages.";
  }
  return "This scan could not finish normally. Try rescanning, or inspect Technical details below.";
}

export function routeLabel(route) {
  const value = String(route || "");
  if (value === "shopify_feed_country_lk") return "Shopify feed (LK)";
  if (value === "shopify_feed") return "Shopify feed";
  if (value === "woo_store_api") return "WooCommerce API";
  if (value.startsWith("custom_")) return "Custom extractor";
  return value || null;
}

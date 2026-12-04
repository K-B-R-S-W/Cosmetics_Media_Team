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

export const QUALITY_RATING_BADGE = {
  Excellent: "pass",
  Good: "pass",
  Fair: "recommended",
  Poor: "must-fix",
};

export function qualityMetricPill(metric) {
  if (metric.value === null || metric.value === undefined) {
    return { text: "NOT MEASURED", badge: "visual" };
  }
  if (!metric.rating) {
    return { text: "NOT RATED", badge: "visual" };
  }
  return { text: metric.rating, badge: QUALITY_RATING_BADGE[metric.rating] || "visual" };
}

export const REPORT_CARD_GAP = "24px";

export function startedByLabel(email) {
  const value = String(email || "").trim();
  if (!value || value.toLowerCase() === "unknown") return "unknown";
  return value.split("@")[0] || value;
}

export function formatJobElapsed(value, now = Date.now()) {
  const started = Date.parse(value || "");
  if (!Number.isFinite(started)) return "unknown";
  const seconds = Math.max(0, Math.floor((now - started) / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ${String(seconds % 60).padStart(2, "0")}s`;
  const hours = Math.floor(minutes / 60);
  return `${hours}h ${String(minutes % 60).padStart(2, "0")}m`;
}

export const ANALYZER_PLATFORMS = [
  { id: "tiktok", label: "TikTok" },
  { id: "instagram", label: "Instagram" },
  { id: "facebook", label: "Facebook" },
  { id: "youtube", label: "YouTube Shorts" },
];

export const ANALYZER_STAGES = [
  "Upload", "Preprocessing", "Transcription", "Vision Analysis",
  "QC Judging", "Competitive Context", "Prediction", "Final Report",
];

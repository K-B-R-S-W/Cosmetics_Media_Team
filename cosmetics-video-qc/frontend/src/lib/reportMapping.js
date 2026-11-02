export function formatSec(s) {
  if (s === null || s === undefined || isNaN(s)) return null;
  const mins = Math.floor(s / 60);
  const secs = Math.floor(s % 60);
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

export function formatFindingTimestamp(start, end, fallback = null) {
  if (start !== null && start !== undefined && !isNaN(start)) {
    const startFmt = formatSec(start);
    const effectiveEnd = (end !== null && end !== undefined && !isNaN(end)) ? end : start;
    const endFmt = formatSec(effectiveEnd);
    if (startFmt !== null) {
      return (endFmt !== null && endFmt !== startFmt) ? `${startFmt} - ${endFmt}` : startFmt;
    }
  }
  return fallback;
}

export function mapAudioLoudness(audio) {
  if (!audio || typeof audio !== "object") return null;
  // EBU R128 integrated loudness (preprocessor.audio_loudness.measure_loudness).
  // null means "not measured" — the UI must never invent a number.
  return audio.lufs_integrated ?? null;
}

export function extractReportWarnings(fullReportJson) {
  const warnings = fullReportJson?.artifacts?.warnings;
  return Array.isArray(warnings) ? warnings : [];
}

export function mapVideoEvent(event, index) {
  if (!event || typeof event !== "object") return null;
  const start = event.start_s ?? event.start_sec ?? null;
  const end = event.end_s ?? event.end_sec ?? null;
  const category = String(event.category || "camera_motion").toLowerCase();
  const rawType = event.event_type || event.type || category;
  return {
    id: event.id || `${rawType}-${index}`,
    timestamp: formatFindingTimestamp(start, end),
    type: String(rawType).replace(/_/g, " "),
    category,
    description: event.description || "",
    confidence: typeof event.confidence === "number" ? event.confidence : null,
    source: String(event.source || "").toLowerCase(),
    confirmedBy: Array.isArray(event.confirmed_by) ? event.confirmed_by : [],
    unconfirmed: Boolean(event.unconfirmed_by_opencv),
  };
}

export function mapVideoEvents(events) {
  if (!Array.isArray(events)) return [];
  return events.map(mapVideoEvent).filter(Boolean);
}

export function mapFindingRow(f, i) {
  const start = f.timestamp_start ?? f.timestamp_start_sec;
  const end = f.timestamp_end ?? f.timestamp_end_sec;
  const rawTs = f.timestamp;
  // P3.3 B1 (A1/A2): the backend marks evidence it could not ground as "unknown"
  // (timestamp outside the video, or an absence finding with no frame/segment).
  const evidence = f.evidence && typeof f.evidence === "object" ? f.evidence : {};
  const evidenceStatus = String(evidence.status || f.evidence_status || "").toLowerCase() || null;
  const formattedTs = (start !== undefined && start !== null)
    ? formatFindingTimestamp(start, end)
    : (rawTs || null);

  return {
    id: f.id || `f-${i + 1}`,
    title: f.title || "Quality Finding",
    severity: (f.severity || "RECOMMENDED").toUpperCase(),
    category: f.category || "visual",
    timestamp: evidenceStatus === "unknown" ? "unknown" : formattedTs,
    evidenceStatus,
    description: f.description || "",
    recommendation: f.recommendation || "",
  };
}

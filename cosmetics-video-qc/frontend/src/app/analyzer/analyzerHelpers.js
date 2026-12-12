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
  { id: "youtube", label: "YouTube" },
];

export const FORECAST_PLATFORM_LIST = [
  { id: "tiktok", label: "TikTok", autoTracking: true },
  { id: "instagram", label: "Instagram", autoTracking: true },
  { id: "facebook", label: "Facebook", autoTracking: false },
  { id: "youtube", label: "YouTube", autoTracking: false },
];

export function canonicalAnalyzerPlatform(platform) {
  const raw = String(platform || "").trim().toLowerCase();
  if (raw === "tiktok" || raw === "tt") return "tiktok";
  if (raw === "instagram" || raw === "ig" || raw === "instagram_reels" || raw === "instagram_reel") return "instagram";
  if (raw === "facebook" || raw === "fb" || raw === "facebook_reels" || raw === "facebook_reel") return "facebook";
  if (raw === "youtube" || raw === "yt" || raw === "youtube_shorts" || raw === "youtube_short") return "youtube";
  return null;
}

export function normalizeReportPredictions(reportData) {
  const result = { tiktok: null, instagram: null, facebook: null, youtube: null };
  if (!reportData || typeof reportData !== "object") return result;

  if (reportData.predictions && typeof reportData.predictions === "object") {
    for (const { id } of FORECAST_PLATFORM_LIST) {
      result[id] = reportData.predictions[id] || null;
    }
    return result;
  }

  if (reportData.prediction && typeof reportData.prediction === "object") {
    const plat = canonicalAnalyzerPlatform(reportData.prediction.platform) || "instagram";
    result[plat] = reportData.prediction;
  }
  return result;
}

export function defaultForecastPlatform(reportData) {
  const preds = normalizeReportPredictions(reportData);
  if (preds.tiktok) return "tiktok";
  if (preds.instagram) return "instagram";
  if (preds.facebook) return "facebook";
  if (preds.youtube) return "youtube";
  return "tiktok";
}

export const ANALYZER_STAGES = [
  "Upload", "Preprocessing", "Transcription", "Vision Analysis",
  "QC Judging", "Competitive Context", "Prediction", "Final Report",
];

// Mirrors backend/preprocessor/qc_checks.py loudness_range thresholds.
export const AUDIO_LOUDNESS_MIN_LUFS = -17.0;
export const AUDIO_LOUDNESS_MAX_LUFS = -11.0;

const CONTENT_TYPE_LABELS = {
  product: "Product video",
  tutorial: "Tutorial",
  ugc_review: "UGC review",
  transformation: "Transformation",
  routine: "Routine",
};

function titleizeSlug(value) {
  const clean = String(value || "").trim().replace(/[_-]+/g, " ");
  if (!clean) return "";
  return clean.charAt(0).toUpperCase() + clean.slice(1);
}

export function buildVerdictSummary({ mustFixCount = 0, recommendedCount = 0, reportIsDegraded = false } = {}) {
  const mustFix = Number.isFinite(Number(mustFixCount)) ? Math.max(0, Number(mustFixCount)) : 0;
  const recommended = Number.isFinite(Number(recommendedCount)) ? Math.max(0, Number(recommendedCount)) : 0;
  const fixText = mustFix === 1 ? "1 must-fix issue" : `${mustFix} must-fix issues`;
  const checkText = recommended === 1 ? "1 item to check" : `${recommended} items to check`;

  if (mustFix > 0) {
    const base = recommended > 0
      ? `${fixText} and ${checkText} found before posting.`
      : `${fixText} found before posting.`;
    return reportIsDegraded
      ? `${base} Some checks did not run, so results below are partial.`
      : base;
  }

  if (reportIsDegraded) {
    return recommended > 0
      ? `No must-fix issues found, with ${checkText}. Some checks did not run, so results below are partial.`
      : "No issues found in the checks that ran, but some checks did not run. Results below are partial.";
  }

  if (recommended > 0) {
    return `No must-fix issues found. ${checkText} before posting.`;
  }
  return "The checks that ran found no issues.";
}

export function formatClassificationLabel(classification, classificationMissing = false) {
  if (classificationMissing || !classification || !classification.contentType) {
    return "Video type unknown";
  }
  const rawType = String(classification.contentType).trim().toLowerCase();
  if (!rawType) return "Video type unknown";
  const typeLabel = CONTENT_TYPE_LABELS[rawType] || titleizeSlug(rawType);
  const categoryLabel = classification.productCategory ? titleizeSlug(classification.productCategory) : "";
  return categoryLabel ? `${typeLabel} · ${categoryLabel}` : typeLabel;
}

export function formatAudioLevel(lufs, truePeak) {
  const hasLufs = lufs !== null && lufs !== undefined && lufs !== "" && Number.isFinite(Number(lufs));
  const hasPeak = truePeak !== null && truePeak !== undefined && truePeak !== "" && Number.isFinite(Number(truePeak));

  if (!hasLufs) {
    return {
      label: "Not measured",
      tone: "neutral",
      detail: hasPeak ? `${truePeak} dBTP true peak` : null,
    };
  }

  const value = Number(lufs);
  let label = "Good volume";
  let tone = "pass";
  if (value < AUDIO_LOUDNESS_MIN_LUFS) {
    label = "Mix below range";
    tone = "warn";
  } else if (value > AUDIO_LOUDNESS_MAX_LUFS) {
    label = "Mix above range";
    tone = "warn";
  }

  const detail = hasPeak ? `${lufs} LUFS · ${truePeak} dBTP` : `${lufs} LUFS`;
  return { label, tone, detail };
}

// Voice vs music lines for the Audio block. null when it was not measured: nothing invented.
// Informational only: it is not a pass/fail check (no threshold could be calibrated).
export function formatVoiceMusic(voiceMusic) {
  if (!voiceMusic || typeof voiceMusic !== "object") return null;
  if (!voiceMusic.voicePresent) return { lines: ["No voice detected"] };
  const lines = [];
  const gap = Number(voiceMusic.gapDb);
  if (voiceMusic.gapDb !== null && voiceMusic.gapDb !== undefined && Number.isFinite(gap)) {
    const size = Math.abs(gap).toFixed(1);
    lines.push(gap >= 0 ? `Voice ${size} dB above the music` : `Music ${size} dB louder than the voice`);
  }
  const close = Number(voiceMusic.within6Pct);
  if (voiceMusic.within6Pct !== null && voiceMusic.within6Pct !== undefined && Number.isFinite(close)) {
    lines.push(`Music within 6 dB of the voice for ${Math.round(close)}% of speech`);
  }
  return lines.length ? { lines } : null;
}

export function formatCtaStatus(ctaVerdict) {
  if (!ctaVerdict || typeof ctaVerdict !== "object") return null;
  const verdict = String(ctaVerdict.verdict || "").toLowerCase();
  const conflictText = ctaVerdict.conflict ? "Our checks disagreed" : null;
  if (verdict === "present") {
    return { label: "Call to action: Found", tone: "pass", conflictText };
  }
  if (verdict === "missing") {
    return { label: "Call to action: Missing", tone: "warn", conflictText };
  }
  return { label: "Call to action: Unclear - check manually", tone: "warn", conflictText };
}

export function formatRepetitionRisk(noveltyRisk) {
  const risk = noveltyRisk ? String(noveltyRisk).trim().toUpperCase() : "";
  if (risk === "HIGH") {
    return {
      label: "High",
      color: "var(--must-fix)",
      detail: "Very similar to a recent post — estimate lowered.",
    };
  }
  if (risk === "MODERATE") {
    return {
      label: "Moderate",
      color: "var(--recommended)",
      detail: "Some overlap with recent posts — slight reduction applied.",
    };
  }
  if (risk === "LOW") {
    return {
      label: "Low",
      color: "var(--pass)",
      detail: "Fresh topic — no overlap reduction.",
    };
  }
  return {
    label: "Not checked",
    color: "var(--text-muted)",
    detail: "Could not compare against recent posts.",
  };
}

export function formatCalibrationAdjustment(calibrationFactor) {
  if (calibrationFactor === null || calibrationFactor === undefined || calibrationFactor === "") {
    return {
      label: "Not available",
      detail: "No calibration data recorded for this forecast.",
    };
  }
  const value = Number(calibrationFactor);
  if (!Number.isFinite(value)) {
    return {
      label: "Not available",
      detail: "No calibration data recorded for this forecast.",
    };
  }
  if (Math.abs(value - 1.0) < 0.001) {
    return {
      label: "Not adjusted yet",
      detail: "Not adjusted yet (no linked posts)",
    };
  }
  const pct = Math.round(Math.abs(value - 1.0) * 100);
  if (value > 1.0) {
    return {
      label: `Adjusted up +${pct}%`,
      detail: "Raised based on past linked posts performing higher than predicted.",
    };
  }
  return {
    label: `Adjusted down -${pct}%`,
    detail: "Lowered based on past linked posts performing lower than predicted.",
  };
}

export function formatForecastLockCopy({
  isLocked = false,
  classificationMissing = false,
  unavailable = false,
  insufficient = false,
} = {}) {
  if (isLocked) {
    return {
      badge: "Paused",
      heading: "Forecast paused until must-fix issues are resolved",
    };
  }
  if (classificationMissing) {
    return {
      badge: "Unavailable",
      heading: "Video type needed to forecast",
    };
  }
  if (unavailable) {
    return {
      badge: "Unavailable",
      heading: "Forecast unavailable",
    };
  }
  if (insufficient) {
    return {
      badge: "Unavailable",
      heading: "Not enough data to forecast",
    };
  }
  return { badge: "Ready", heading: null };
}

export function formatPlatformDisplayName(platform) {
  const canonical = canonicalAnalyzerPlatform(platform);
  if (canonical === "tiktok") return "TikTok";
  if (canonical === "instagram") return "Instagram";
  if (canonical === "facebook") return "Facebook";
  if (canonical === "youtube") return "YouTube";
  return titleizeSlug(platform) || "Unknown";
}

export function formatHistoryStatus(status) {
  const raw = String(status || "").trim().toLowerCase();
  if (raw === "degraded") return "Partial";
  return status || "unknown";
}

const POOL_TIER_LABELS = {
  "product_category+content_type": "Same category & format",
  content_type: "Same format",
  platform_only: "All posts on platform",
  fallback_pool: "Fallback comparison",
  direct_report: "Saved report",
  no_data: "Not enough data",
  insufficient: "Not enough data",
};

function isUsableTier(tier) {
  const normalized = String(tier || "").trim().toLowerCase();
  return Boolean(normalized && normalized !== "no_data" && normalized !== "insufficient");
}

export function formatUsedPoolTier(baseline) {
  if (!baseline || typeof baseline !== "object") return "Not enough data";
  const selectedPool = String(baseline.selectedPool || "").trim().toLowerCase();
  const ownTier = baseline.ownMatchTier || null;
  const compTier = baseline.competitorMatchTier || null;

  let activeTier = null;
  if (selectedPool === "own") {
    activeTier = ownTier;
  } else if (selectedPool === "competitor") {
    activeTier = compTier;
  } else {
    const minSample = Number(baseline.minSample ?? 10);
    const ownSize = Number(baseline.ownPoolSize ?? 0);
    if (ownSize >= minSample && isUsableTier(ownTier)) {
      activeTier = ownTier;
    } else if (isUsableTier(compTier)) {
      activeTier = compTier;
    } else {
      activeTier = ownTier || compTier;
    }
  }

  const normalized = String(activeTier || "").trim().toLowerCase();
  if (!normalized) return "Not enough data";
  return POOL_TIER_LABELS[normalized] || titleizeSlug(normalized.replace(/\+/g, " & "));
}

const SHORT_MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

export function formatPresenterDate(raw) {
  if (!raw || typeof raw !== "string") return "unknown";
  const trimmed = raw.trim();
  if (!trimmed || trimmed.toLowerCase() === "unknown") return "unknown";
  const isoMatch = trimmed.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (isoMatch) {
    const year = Number(isoMatch[1]);
    const month = Number(isoMatch[2]) - 1;
    const day = Number(isoMatch[3]);
    if (month >= 0 && month <= 11 && day >= 1 && day <= 31) {
      return `${day} ${SHORT_MONTHS[month]} ${year}`;
    }
  }
  const parsed = new Date(trimmed);
  if (Number.isNaN(parsed.getTime())) return "unknown";
  return `${parsed.getUTCDate()} ${SHORT_MONTHS[parsed.getUTCMonth()]} ${parsed.getUTCFullYear()}`;
}

export function groupEarlierVideos(earlierVideos = []) {
  if (!Array.isArray(earlierVideos) || earlierVideos.length === 0) return [];
  const groups = new Map();
  for (const item of earlierVideos) {
    if (!item || typeof item !== "object") continue;
    const filename = String(item.filename || item.video_id || item.videoId || "Unknown video").trim();
    const dateLabel = formatPresenterDate(item.date || item.created_at || item.createdAt || null);
    if (!groups.has(filename)) {
      groups.set(filename, { filename, count: 0, dateCounts: new Map() });
    }
    const g = groups.get(filename);
    g.count += 1;
    g.dateCounts.set(dateLabel, (g.dateCounts.get(dateLabel) || 0) + 1);
  }
  return [...groups.values()].map((g) => {
    const datesSummary = [...g.dateCounts.entries()]
      .map(([d, n]) => (n > 1 ? `${d} ×${n}` : d))
      .join(", ");
    return {
      filename: g.filename,
      count: g.count,
      datesSummary,
    };
  });
}

// Run details: the stored UTC ISO time as a short Sri Lanka local time.
export function formatRunTime(raw) {
  if (!raw || typeof raw !== "string") return "unknown";
  const parsed = new Date(raw);
  if (Number.isNaN(parsed.getTime())) return "unknown";
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Colombo",
    day: "numeric", month: "short", year: "numeric",
    hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false,
  }).formatToParts(parsed);
  const get = (type) => parts.find((part) => part.type === type)?.value || "";
  return `${get("day")} ${get("month")} ${get("year")}, ${get("hour")}:${get("minute")}:${get("second")} (Sri Lanka)`;
}

export function formatRunElapsed(startRaw, endRaw) {
  const start = new Date(startRaw || "").getTime();
  const end = new Date(endRaw || "").getTime();
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return null;
  const total = Math.round((end - start) / 1000);
  const minutes = Math.floor(total / 60);
  return minutes > 0 ? `${minutes}m ${String(total % 60).padStart(2, "0")}s` : `${total}s`;
}

// Provisional thresholds (pending approval before wiring into UI in Stage 4):
// - Estimate strength: 30 (High), 15 (Medium); High requires exact category+format
//   match, Medium requires category+format or format match. Repetition/novelty risk
//   does not lower strength; it is returned separately via repetitionNote.
// - Real-result accuracy gating: 5 (minimum linked posts), 10 (standard reading;
//   5..9 is labelled an early reading).
export const ESTIMATE_STRENGTH_THRESHOLDS = Object.freeze({
  HIGH_MIN_POOL: 30,
  MEDIUM_MIN_POOL: 15,
  EXACT_TIERS: Object.freeze(["product_category+content_type"]),
  FORMAT_TIERS: Object.freeze(["product_category+content_type", "content_type"]),
});

export const ACCURACY_READING_THRESHOLDS = Object.freeze({
  MIN_LINKED_POSTS: 5,
  STANDARD_LINKED_POSTS: 10,
});

function resolveActiveMatchTier(prediction) {
  const ownSize = Number(prediction?.ownPoolSize ?? 0);
  const minSample = Number(prediction?.minSample ?? 10);
  if (ownSize >= minSample && prediction?.ownMatchTier) {
    return String(prediction.ownMatchTier).toLowerCase();
  }
  if (prediction?.competitorMatchTier) {
    return String(prediction.competitorMatchTier).toLowerCase();
  }
  if (prediction?.ownMatchTier) {
    return String(prediction.ownMatchTier).toLowerCase();
  }
  return null;
}

function resolveRepetitionNote(noveltyRisk) {
  const risk = noveltyRisk ? String(noveltyRisk).toUpperCase() : null;
  if (risk === "HIGH") {
    return "Very similar to a recent post. The forecast already lowers the estimate for this.";
  }
  if (risk === "MODERATE") {
    return "Some overlap with a recent post. The forecast already adjusts slightly for this.";
  }
  return null;
}

export function evaluateEstimateStrength(prediction) {
  if (!prediction || String(prediction.status || "").toLowerCase() === "insufficient_data") {
    return {
      level: null,
      reason: "Not enough data yet to rate estimate strength.",
      repetitionNote: null,
    };
  }

  const poolSize = Number(prediction.selectedPoolSize ?? 0);
  const tier = resolveActiveMatchTier(prediction);
  const repetitionNote = resolveRepetitionNote(prediction.noveltyRisk);

  if (tier === "fallback_pool") {
    return {
      level: "Low",
      reason: "Uses a built-in default pool rather than real tracked posts.",
      repetitionNote,
    };
  }

  if (
    poolSize >= ESTIMATE_STRENGTH_THRESHOLDS.HIGH_MIN_POOL &&
    tier &&
    ESTIMATE_STRENGTH_THRESHOLDS.EXACT_TIERS.includes(tier)
  ) {
    return {
      level: "High",
      reason: `Based on ${poolSize} similar posts in the same category and format.`,
      repetitionNote,
    };
  }

  if (
    poolSize >= ESTIMATE_STRENGTH_THRESHOLDS.MEDIUM_MIN_POOL &&
    tier &&
    ESTIMATE_STRENGTH_THRESHOLDS.FORMAT_TIERS.includes(tier)
  ) {
    const scope = tier === "product_category+content_type"
      ? "in the same category and format"
      : "in the same format";
    return {
      level: "Medium",
      reason: `Based on ${poolSize} similar posts ${scope}.`,
      repetitionNote,
    };
  }

  if (tier === "platform_only") {
    return {
      level: "Low",
      reason: `Compared against ${poolSize} general posts on this platform (broad match).`,
      repetitionNote,
    };
  }

  if (poolSize >= ESTIMATE_STRENGTH_THRESHOLDS.MEDIUM_MIN_POOL) {
    return {
      level: "Low",
      reason: `Match type unknown (${poolSize} posts)`,
      repetitionNote,
    };
  }

  if (poolSize > 0) {
    return {
      level: "Low",
      reason: `Small comparison group (${poolSize} similar posts).`,
      repetitionNote,
    };
  }

  return {
    level: "Low",
    reason: "Limited comparison data available.",
    repetitionNote,
  };
}

export function formatAccuracyReading(errorPctValue, sampleCount) {
  const count = Number.isFinite(Number(sampleCount)) ? Math.max(0, Math.floor(Number(sampleCount))) : 0;
  const numericError = errorPctValue === null || errorPctValue === undefined ? NaN : Number(errorPctValue);

  if (count < ACCURACY_READING_THRESHOLDS.MIN_LINKED_POSTS || !Number.isFinite(numericError)) {
    return {
      status: "insufficient",
      isEarlyReading: false,
      label: "Not enough real results yet",
      detail: `Based on ${count} of ${ACCURACY_READING_THRESHOLDS.MIN_LINKED_POSTS} linked posts needed`,
    };
  }

  const rounded = Math.round(numericError * 10) / 10;
  const isEarlyReading = count < ACCURACY_READING_THRESHOLDS.STANDARD_LINKED_POSTS;

  return {
    status: isEarlyReading ? "early" : "ready",
    isEarlyReading,
    label: `On average off by ~${rounded}%`,
    detail: isEarlyReading
      ? `Early reading — based on ${count} linked posts`
      : `Based on ${count} linked posts`,
  };
}

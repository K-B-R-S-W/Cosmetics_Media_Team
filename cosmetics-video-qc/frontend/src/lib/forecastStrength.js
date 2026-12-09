// Estimate strength thresholds (pending approval before wiring into UI in Stage 4):
// - High: >= 30 comparable posts, exact category + format match (not fallback_pool),
//   and repetition/novelty risk is not HIGH.
// - Medium: >= 15 comparable posts, category + format or format-level match (not
//   fallback_pool), and repetition/novelty risk is not HIGH.
// - Low: < 15 comparable posts, platform-wide/fallback/unknown match tier, or HIGH
//   repetition risk.
export const ESTIMATE_STRENGTH_THRESHOLDS = Object.freeze({
  HIGH_MIN_POOL: 30,
  MEDIUM_MIN_POOL: 15,
  EXACT_TIERS: Object.freeze(["product_category+content_type"]),
  FORMAT_TIERS: Object.freeze(["product_category+content_type", "content_type"]),
});

// Real-result accuracy gating thresholds:
// - < 5 linked posts: not enough real results yet.
// - 5..9 linked posts: early reading ("Typically off by ~X% — early reading, based on N linked posts").
// - >= 10 linked posts: standard reading ("Typically off by ~X% — based on N linked posts").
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

export function evaluateEstimateStrength(prediction) {
  if (!prediction || String(prediction.status || "").toLowerCase() === "insufficient_data") {
    return {
      level: null,
      reason: "Not enough data yet to rate estimate strength.",
    };
  }

  const poolSize = Number(prediction.selectedPoolSize ?? 0);
  const tier = resolveActiveMatchTier(prediction);
  const noveltyRisk = prediction.noveltyRisk ? String(prediction.noveltyRisk).toUpperCase() : null;
  const isFallback = tier === "fallback_pool";

  if (isFallback) {
    return {
      level: "Low",
      reason: "Uses a built-in default pool rather than real tracked posts.",
    };
  }

  if (noveltyRisk === "HIGH") {
    return {
      level: "Low",
      reason: "Very similar to a recent post, which makes views harder to predict.",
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
    };
  }

  if (tier === "platform_only") {
    return {
      level: "Low",
      reason: `Compared against ${poolSize} general posts on this platform (broad match).`,
    };
  }

  if (poolSize > 0) {
    return {
      level: "Low",
      reason: `Small comparison group (${poolSize} similar posts).`,
    };
  }

  return {
    level: "Low",
    reason: "Limited comparison data available.",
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
    label: `Typically off by ~${rounded}%`,
    detail: isEarlyReading
      ? `Early reading — based on ${count} linked posts`
      : `Based on ${count} linked posts`,
  };
}

export const INSUFFICIENT_DATA_STATUS = "insufficient_data";
// RUN 11 / F-08: the worker records this when the prediction stage itself raised.
// It is not "unlocked" (there is no prediction) and not "locked" (no must-fix
// blocked it), so it needs its own label.
export const UNAVAILABLE_STATUS = "unavailable";
export const FALLBACK_POOL_LABEL = "Estimated from a built-in default pool (not real data)";
export const FORECAST_MUST_FIX_REASON = "Performance predictions unlock once all critical Must-Fix issues are addressed.";
export const FORECAST_CLASSIFICATION_REASON = "Content type could not be classified, so no video-specific forecast.";
export const FORECAST_UNAVAILABLE_REASON = "The forecast could not be generated for this video. The rest of the review is unaffected.";

export function forecastIsInsufficient(prediction) {
  return String(prediction?.status || "").toLowerCase() === INSUFFICIENT_DATA_STATUS;
}

export function forecastIsUnavailable(predictionStatus) {
  return String(predictionStatus || "").toUpperCase() === UNAVAILABLE_STATUS.toUpperCase();
}

export function forecastUsesFallbackPool(prediction) {
  const own = String(prediction?.ownMatchTier || prediction?.own_match_tier || "").toLowerCase();
  const competitor = String(prediction?.competitorMatchTier || prediction?.competitor_match_tier || "").toLowerCase();
  return own === "fallback_pool" || competitor === "fallback_pool";
}

export function forecastReason(prediction) {
  if (forecastIsInsufficient(prediction)) {
    return prediction?.reason || "Not enough data to forecast: the real comparison pool is below the minimum sample.";
  }
  return null;
}

/**
 * The Performance Forecast card uses one existing LOCKED visual for all three
 * states. Insufficient data is locked even though the report itself is unlocked.
 * RUN 11 / F-08: "the stage raised" is a fourth state and gets its own reason, so
 * the card can never look like a forecast that is merely locked.
 */
export function forecastDisplayState({
  isLocked = false,
  classificationMissing = false,
  prediction = null,
  predictionStatus = null,
} = {}) {
  const insufficient = forecastIsInsufficient(prediction);
  const unavailable = forecastIsUnavailable(predictionStatus) && !prediction;
  const locked = Boolean(isLocked || classificationMissing || insufficient || unavailable);
  let reason = null;
  if (isLocked) reason = FORECAST_MUST_FIX_REASON;
  else if (classificationMissing) reason = FORECAST_CLASSIFICATION_REASON;
  else if (unavailable) reason = FORECAST_UNAVAILABLE_REASON;
  else if (insufficient) reason = forecastReason(prediction);
  return {
    locked,
    insufficient,
    unavailable,
    fallbackPool: forecastUsesFallbackPool(prediction),
    reason,
  };
}

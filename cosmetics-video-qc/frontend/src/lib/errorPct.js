// The ONE error_pct rule for the UI, mirroring backend/prediction/error_pct.py.
//
// error_pct = |actual - p50| / p50 * 100, rounded to 1 decimal, 0.0 when p50 <= 0.
// Both implementations are pinned against shared/error_pct_cases.json.

/** Round half away from zero to one decimal, matching Python's ROUND_HALF_UP. */
function round1(value) {
  const scaled = value * 10;
  const rounded = scaled >= 0 ? Math.floor(scaled + 0.5) : Math.ceil(scaled - 0.5);
  return rounded / 10;
}

function number(value) {
  if (value === null || value === undefined || typeof value === "boolean") return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

export function errorPct(actual, p50) {
  const actualValue = number(actual);
  const p50Value = number(p50);
  if (actualValue === null || p50Value === null || p50Value <= 0) return 0;
  return round1((Math.abs(actualValue - p50Value) / p50Value) * 100);
}

export function errorPctForCheckpoint(actual, p50, p25 = null, p75 = null) {
  if (number(p50) !== null) return errorPct(actual, p50);
  const low = number(p25);
  const high = number(p75);
  if (low === null || high === null) return 0;
  return errorPct(actual, (low + high) / 2);
}

export function withinPredictedRange(actual, p25, p75) {
  const actualValue = number(actual);
  const low = number(p25);
  const high = number(p75);
  if (actualValue === null || low === null || high === null) return null;
  return low <= actualValue && actualValue <= high;
}

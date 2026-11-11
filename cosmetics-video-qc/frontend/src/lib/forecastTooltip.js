/**
 * P20 — the Forecast/Actual bar tooltip text, kept pure so it is unit-tested without SVG.
 */

import { monthLabel } from "./socialKpi.js";

function exact(value) {
  return Number(value).toLocaleString("en-GB");
}

/**
 * `series` is "target" (Forecast) or "actual" (Actual).
 * Returns null when that bar has no value.
 */
export function forecastTooltip(entry = {}, series = "actual") {
  const isActual = series === "actual";
  const value = isActual ? entry.actual : entry.target;
  if (value === null || value === undefined || !Number.isFinite(Number(value))) return null;
  const target = entry.target;
  const targetKnown = target !== null && target !== undefined && Number.isFinite(Number(target));
  const difference = targetKnown ? Number(value) - Number(target) : null;
  const month = entry.month || "";
  const monthName = monthLabel(month) !== "--" ? monthLabel(month) : (entry.label || month);
  const label = isActual ? "Actual" : "Forecast";
  let diffText;
  if (!targetKnown) diffText = "no forecast";
  else if (difference === 0) diffText = isActual ? "matches forecast" : "the forecast";
  else diffText = `${difference > 0 ? "+" : ""}${exact(difference)} vs forecast`;
  return {
    month,
    monthLabel: monthName,
    series: label,
    value: Number(value),
    difference,
    text: `${monthName} · ${label} · ${exact(value)} · ${diffText}`,
  };
}

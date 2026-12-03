/**
 * P20 — the Forecast/Actual bar tooltip text, kept pure so it is unit-tested without SVG.
 */

import { formatCompact } from "./leaderboard.js";
import { monthLabel } from "./socialKpi.js";

function exact(value) {
  return Number(value).toLocaleString("en-GB");
}

function isKnown(value) {
  return value !== null && value !== undefined && value !== "" && Number.isFinite(Number(value));
}

function formatValueDisplay(value) {
  const compact = formatCompact(value);
  const full = exact(value);
  return compact === full ? full : `${compact} (${full})`;
}

function signedExact(value) {
  const prefix = value > 0 ? "+" : "";
  return `${prefix}${exact(value)}`;
}

function signedPct(value) {
  const prefix = value > 0 ? "+" : "";
  const formatted = Number.isInteger(value) ? String(value) : value.toFixed(1);
  return `${prefix}${formatted}%`;
}

/**
 * `series` is "target" (Forecast), "actual" (Actual), or "month" (either).
 * Returns null when that bar has no value.
 */
export function forecastTooltip(entry = {}, series = "actual", prevEntry = null) {
  const actualKnown = isKnown(entry.actual);
  const targetKnown = isKnown(entry.target);
  const actualNum = actualKnown ? Number(entry.actual) : null;
  const targetNum = targetKnown ? Number(entry.target) : null;

  let resolvedSeries = series;
  if (series === "month") {
    resolvedSeries = actualKnown ? "actual" : targetKnown ? "target" : null;
    if (!resolvedSeries) return null;
  }

  const isActual = resolvedSeries === "actual";
  const value = isActual ? actualNum : targetNum;
  if (value === null) return null;

  const difference = targetKnown ? value - targetNum : null;
  const month = entry.month || "";
  const monthName = monthLabel(month) !== "--" ? monthLabel(month) : (entry.label || month);
  const label = isActual ? "Actual" : "Forecast";
  let diffText;
  if (!targetKnown) diffText = "no forecast";
  else if (difference === 0) diffText = isActual ? "matches forecast" : "the forecast";
  else diffText = `${difference > 0 ? "+" : ""}${exact(difference)} vs forecast`;

  const achievedPct = actualKnown && targetKnown && targetNum > 0
    ? Math.round((actualNum / targetNum) * 100)
    : null;
  const diff = actualKnown && targetKnown ? actualNum - targetNum : null;

  const prevActualKnown = prevEntry ? isKnown(prevEntry.actual) : false;
  const prevActualNum = prevActualKnown ? Number(prevEntry.actual) : null;
  const prevDiff = actualKnown && prevActualKnown ? actualNum - prevActualNum : null;
  const prevPct = actualKnown && prevActualKnown && prevActualNum > 0
    ? Math.round(((actualNum - prevActualNum) / prevActualNum) * 1000) / 10
    : null;

  const rows = [
    {
      key: "actual",
      label: "Actual",
      value: actualNum,
      compact: actualKnown ? formatCompact(actualNum) : "--",
      exact: actualKnown ? exact(actualNum) : "--",
      display: actualKnown ? formatValueDisplay(actualNum) : "--",
    },
    {
      key: "target",
      label: "Forecast",
      value: targetNum,
      compact: targetKnown ? formatCompact(targetNum) : "--",
      exact: targetKnown ? exact(targetNum) : "--",
      display: targetKnown ? formatValueDisplay(targetNum) : "--",
    },
  ];

  const summaryParts = [
    `${monthName}`,
    `Actual ${rows[0].display}`,
    `Forecast ${rows[1].display}`,
  ];
  if (targetKnown && achievedPct !== null && diff !== null) {
    const gap = diff === 0 ? "matches forecast" : `${signedExact(diff)} vs forecast`;
    summaryParts.push(`${achievedPct}% of forecast, ${gap}`);
  } else if (!targetKnown) {
    summaryParts.push("No forecast set");
  }
  if (prevDiff !== null) {
    summaryParts.push(
      `vs previous month ${signedExact(prevDiff)}${prevPct !== null ? ` (${signedPct(prevPct)})` : ""}`,
    );
  }

  return {
    month,
    monthLabel: monthName,
    series: label,
    value,
    difference,
    text: `${monthName} · ${label} · ${exact(value)} · ${diffText}`,
    rows,
    hasForecast: targetKnown,
    achievedPct,
    diff,
    prevDiff,
    prevPct,
    summaryText: summaryParts.join(". "),
  };
}

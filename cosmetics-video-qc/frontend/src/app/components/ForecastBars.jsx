"use client";

import { useState } from "react";

import { formatCompact } from "@/lib/leaderboard";
import { forecastTooltip } from "@/lib/forecastTooltip";

/**
 * P20 — the deck-style "Forecast vs Actual" bar chart, drawn as inline SVG.
 *
 * Two bars per month: the typed target (muted) and the scraped actual (pink, with its
 * % achieved). A month without an actual draws no actual bar and says "--" instead of
 * plotting a zero, which would look like real measurement.
 *
 * P20: hovering, focusing (keyboard) or tapping a bar opens a tooltip with the month,
 * the series, the exact value and the difference from the forecast. The legend is HTML
 * above the chart, so it is neither tiny nor overlapping.
 */
export default function ForecastBars({ entries = [], width = 520, height = 150, label = "Follows" }) {
  const [active, setActive] = useState(null);

  if (!entries.length) {
    return (
      <p data-testid="forecast-empty" style={{ fontSize: "11px", color: "var(--text-muted)", padding: "16px 0" }}>
        No target or month-end reading yet. Add a target below, or wait for a scan.
      </p>
    );
  }
  const pad = 26;
  const slot = (width - pad * 2) / entries.length;
  const barWidth = Math.min(26, slot / 3);
  const max = Math.max(1, ...entries.flatMap((entry) => [entry.target ?? 0, entry.actual ?? 0]));
  const y = (value) => height - pad - (value / max) * (height - pad - 14);

  const show = (entry, series) => {
    const tooltip = forecastTooltip(entry, series);
    if (tooltip) setActive(tooltip);
  };
  const barEvents = (entry, series) => ({
    tabIndex: 0,
    role: "img",
    "aria-label": forecastTooltip(entry, series)?.text || "",
    onMouseEnter: () => show(entry, series),
    onFocus: () => show(entry, series),
    onMouseLeave: () => setActive(null),
    onBlur: () => setActive(null),
    onClick: () => show(entry, series),
    style: { cursor: "pointer", outline: "none" },
  });

  return (
    <div style={{ position: "relative" }}>
      <div style={{ display: "flex", justifyContent: "flex-end", gap: "14px", alignItems: "center", marginBottom: "2px" }}>
        <span style={{ display: "inline-flex", alignItems: "center", gap: "5px", fontSize: "11px", color: "var(--text-muted)" }}>
          <span style={{ width: "10px", height: "10px", borderRadius: "2px", background: "rgba(148,163,184,0.45)", display: "inline-block" }} />
          Forecast
        </span>
        <span style={{ display: "inline-flex", alignItems: "center", gap: "5px", fontSize: "11px", color: "var(--text-muted)" }}>
          <span style={{ width: "10px", height: "10px", borderRadius: "2px", background: "rgba(244,63,94,0.85)", display: "inline-block" }} />
          Actual
        </span>
      </div>
      {active && (
        <div
          data-testid="forecast-tooltip"
          role="status"
          style={{
            position: "absolute", top: "20px", left: "8px", zIndex: 2,
            padding: "6px 9px", borderRadius: "7px", fontSize: "11px", lineHeight: 1.35,
            background: "rgba(9,9,11,0.96)", color: "#fff", border: "1px solid var(--border-subtle)",
            boxShadow: "0 6px 18px rgba(0,0,0,0.35)", pointerEvents: "none", maxWidth: "260px",
          }}
        >
          <strong style={{ display: "block", color: active.series === "Actual" ? "#fda4af" : "#cbd5e1" }}>
            {active.monthLabel} · {active.series}
          </strong>
          <span data-testid="forecast-tooltip-value">{active.value.toLocaleString("en-GB")}</span>
          {" · "}
          <span data-testid="forecast-tooltip-diff">
            {active.difference === null
              ? "no forecast"
              : active.difference === 0
                ? (active.series === "Actual" ? "matches forecast" : "the forecast")
                : `${active.difference > 0 ? "+" : ""}${active.difference.toLocaleString("en-GB")} vs forecast`}
          </span>
        </div>
      )}
      <svg viewBox={`0 0 ${width} ${height}`} width="100%" role="img" aria-label={`${label} forecast versus actual`} data-testid="forecast-bars">
        <line x1={pad} y1={height - pad} x2={width - pad} y2={height - pad} stroke="rgba(148,163,184,0.3)" />
        {entries.map((entry, index) => {
          const center = pad + slot * index + slot / 2;
          return (
            <g key={entry.month}>
              {entry.target !== null && entry.target !== undefined && (
                <>
                  <rect
                    {...barEvents(entry, "target")}
                    data-testid="forecast-bar-target"
                    data-month={entry.month}
                    x={center - barWidth - 3} y={y(entry.target)} width={barWidth} height={height - pad - y(entry.target)} rx="3" fill="rgba(148,163,184,0.45)"
                  />
                  <text x={center - barWidth / 2 - 3} y={y(entry.target) - 4} fontSize="8" textAnchor="middle" fill="var(--text-muted)">{formatCompact(entry.target)}</text>
                </>
              )}
              {entry.actual !== null && entry.actual !== undefined && (
                <>
                  <rect
                    {...barEvents(entry, "actual")}
                    data-testid="forecast-bar-actual"
                    data-month={entry.month}
                    x={center + 3} y={y(entry.actual)} width={barWidth} height={height - pad - y(entry.actual)} rx="3" fill="rgba(244,63,94,0.85)"
                  />
                  <text x={center + barWidth / 2 + 3} y={y(entry.actual) - 4} fontSize="8" textAnchor="middle" fill="#fda4af">{formatCompact(entry.actual)}</text>
                </>
              )}
              <text x={center} y={height - pad + 12} fontSize="9" textAnchor="middle" fill="var(--text-muted)">
                {entry.label || entry.month}
              </text>
              <text x={center} y={height - 4} fontSize="8" textAnchor="middle" fill="var(--text-secondary)">
                {entry.achieved === null || entry.achieved === undefined ? "--" : `${Math.round(entry.achieved * 100)}%`}
              </text>
            </g>
          );
        })}
      </svg>
    </div>
  );
}

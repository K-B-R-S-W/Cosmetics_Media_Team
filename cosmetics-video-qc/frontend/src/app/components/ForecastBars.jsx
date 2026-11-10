"use client";

import { formatCompact } from "@/lib/leaderboard";

/**
 * P14 — the deck-style "Forecast vs Actual" bar chart, drawn as inline SVG.
 *
 * Two bars per month: the typed target (muted) and the scraped actual (pink, with its
 * % achieved). A month without an actual draws no actual bar and says "--" instead of
 * plotting a zero, which would look like real measurement.
 */
export default function ForecastBars({ entries = [], width = 520, height = 150, label = "Follows" }) {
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

  return (
    <svg viewBox={`0 0 ${width} ${height}`} width="100%" role="img" aria-label={`${label} forecast versus actual`} data-testid="forecast-bars">
      <line x1={pad} y1={height - pad} x2={width - pad} y2={height - pad} stroke="rgba(148,163,184,0.3)" />
      {entries.map((entry, index) => {
        const center = pad + slot * index + slot / 2;
        return (
          <g key={entry.month}>
            {entry.target !== null && entry.target !== undefined && (
              <>
                <rect x={center - barWidth - 3} y={y(entry.target)} width={barWidth} height={height - pad - y(entry.target)} rx="3" fill="rgba(148,163,184,0.45)" />
                <text x={center - barWidth / 2 - 3} y={y(entry.target) - 4} fontSize="8" textAnchor="middle" fill="var(--text-muted)">{formatCompact(entry.target)}</text>
              </>
            )}
            {entry.actual !== null && entry.actual !== undefined && (
              <>
                <rect x={center + 3} y={y(entry.actual)} width={barWidth} height={height - pad - y(entry.actual)} rx="3" fill="rgba(244,63,94,0.85)" />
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
      <g>
        <rect x={width - 108} y={2} width={8} height={8} fill="rgba(148,163,184,0.45)" />
        <text x={width - 96} y={9} fontSize="8" fill="var(--text-muted)">Forecast</text>
        <rect x={width - 52} y={2} width={8} height={8} fill="rgba(244,63,94,0.85)" />
        <text x={width - 40} y={9} fontSize="8" fill="var(--text-muted)">Actual</text>
      </g>
    </svg>
  );
}

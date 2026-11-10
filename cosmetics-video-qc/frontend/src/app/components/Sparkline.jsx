"use client";

/**
 * P13 — an inline SVG sparkline (no chart library).
 *
 * `points` are counts in time order; nulls are skipped and the line simply connects the
 * known readings, so a missing value never draws a fake dip to zero. With fewer than two
 * known readings it renders a flat muted placeholder instead of a misleading line.
 */
export default function Sparkline({
  points = [],
  width = 96,
  height = 26,
  color = "#22d3ee",
  strokeWidth = 1.6,
  label,
}) {
  const known = points
    .map((value, index) => ({ value: Number(value), index }))
    .filter((entry) => Number.isFinite(entry.value) && entry.value >= 0);
  const total = Math.max(1, points.length - 1);

  if (known.length < 2) {
    return (
      <svg width={width} height={height} role="img" aria-label={label || "Not enough readings for a sparkline"} data-testid="sparkline-empty">
        <line x1="1" y1={height / 2} x2={width - 1} y2={height / 2} stroke="rgba(148,163,184,0.35)" strokeDasharray="3 3" />
      </svg>
    );
  }

  const values = known.map((entry) => entry.value);
  const min = Math.min(...values);
  const max = Math.max(...values);
  const span = max - min || 1;
  const pad = 3;
  const x = (index) => pad + (index / total) * (width - pad * 2);
  const y = (value) => height - pad - ((value - min) / span) * (height - pad * 2);
  const path = known.map((entry, position) => `${position === 0 ? "M" : "L"}${x(entry.index).toFixed(1)},${y(entry.value).toFixed(1)}`).join(" ");
  const area = `${path} L${x(known[known.length - 1].index).toFixed(1)},${height - pad} L${x(known[0].index).toFixed(1)},${height - pad} Z`;

  return (
    <svg width={width} height={height} role="img" aria-label={label || `Sparkline from ${min} to ${max}`} data-testid="sparkline">
      <path d={area} fill={color} opacity="0.12" />
      <path d={path} fill="none" stroke={color} strokeWidth={strokeWidth} strokeLinecap="round" strokeLinejoin="round" />
      <circle cx={x(known[known.length - 1].index)} cy={y(known[known.length - 1].value)} r="2" fill={color} />
    </svg>
  );
}

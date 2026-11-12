"use client";

import { sparklineGeometry } from "@/lib/sparklineScale";

/**
 * P13/V4 — an inline SVG sparkline (no chart library).
 *
 * `points` are counts in time order; nulls are skipped and the line simply connects the
 * known readings, so a missing value never draws a fake dip to zero. With fewer than two
 * known readings it renders a flat muted placeholder instead of a misleading line.
 *
 * `scale` is optional. Without it every series keeps its own min/max (the original
 * behaviour). `{ mode: "growth", max }` draws growth % from the first reading on a shared
 * log-compressed axis, so a small mover looks flatter than a large one.
 */
export default function Sparkline({
  points = [],
  width = 96,
  height = 26,
  color = "#22d3ee",
  strokeWidth = 1.6,
  label,
  scale,
}) {
  const geometry = sparklineGeometry(points, { scale, width, height });

  if (geometry.empty) {
    return (
      <svg width={width} height={height} role="img" aria-label={label || "Not enough readings for a sparkline"} data-testid="sparkline-empty">
        <line x1="1" y1={height / 2} x2={width - 1} y2={height / 2} stroke="rgba(148,163,184,0.35)" strokeDasharray="3 3" />
      </svg>
    );
  }

  const { path, area, end, min, max } = geometry;

  return (
    <svg width={width} height={height} role="img" aria-label={label || `Sparkline from ${min} to ${max}`} data-testid="sparkline">
      <path d={area} fill={color} opacity="0.12" />
      <path d={path} fill="none" stroke={color} strokeWidth={strokeWidth} strokeLinecap="round" strokeLinejoin="round" />
      <circle cx={end.x} cy={end.y} r="2" fill={color} />
    </svg>
  );
}

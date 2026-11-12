/**
 * V4 G4 — shared growth scale for the Post Growth sparklines.
 *
 * The old sparkline normalised every line to its own min/max, so any series with two
 * readings drew the same diagonal. In `growth` mode the vertical axis is the percent
 * growth from the first reading, compressed with log1p, and the caller can pass a
 * maximum shared by every mover in the list. A zero or missing first reading maps to
 * 0 growth instead of NaN.
 *
 * `series` mode (no `scale` prop) keeps the original per-series min/max behaviour, so
 * every other Sparkline caller is unchanged.
 */

export const GROWTH_SCALE = "growth";

/** Percent growth of `value` from `first`, or 0 when the baseline is unusable. */
export function growthPercent(value, first) {
  if (!Number.isFinite(value) || !Number.isFinite(first) || first <= 0) return 0;
  return ((value - first) / first) * 100;
}

/** log1p compression of non-negative growth; a decline is pinned to the baseline. */
export function compressedGrowth(value, first) {
  return Math.log1p(Math.max(0, growthPercent(value, first)));
}

function knownPoints(points) {
  return (points || [])
    .map((value, index) => ({
      value: value === null || value === undefined ? Number.NaN : Number(value),
      index,
    }))
    .filter((entry) => Number.isFinite(entry.value) && entry.value >= 0);
}

/** The largest compressed growth across the movers shown in one list. */
export function sharedGrowthMax(seriesList = []) {
  let maximum = 0;
  let saw = false;
  for (const points of seriesList || []) {
    const known = knownPoints(points);
    if (known.length < 2) continue;
    const first = known[0].value;
    if (!(first > 0)) continue;
    for (const entry of known) {
      const value = compressedGrowth(entry.value, first);
      if (value > maximum) maximum = value;
      saw = true;
    }
  }
  return saw ? maximum : 0;
}

/**
 * SVG geometry for one sparkline. Returns plottable points plus the path/area strings
 * and the end dot. `empty` is true for fewer than two known readings.
 */
export function sparklineGeometry(points = [], {
  scale,
  width = 96,
  height = 26,
  pad = 3,
} = {}) {
  const known = knownPoints(points);
  if (known.length < 2) return { known, empty: true, width, height, pad };

  const mode = typeof scale === "string" ? scale : scale?.mode;
  const values = known.map((entry) => entry.value);
  let min = 0;
  let max = 1;
  let transformed;

  if (mode === GROWTH_SCALE) {
    const first = known[0].value;
    transformed = known.map((entry) => compressedGrowth(entry.value, first));
    min = 0;
    const shared = Number(scale?.max);
    max = Number.isFinite(shared) && shared > 0 ? shared : Math.max(0, ...transformed);
  } else {
    transformed = values;
    min = Math.min(...values);
    max = Math.max(...values);
  }

  const total = Math.max(1, (points || []).length - 1);
  const span = max - min || 1;
  const xFor = (index) => pad + (index / total) * (width - pad * 2);
  const clamp = (value) => Math.max(pad, Math.min(height - pad, value));
  const yFor = (value) => clamp(height - pad - ((value - min) / span) * (height - pad * 2));

  const plotted = known.map((entry, position) => ({
    index: entry.index,
    value: entry.value,
    x: xFor(entry.index),
    y: yFor(transformed[position]),
  }));
  const path = plotted
    .map((point, position) => `${position === 0 ? "M" : "L"}${point.x.toFixed(1)},${point.y.toFixed(1)}`)
    .join(" ");
  const baseline = height - pad;
  const end = plotted[plotted.length - 1];
  const area = `${path} L${end.x.toFixed(1)},${baseline} L${plotted[0].x.toFixed(1)},${baseline} Z`;

  return {
    known,
    empty: false,
    mode: mode || "series",
    min,
    max,
    points: plotted,
    path,
    area,
    end,
  };
}

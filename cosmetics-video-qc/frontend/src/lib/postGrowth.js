/**
 * P13 — growth between metric snapshots.
 *
 * A post's counters used to be frozen at first capture, so "100 likes -> 1,000,000" could
 * never be shown. This turns the snapshot list into the numbers a card needs:
 *
 *   * absolute and percentage change from the FIRST reading to the LATEST;
 *   * change per day, over the real elapsed time;
 *   * the value at the 24h / 72h / 7d / 30d checkpoints, taken from the NEAREST snapshot
 *     inside a tolerance (24h ±6h, 72h ±12h, 7d ±1d, 30d ±3d), else "not captured";
 *   * honest negatives (a deleted comment is real), never a 0 for an unknown count.
 *
 * Pure: no I/O, and it never mutates a snapshot.
 */

/** Tolerance around each checkpoint, in milliseconds. */
export const CHECKPOINTS = [
  { key: "24h", label: "24h", ms: 24 * 3600 * 1000, tolerance: 6 * 3600 * 1000 },
  { key: "72h", label: "72h", ms: 72 * 3600 * 1000, tolerance: 12 * 3600 * 1000 },
  { key: "7d", label: "7d", ms: 7 * 24 * 3600 * 1000, tolerance: 24 * 3600 * 1000 },
  { key: "30d", label: "30d", ms: 30 * 24 * 3600 * 1000, tolerance: 3 * 24 * 3600 * 1000 },
];

/** Metrics that can grow, in the order a card reads them. */
export const GROWTH_METRICS = ["views", "likes", "comments", "shares", "saves"];

const NOT_CAPTURED = "not captured";

/** A snapshot time as epoch ms, or null when it is missing/invalid. */
export function snapshotTime(snapshot) {
  const raw = snapshot?.captured_at ?? snapshot?.capturedAt;
  if (!raw) return null;
  const time = new Date(raw).getTime();
  return Number.isNaN(time) ? null : time;
}

/** A count as a number, or null. A missing/short value is never read as 0. */
export function knownNumber(value) {
  if (value === null || value === undefined || value === "" || typeof value === "boolean") return null;
  const number = Number(value);
  if (!Number.isFinite(number) || number < 0) return null;
  return number;
}

/**
 * Normalise the API list: only snapshots with a real time, oldest first, and counts
 * coerced to numbers or null. Duplicates at the same instant keep the LAST one (a newer
 * write for the same capture).
 */
export function orderSnapshots(snapshots = []) {
  const rows = (snapshots || [])
    .map((snapshot) => ({ ...snapshot, _time: snapshotTime(snapshot) }))
    .filter((snapshot) => snapshot._time !== null)
    .sort((a, b) => a._time - b._time);
  // Same instant = the same capture written twice: keep the later row in the input.
  const byTime = new Map();
  for (const snapshot of rows) byTime.set(snapshot._time, snapshot);
  return [...byTime.values()].sort((a, b) => a._time - b._time);
}

/** The first and last snapshot, and whether there are enough to measure anything. */
export function snapshotRange(snapshots = []) {
  const ordered = orderSnapshots(snapshots);
  if (ordered.length === 0) return { ordered, first: null, latest: null, count: 0, needsTwoSnapshots: true };
  return {
    ordered,
    first: ordered[0],
    latest: ordered[ordered.length - 1],
    count: ordered.length,
    needsTwoSnapshots: ordered.length < 2,
  };
}

/**
 * P15 — which snapshots may be compared with the latest one.
 *
 * A reading is only comparable when it came from the SAME actor (it is the same counter,
 * measured the same way) and was not a rounded/compact value. Walking back from the latest
 * snapshot, the comparable run stops at the first reading that breaks either rule; the
 * date of that reading is the RE-BASELINE boundary, and growth is reported from the first
 * comparable snapshot after it. Nothing is compared ACROSS the boundary.
 */
export function comparableWindow(snapshots = [], metric = null) {
  const ordered = orderSnapshots(snapshots);
  if (ordered.length === 0) return { ordered, start: null, latest: null, rebaselinedOn: null, approx: false, needsSecond: true };
  const latest = ordered[ordered.length - 1];
  const latestActor = latest.source_actor ?? null;
  let startIndex = ordered.length - 1;
  let rebaselinedOn = null;
  for (let index = ordered.length - 2; index >= 0; index -= 1) {
    const candidate = ordered[index];
    const sameActor = (candidate.source_actor ?? null) === latestActor;
    const rounded = metric ? String(candidate.precision?.[metric] || "") === "compact_rounded" : false;
    if (!sameActor || rounded) {
      // This reading is the boundary: it is not comparable, and neither is anything behind it.
      rebaselinedOn = candidate.captured_at ?? candidate.capturedAt ?? null;
      break;
    }
    startIndex = index;
  }
  const start = ordered[startIndex];
  const approx = Boolean(
    String(start.precision?.[metric] || "") === "compact_rounded"
    || String(latest.precision?.[metric] || "") === "compact_rounded",
  );
  return {
    ordered,
    start,
    latest,
    // A boundary exists only when there was something on the other side of it.
    rebaselinedOn,
    approx,
    needsSecond: startIndex === ordered.length - 1,
    comparable: ordered.slice(startIndex),
  };
}
/**
 * Absolute and percentage change of one metric between the first and the latest snapshot.
 *
 * A missing reading at either end means there is nothing to compare (null), and elapsed
 * days of 0 means there is no "per day" rate (null) rather than Infinity.
 */
export function growthFor(metric, snapshots = []) {
  // P15: only readings from the same actor, past any rounded re-baseline, are compared.
  const window = comparableWindow(snapshots, metric);
  const { start, latest, rebaselinedOn, approx } = window;
  if (!start || !latest || window.needsSecond) {
    return {
      metric, from: null, to: null, absolute: null, percent: null, perDay: null, days: null,
      needsTwoSnapshots: true, firstAt: null, latestAt: null,
      rebaselinedOn, approx, sourceActor: latest?.source_actor ?? null,
    };
  }
  const from = knownNumber(start[metric]);
  const to = knownNumber(latest[metric]);
  const days = Math.max(0, (latest._time - start._time) / (24 * 3600 * 1000));
  const comparable = from !== null && to !== null;
  const absolute = comparable ? to - from : null;
  // A percentage change from zero has no finite meaning: keep it null, show the absolute.
  const percent = comparable && from > 0 ? (to - from) / from : null;
  const perDay = comparable && days > 0 ? (to - from) / days : null;
  return {
    metric,
    from,
    to,
    absolute,
    percent,
    perDay,
    days,
    needsTwoSnapshots: false,
    firstAt: start.captured_at ?? start.capturedAt ?? null,
    latestAt: latest.captured_at ?? latest.capturedAt ?? null,
    // P15: the UI prints "approx." for these and the date growth restarted on.
    approx,
    rebaselinedOn,
    sourceActor: latest.source_actor ?? null,
  };
}

/** The nearest snapshot to a checkpoint offset, inside its tolerance, else null. */
export function snapshotAtCheckpoint(snapshots = [], checkpointKey = "24h", metric = "likes") {
  const checkpoint = CHECKPOINTS.find((entry) => entry.key === checkpointKey);
  const { ordered, first } = snapshotRange(snapshots);
  if (!checkpoint || !first) return { checkpoint: checkpointKey, value: null, at: null, status: NOT_CAPTURED };
  const target = first._time + checkpoint.ms;
  let best = null;
  let bestDistance = Infinity;
  for (const snapshot of ordered) {
    const distance = Math.abs(snapshot._time - target);
    if (distance <= checkpoint.tolerance && distance < bestDistance) {
      best = snapshot;
      bestDistance = distance;
    }
  }
  if (!best) return { checkpoint: checkpointKey, value: null, at: null, status: NOT_CAPTURED };
  const value = knownNumber(best[metric]);
  return {
    checkpoint: checkpointKey,
    value,
    at: best.captured_at ?? best.capturedAt ?? null,
    // The snapshot exists but did not report this metric: that is unknown, not 0.
    status: value === null ? "unknown" : "captured",
  };
}

/**
 * Everything a card needs: the per-metric change plus one summary (the metric with the
 * largest absolute change, so a post that gained likes shows likes and not views).
 */
export function postGrowth(snapshots = [], metrics = GROWTH_METRICS) {
  const { count, needsTwoSnapshots, first, latest } = snapshotRange(snapshots);
  const perMetric = metrics.map((metric) => growthFor(metric, snapshots));
  const changed = perMetric
    .filter((entry) => entry.absolute !== null && entry.absolute !== 0)
    .sort((a, b) => Math.abs(b.absolute) - Math.abs(a.absolute));
  return {
    count,
    needsTwoSnapshots,
    firstAt: first?.captured_at ?? null,
    latestAt: latest?.captured_at ?? null,
    needs: needsTwoSnapshots,
    metrics: perMetric,
    summary: changed[0] || perMetric.find((entry) => entry.absolute !== null) || perMetric[0] || null,
  };
}

/** "1,000,000" — the same thousands grouping the feed uses. */
export function formatGrowthCount(value) {
  const number = knownNumber(value);
  if (number === null) return "--";
  return number.toLocaleString("en-US");
}

/** A signed change as a number, or null: a delta may legitimately be negative. */
function signedNumber(value) {
  if (value === null || value === undefined || value === "" || typeof value === "boolean") return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

/** "+999,900" / "-12" / "--" for an absolute change (null stays unknown, not +0). */
export function formatDelta(value) {
  const number = signedNumber(value);
  if (number === null) return "--";
  const rounded = Math.round(number);
  if (rounded === 0) return "0";
  return `${rounded > 0 ? "+" : "-"}${Math.abs(rounded).toLocaleString("en-US")}`;
}

/** "+9999.0%" / "-3.5%" / "--" (no minus sign glitch on a missing percentage). */
export function formatPercent(ratio) {
  if (ratio === null || ratio === undefined || !Number.isFinite(ratio)) return "--";
  const percent = ratio * 100;
  const rounded = Math.abs(percent) >= 1000 ? Math.round(percent) : Math.round(percent * 10) / 10;
  if (rounded === 0) return "0%";
  return `${rounded > 0 ? "+" : ""}${rounded.toLocaleString("en-US", { maximumFractionDigits: 1 })}%`;
}

/** Top movers over a window: every post's absolute change for one metric, biggest first. */
export function topMovers(posts = [], { metric = "likes", windowDays = 7 } = {}) {
  const days = Number(windowDays);
  const limit = Number.isFinite(days) && days > 0 ? days : 7;
  const cutoff = limit * 24 * 3600 * 1000;
  return (posts || [])
    .map((post) => {
      const ordered = orderSnapshots(post.snapshots || post.history || []);
      if (ordered.length < 2) return null;
      const latest = ordered[ordered.length - 1];
      // The baseline of the window: the newest snapshot at or before latest - window.
      const target = latest._time - cutoff;
      let base = null;
      for (const snapshot of ordered) {
        if (snapshot._time <= target) base = snapshot;
      }
      if (!base) base = ordered[0];
      const from = knownNumber(base[metric]);
      const to = knownNumber(latest[metric]);
      if (from === null || to === null) return null;
      return {
        postId: post.postId ?? post.id ?? null,
        competitor: post.competitor ?? post.competitor_name ?? null,
        platform: post.platform ?? null,
        thumbnailUrl: post.thumbnailUrl ?? null,
        // P-IMG: the client needs both URLs to fall back cache -> live.
        cachedThumbnailUrl: post.cachedThumbnailUrl ?? null,
        liveThumbnailUrl: post.liveThumbnailUrl ?? null,
        postUrl: post.postUrl ?? null,
        metric,
        from,
        to,
        absolute: to - from,
        percent: from > 0 ? (to - from) / from : null,
        fromAt: base.captured_at ?? null,
        toAt: latest.captured_at ?? null,
        sparkline: ordered.map((snapshot) => knownNumber(snapshot[metric])),
      };
    })
    .filter((entry) => entry !== null)
    .sort((a, b) => b.absolute - a.absolute);
}

export const POST_GROWTH_NOT_CAPTURED = NOT_CAPTURED;

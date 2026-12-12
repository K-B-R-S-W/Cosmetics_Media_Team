/**
 * P9 STEP 1 — which ads the Ad Intelligence view shows.
 *
 * A capture only ever holds the ads of ONE source (Meta Ad Library, TikTok top ads,
 * TikTok Spark, Google Transparency Center), but every source writes its own capture for
 * the same competitor name. Comparing captures across the whole competitor let the last
 * source that ran hide the others (a newer TikTok run hid every Meta ad of Janet).
 *
 * The rule is therefore per (competitor, source): an ad is visible when it belongs to the
 * NEWEST capture of its own source for that competitor. A competitor, or a source, with no
 * snapshot rows at all (Google today, older data) shows every ad it has.
 *
 * Sources are keyed by `platform:source`, so `tiktok_creative_center` and `tiktok_spark`
 * each keep their own latest set while both still count as TikTok.
 */

/** The per-competitor-per-source bucket an ad belongs to. */
export function sourceKey(row = {}) {
  // Untagged rows from before P7 fall back to the platform alone.
  return `${String(row.platform || "").toLowerCase()}:${String(row.source || "").toLowerCase()}`;
}

export function groupKey(row = {}) {
  return `${String(row.competitor_name || "")}::${sourceKey(row)}`;
}

/**
 * @param {Array} rows       `competitor_ads` rows (only `id`, `platform`, `source`,
 *                           `competitor_name`, `last_returned_capture_id` are read)
 * @param {Array} snapshots  `competitor_ad_snapshots` rows (`ad_id`, `capture_id`,
 *                           `captured_at`, `ads_per_competitor`)
 * @returns {{ visible: Array, visibleIds: Set<string>, excluded: Array,
 *             captureByAd: Map, latestByGroup: Map }}
 */
export function latestCaptureBySource(rows = [], snapshots = []) {
  const rowById = new Map(rows.map((row) => [String(row.id), row]));
  const newest = new Map(); // group -> { captureId, capturedAt, adsPerCompetitor }
  const capturesByAd = new Map(); // ad id -> Set of capture ids (any source)

  for (const snapshot of snapshots || []) {
    const row = rowById.get(String(snapshot.ad_id));
    if (!row) continue;
    const group = groupKey(row);
    const capturedAt = String(snapshot.captured_at || "");
    const current = newest.get(group);
    if (!current || capturedAt > current.capturedAt) {
      newest.set(group, {
        captureId: snapshot.capture_id,
        capturedAt,
        adsPerCompetitor: snapshot.ads_per_competitor ?? null,
      });
    }
    if (!capturesByAd.has(String(snapshot.ad_id))) capturesByAd.set(String(snapshot.ad_id), new Set());
    capturesByAd.get(String(snapshot.ad_id)).add(snapshot.capture_id);
  }

  const visible = [];
  // Stored ads that the newest capture of their source did not return (or, for rows
  // captured before `last_returned_capture_id` existed, did not snapshot). They are not
  // hidden: the page lists them in Historical with the reason in `historicalReason`.
  const excluded = [];
  const historicalReason = new Map(); // ad id -> "not_returned" | "older_scan"
  const visibleIds = new Set();
  const captureByAd = new Map();
  const latestByGroup = new Map();
  for (const row of rows) {
    const group = groupKey(row);
    const entry = newest.get(group);
    if (!entry) {
      // No snapshot history for this competitor+source: nothing is known, nothing hidden.
      visible.push(row);
      visibleIds.add(String(row.id));
      continue;
    }
    latestByGroup.set(group, entry);
    const captures = capturesByAd.get(String(row.id)) || new Set();
    const returnedBy = row.last_returned_capture_id ? String(row.last_returned_capture_id) : null;
    if (captures.has(entry.captureId) || returnedBy === String(entry.captureId)) {
      // In the newest capture's snapshot set, or returned by it (still running even when
      // it was outside the newest N and so has no snapshot).
      visible.push(row);
      visibleIds.add(String(row.id));
      captureByAd.set(String(row.id), entry);
    } else {
      excluded.push(row);
      // A row with a returned marker that is not the newest capture was left out of the
      // newest actor response: the actor no longer lists it. Older rows carry no marker,
      // so all that is known is that they belong to an earlier scan.
      historicalReason.set(String(row.id), returnedBy ? "not_returned" : "older_scan");
    }
  }
  return { visible, visibleIds, excluded, historicalReason, captureByAd, latestByGroup };
}

/**
 * The per-source row budget (P9 STEP 1).
 *
 * The old rule took the newest 300 rows over ALL sources, so one busy source could push
 * another source's whole latest capture out of the page before it was even judged. The cap
 * is now per (competitor, source): each keeps its newest `limit` rows, and `source` groups
 * get their own newest `limit` too. Nothing is dropped inside a group unless that single
 * source alone is over the cap.
 */
export function applyPerSourceLimit(rows = [], limit = 300) {
  const perGroup = new Map();
  for (const row of rows) {
    const key = groupKey(row);
    const list = perGroup.get(key) || [];
    list.push(row);
    perGroup.set(key, list);
  }
  const kept = [];
  let dropped = 0;
  for (const list of perGroup.values()) {
    const sorted = newestFirst(list);
    kept.push(...sorted.slice(0, limit));
    dropped += Math.max(0, sorted.length - limit);
  }
  return { rows: newestFirst(kept), dropped };
}

function newestFirst(rows) {
  return [...rows].sort((a, b) => {
    const left = String(a.last_seen_at || a.captured_at || "");
    const right = String(b.last_seen_at || b.captured_at || "");
    if (left !== right) return right.localeCompare(left);
    return String(b.id || "").localeCompare(String(a.id || ""));
  });
}

/** "Meta 4 · TikTok 3 · Google 2" — the fixed source order the slider uses. */
export const SOURCE_ORDER = ["meta", "tiktok", "google"];

export function platformRank(platform) {
  const index = SOURCE_ORDER.indexOf(String(platform || "").toLowerCase());
  return index === -1 ? SOURCE_ORDER.length : index;
}

export function perSourceCounts(ads = []) {
  const counts = new Map();
  for (const ad of ads) {
    const platform = String(ad?.platform || "").toLowerCase();
    counts.set(platform, (counts.get(platform) || 0) + 1);
  }
  return [...counts.entries()]
    .sort((a, b) => platformRank(a[0]) - platformRank(b[0]))
    .map(([platform, count]) => ({ platform, count }));
}

const SOURCE_LABELS = { meta: "Meta", tiktok: "TikTok", google: "Google" };

export function perSourceCountLabel(ads = []) {
  return perSourceCounts(ads)
    .map(({ platform, count }) => `${SOURCE_LABELS[platform] || platform} ${count}`)
    .join(" · ");
}

/** A stable test id for a competitor name ("Spa Ceylon" -> "spa-ceylon"). */
export function slugifyCompetitor(name = "") {
  return String(name)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "") || "unknown";
}

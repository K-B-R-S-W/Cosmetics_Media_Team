/**
 * Latest Music, client-safe helpers (no server imports).
 *
 * View-only: a song is a YouTube video the team plays in an embed and copies the name of.
 * Nothing here downloads or extracts audio.
 */
import {
  MUSIC_SOURCE_CHART,
  MUSIC_SOURCE_REELS,
  MUSIC_STALE_HOURS,
  MUSIC_STATUS_SHORTLISTED,
} from "./constants.js";

const HOUR_MS = 3_600_000;

function toNumber(value) {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

/** "Song - Artist", the text the Copy button puts on the clipboard. */
export function songLabel(row) {
  const song = String(row?.song || "").trim();
  const artist = String(row?.artist || "").trim();
  if (song && artist) return `${song} - ${artist}`;
  return song || artist || String(row?.title_raw || "").trim();
}

export function isShortlistedSong(row) {
  return String(row?.status || "") === MUSIC_STATUS_SHORTLISTED;
}

export function regionsOf(row) {
  return Array.isArray(row?.regions) ? row.regions : [];
}

/** The chart rank of a song in one region, or null when it is not on that chart. */
export function rankIn(row, region) {
  if (!regionsOf(row).includes(region)) return null;
  const rank = Number(row?.[`rank_${region}`]);
  return Number.isFinite(rank) && rank > 0 ? rank : null;
}

export function reelCount(row) {
  return toNumber(row?.reel_count);
}

/**
 * The songs one list shows, in order.
 *   chart: songs on the chosen region's chart, best rank first;
 *   reels: songs used by scanned reels, most-used first.
 */
export function buildMusicView(rows, { source = MUSIC_SOURCE_CHART, region = "lk" } = {}) {
  const list = Array.isArray(rows) ? rows : [];
  if (source === MUSIC_SOURCE_REELS) {
    return list
      .filter((row) => reelCount(row) > 0)
      .sort((a, b) => reelCount(b) - reelCount(a) || toNumber(b.view_count) - toNumber(a.view_count));
  }
  return list
    .filter((row) => rankIn(row, region) !== null)
    .sort((a, b) => rankIn(a, region) - rankIn(b, region));
}

export function buildMusicShortlist(rows) {
  return (Array.isArray(rows) ? rows : [])
    .filter(isShortlistedSong)
    .sort((a, b) => String(b.shortlisted_at || "").localeCompare(String(a.shortlisted_at || "")));
}

export function musicCounts(rows) {
  const list = Array.isArray(rows) ? rows : [];
  return {
    chartLk: list.filter((row) => rankIn(row, "lk") !== null).length,
    chartUs: list.filter((row) => rankIn(row, "us") !== null).length,
    reels: list.filter((row) => reelCount(row) > 0).length,
    shortlisted: list.filter(isShortlistedSong).length,
  };
}

/** When the music was last refreshed: the newest `last_seen_at`, or null. */
export function lastRefreshedAt(rows) {
  let newest = null;
  for (const row of Array.isArray(rows) ? rows : []) {
    const time = Date.parse(row?.last_seen_at || "");
    if (Number.isFinite(time) && (newest === null || time > newest)) newest = time;
  }
  return newest === null ? null : new Date(newest).toISOString();
}

/** True when there is no music yet or it is older than MUSIC_STALE_HOURS. */
export function isMusicStale(rows, now = new Date()) {
  const refreshed = lastRefreshedAt(rows);
  if (!refreshed) return true;
  return now.getTime() - Date.parse(refreshed) > MUSIC_STALE_HOURS * HOUR_MS;
}

/** "Updated 3 h ago" style text from a timestamp; "Not refreshed yet" when none. */
export function refreshedText(iso, now = new Date()) {
  const time = Date.parse(iso || "");
  if (!Number.isFinite(time)) return "Not refreshed yet";
  const minutes = Math.max(0, Math.round((now.getTime() - time) / 60_000));
  if (minutes < 2) return "Updated just now";
  if (minutes < 60) return `Updated ${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 48) return `Updated ${hours} h ago`;
  return `Updated ${Math.round(hours / 24)} days ago`;
}

/** The embed URL for a song: YouTube's own player, autoplay off, no related videos from other channels. */
export function musicEmbedUrl(videoId) {
  const id = String(videoId || "").replace(/[^0-9A-Za-z_-]/g, "");
  if (!id) return null;
  return `https://www.youtube.com/embed/${id}?rel=0&modestbranding=1&playsinline=1`;
}

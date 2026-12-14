/**
 * Latest Music, client-safe helpers (no server imports).
 *
 * View-only: a song is a YouTube video the team plays in an embed and copies the name of.
 * Nothing here downloads or extracts audio.
 */
import {
  MUSIC_MAX_CLIP_SEC,
  MUSIC_SOUND_TYPES,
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

/** A sound with no YouTube video (an original sound, or a song with no match): it plays as its reel. */
export function isReelOnly(row) {
  return /^(tiktok|instagram)-sound:/.test(String(row?.video_id || ""));
}

export function reelViews(row) {
  return toNumber(row?.reel_views);
}

/** True when the row came from a scanned reel (it has a reel to show). */
export function hasReel(row) {
  return Boolean(row?.reel_video_id) || reelCount(row) > 0;
}

/**
 * The songs one list shows, in order.
 *   chart: songs on the chosen region's chart, best rank first;
 *   reels: the songs of our relevant scanned reels, best reel (most views) first.
 */
export function buildMusicView(rows, { source = MUSIC_SOURCE_CHART, region = "lk" } = {}) {
  const list = Array.isArray(rows) ? rows : [];
  if (source === MUSIC_SOURCE_REELS) {
    // Named songs only: a sound with no YouTube video (an old "original sound" row) has
    // nothing to hear or search, so it is not listed.
    return list
      .filter((row) => hasReel(row) && !isReelOnly(row))
      .sort((a, b) => reelViews(b) - reelViews(a) || String(a.video_id).localeCompare(String(b.video_id)));
  }
  return list
    .filter((row) => rankIn(row, region) !== null)
    .sort((a, b) => rankIn(a, region) - rankIn(b, region));
}

export const SOUND_TYPE_IDS = MUSIC_SOUND_TYPES.map((entry) => entry.id);

export function soundTypeLabel(type) {
  return MUSIC_SOUND_TYPES.find((entry) => entry.id === type)?.label || "";
}

/**
 * The shortlisted songs, newest first. `type` filters by how the team plans to use the
 * sound ("background" | "start" | "end"); "all" (the default) keeps everything.
 */
export function buildMusicShortlist(rows, type = "all") {
  return (Array.isArray(rows) ? rows : [])
    .filter(isShortlistedSong)
    .filter((row) => type === "all" || row.sound_type === type)
    .sort((a, b) => String(b.shortlisted_at || "").localeCompare(String(a.shortlisted_at || "")));
}

/** Counts per type for the filter chips on the Music shortlist. */
export function shortlistTypeCounts(rows) {
  const list = (Array.isArray(rows) ? rows : []).filter(isShortlistedSong);
  const counts = { all: list.length };
  for (const id of SOUND_TYPE_IDS) counts[id] = list.filter((row) => row.sound_type === id).length;
  return counts;
}

// --- Clip window: seconds into the YouTube video --------------------------------------

/** "1:05" or "65" or "0:05" -> seconds; null when it is not a time. */
export function parseClock(text) {
  const raw = String(text ?? "").trim();
  if (!raw) return null;
  const parts = raw.split(":");
  if (parts.length > 3 || parts.some((part) => !/^\d{1,3}$/.test(part.trim()))) return null;
  return parts.reduce((total, part) => total * 60 + Number(part), 0);
}

/** 65 -> "1:05". */
export function formatClock(seconds) {
  const total = Math.max(0, Math.round(Number(seconds) || 0));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
}

export function hasClip(row) {
  return Number.isFinite(Number(row?.clip_end_sec)) && Number(row?.clip_end_sec) > 0
    && Number.isFinite(Number(row?.clip_start_sec));
}

/** "1:05 - 1:25 (20 s)" or "" when the song has no clip. */
export function clipText(row) {
  if (!hasClip(row)) return "";
  const start = Number(row.clip_start_sec);
  const end = Number(row.clip_end_sec);
  return `${formatClock(start)} - ${formatClock(end)} (${end - start} s)`;
}

/**
 * Check a clip. `start`/`end` are seconds (or null for no clip). Returns
 * { ok: true, startSec, endSec } or { ok: false, error }. Both empty = clear the clip.
 */
export function validateClip(start, end) {
  const empty = (value) => value === null || value === undefined || value === "";
  if (empty(start) && empty(end)) return { ok: true, startSec: null, endSec: null };
  if (empty(start) || empty(end)) return { ok: false, error: "Enter both a start and an end, or clear both." };
  const startSec = Number(start);
  const endSec = Number(end);
  if (!Number.isInteger(startSec) || !Number.isInteger(endSec) || startSec < 0 || endSec < 0) {
    return { ok: false, error: "Use times like 1:05." };
  }
  if (endSec <= startSec) return { ok: false, error: "The end must be after the start." };
  if (endSec - startSec > MUSIC_MAX_CLIP_SEC) {
    return { ok: false, error: `A clip can be at most ${MUSIC_MAX_CLIP_SEC} seconds.` };
  }
  return { ok: true, startSec, endSec };
}

export function isSoundType(value) {
  return SOUND_TYPE_IDS.includes(value);
}

export function musicCounts(rows) {
  const list = Array.isArray(rows) ? rows : [];
  return {
    chartLk: list.filter((row) => rankIn(row, "lk") !== null).length,
    chartUs: list.filter((row) => rankIn(row, "us") !== null).length,
    reels: list.filter(hasReel).length,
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

/**
 * The embed URL for a song: YouTube's own player. A saved clip adds start/end so only
 * that part plays; `autoplay` is on only when the team opens a clip on purpose.
 */
export function musicEmbedUrl(videoId, clip = null) {
  const id = String(videoId || "").replace(/[^0-9A-Za-z_-]/g, "");
  if (!id) return null;
  let url = `https://www.youtube.com/embed/${id}?rel=0&modestbranding=1&playsinline=1`;
  if (hasClip(clip)) url += `&start=${Math.trunc(Number(clip.clip_start_sec))}&end=${Math.trunc(Number(clip.clip_end_sec))}`;
  return url;
}

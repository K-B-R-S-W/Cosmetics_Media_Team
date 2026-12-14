/**
 * Server-side reads and writes for trend_music. Takes the server Supabase client so a
 * test can pass a fake. No function deletes a row: un-shortlisting only flips status.
 */
import {
  MUSIC_STATUS_NEW,
  MUSIC_STATUS_SHORTLISTED,
} from "./constants.js";
import { SCRAPER_RUNS_TABLE, TRENDS_MUSIC_RUN_TYPE } from "./queue.js";

export const MUSIC_TABLE = "trend_music";

export async function listMusic(supabase, { limit = 1000 } = {}) {
  const { data, error } = await supabase
    .from(MUSIC_TABLE)
    .select("*")
    .order("last_seen_at", { ascending: false })
    .limit(limit);
  if (error) throw new Error(error.message || "Failed to load the music");
  return data || [];
}

export async function getSong(supabase, videoId) {
  const { data, error } = await supabase
    .from(MUSIC_TABLE)
    .select("*")
    .eq("video_id", videoId)
    .maybeSingle();
  if (error) throw new Error(error.message || "Failed to load the song");
  return data || null;
}

export async function setSongShortlisted(supabase, videoId, shortlisted, now = new Date(), extra = {}) {
  const patch = shortlisted
    ? { status: MUSIC_STATUS_SHORTLISTED, shortlisted_at: now.toISOString(), ...extra }
    : { status: MUSIC_STATUS_NEW, shortlisted_at: null };
  const { data, error } = await supabase
    .from(MUSIC_TABLE)
    .update({ ...patch, updated_at: now.toISOString() })
    .eq("video_id", videoId)
    .select("*");
  if (error) throw new Error(error.message || "Failed to update the song");
  return (data || [])[0] || null;
}

/**
 * Save how the team uses a song: the clip (seconds, or null to clear) and/or the type.
 * Only the keys passed are changed. Never deletes a row.
 */
export async function updateSongSettings(supabase, videoId, settings, now = new Date()) {
  const patch = { updated_at: now.toISOString() };
  if ("clipStartSec" in settings) {
    patch.clip_start_sec = settings.clipStartSec;
    patch.clip_end_sec = settings.clipEndSec;
  }
  if ("soundType" in settings) patch.sound_type = settings.soundType;
  const { data, error } = await supabase.from(MUSIC_TABLE).update(patch).eq("video_id", videoId).select("*");
  if (error) throw new Error(error.message || "Failed to save the song");
  return (data || [])[0] || null;
}

/** How many songs are shortlisted, for the Shortlist tab badge. Best effort: 0 on any error. */
export async function countShortlistedSongs(supabase) {
  const { count, error } = await supabase
    .from(MUSIC_TABLE)
    .select("video_id", { count: "exact", head: true })
    .eq("status", MUSIC_STATUS_SHORTLISTED);
  if (error) return 0;
  return Number(count) || 0;
}

/** The newest music refresh job (queued, running or finished), for the status line. */
export async function latestMusicRun(supabase) {
  const { data, error } = await supabase
    .from(SCRAPER_RUNS_TABLE)
    .select("id,status,error_msg,started_at,finished_at")
    .eq("run_type", TRENDS_MUSIC_RUN_TYPE)
    .order("started_at", { ascending: false })
    .limit(1);
  if (error) return null;
  return (data || [])[0] || null;
}

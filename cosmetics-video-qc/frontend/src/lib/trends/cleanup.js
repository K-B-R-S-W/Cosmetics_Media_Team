/**
 * The daily sweep: delete expired trends/videos/ objects, never a row.
 *
 * Two callers share this module — the Vercel cron and the opportunistic sweep the
 * Shortlist tab runs on load — so the delete rule lives in one place.
 */
import { deleteTrendsVideoObject } from "@/lib/s3Server";
import { ITEMS_TABLE } from "./items.js";

/** Rows whose saved video has expired. Read only. */
export async function loadExpiredVideos(supabase, { now = new Date(), limit = 200 } = {}) {
  const { data, error } = await supabase
    .from(ITEMS_TABLE)
    .select("id,video_id,video_key,video_status,expires_at")
    .eq("video_status", "saved")
    .lt("expires_at", now.toISOString())
    .limit(limit);
  if (error) throw new Error(error.message || "Failed to load expired videos");
  return data || [];
}

/**
 * Delete every expired object and mark its row "expired". The row, its cover, its
 * note and its TikTok link all stay: only the stored video is removed.
 */
export async function sweepExpiredVideos(supabase, { now = new Date(), limit = 200 } = {}) {
  const rows = await loadExpiredVideos(supabase, { now, limit });
  let deleted = 0;
  let failed = 0;
  let marked = 0;

  for (const row of rows) {
    const key = String(row.video_key || "");
    if (key) {
      const result = await deleteTrendsVideoObject(key).catch(() => ({ ok: false }));
      if (result.ok) deleted += 1;
      else failed += 1;
    }
    const { error } = await supabase
      .from(ITEMS_TABLE)
      .update({ video_status: "expired", updated_at: new Date().toISOString() })
      .eq("video_id", row.video_id);
    if (!error) marked += 1;
  }

  return { expired: rows.length, deleted, failed, marked };
}

/**
 * The Shortlist tab's opportunistic sweep. Rate-limited by a timestamp so opening
 * the tab repeatedly cannot hammer storage; a failure is swallowed.
 */
export const SWEEP_GUARD_MS = 10 * 60 * 1000;

export async function opportunisticSweep(supabase, { now = Date.now(), marker = null } = {}) {
  if (marker && Number.isFinite(Number(marker)) && now - Number(marker) < SWEEP_GUARD_MS) {
    return { skipped: true, reason: "recent" };
  }
  try {
    return { ...(await sweepExpiredVideos(supabase, { now: new Date(now) })), skipped: false };
  } catch {
    return { skipped: true, reason: "error" };
  }
}

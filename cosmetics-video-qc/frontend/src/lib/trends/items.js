/**
 * The read/write helpers for trend_* rows.
 *
 * Only the three trend tables are named. Every function takes the server Supabase
 * client so a unit test can pass a fake, and no function deletes a row.
 */

export const ITEMS_TABLE = "trend_items";
export const RUNS_TABLE = "trend_runs";
export const SEEDS_TABLE = "trend_seeds";

export async function listItems(supabase, { status, limit = 200 } = {}) {
  let query = supabase.from(ITEMS_TABLE).select("*");
  if (status) query = query.eq("status", status);
  const { data, error } = await query.order("last_seen_at", { ascending: false }).limit(limit);
  if (error) throw new Error(error.message || "Failed to load trend items");
  return data || [];
}

export async function updateItem(supabase, videoId, patch) {
  const { data, error } = await supabase
    .from(ITEMS_TABLE)
    .update({ ...patch, updated_at: new Date().toISOString() })
    .eq("video_id", videoId)
    .select("*");
  if (error) throw new Error(error.message || "Failed to update the item");
  return (data || [])[0] || null;
}

export async function getItem(supabase, videoId) {
  const { data, error } = await supabase
    .from(ITEMS_TABLE)
    .select("*")
    .eq("video_id", videoId)
    .maybeSingle();
  if (error) throw new Error(error.message || "Failed to load the item");
  return data || null;
}

export async function listSeeds(supabase) {
  const { data, error } = await supabase
    .from(SEEDS_TABLE)
    .select("id,term,kind,is_active")
    .order("id");
  if (error) throw new Error(error.message || "Failed to load Trend sources");
  return data || [];
}

export async function createSeed(supabase, { term, kind = "search", isActive = true }) {
  const now = new Date().toISOString();
  const { data, error } = await supabase
    .from(SEEDS_TABLE)
    .insert({ term, kind, is_active: Boolean(isActive), created_at: now, updated_at: now })
    .select("id,term,kind,is_active");
  if (error) throw new Error(error.message || "Failed to add the source");
  return (data || [])[0] || null;
}

export async function updateSeed(supabase, seedId, patch) {
  const { data, error } = await supabase
    .from(SEEDS_TABLE)
    .update({ ...patch, updated_at: new Date().toISOString() })
    .eq("id", Number(seedId))
    .select("id,term,kind,is_active");
  if (error) throw new Error(error.message || "Failed to update the source");
  return (data || [])[0] || null;
}

export async function setSeedActive(supabase, seedId, active) {
  return updateSeed(supabase, seedId, { is_active: Boolean(active) });
}

/**
 * Delete ONE trend_seeds row. The owner approved this single deletion, and nothing
 * else goes with it:
 *
 *   - only the SEEDS_TABLE is named, and only by its `id`;
 *   - trend_items.found_by is a plain TEXT[] with no foreign key to trend_seeds, so
 *     the reels and the run history keep their terms (migration 050 declares no
 *     REFERENCES/FOREIGN KEY at all);
 *   - no item, run, cover or video is read, updated or removed.
 *
 * Returns the deleted row, or null when the id does not exist.
 */
export async function deleteSeed(supabase, seedId) {
  const id = Number(seedId);
  if (!Number.isInteger(id) || id <= 0) return null;
  const { data, error } = await supabase
    .from(SEEDS_TABLE)
    .delete()
    .eq("id", id)
    .select("id,term,kind,is_active");
  if (error) throw new Error(error.message || "Failed to delete the source");
  return (data || [])[0] || null;
}

export async function listRuns(supabase, limit = 20) {
  const { data, error } = await supabase
    .from(RUNS_TABLE)
    .select("id,created_at,status,seeds,cost_usd,estimated_cost_usd,items_found,items_kept,items_excluded")
    .order("created_at", { ascending: false })
    .limit(limit);
  if (error) throw new Error(error.message || "Failed to load scans");
  return data || [];
}

export async function activeScanRun(supabase) {
  const { data, error } = await supabase
    .from(RUNS_TABLE)
    .select("id,status,created_at")
    .in("status", ["queued", "running"])
    .limit(1);
  if (error) throw new Error(error.message || "Failed to check the active scan");
  return (data || [])[0] || null;
}

/**
 * Per-seed counts for the Settings list, computed from the items we already read.
 *
 * The grid only needs found / hidden / shortlisted, which is one pass. Keys are
 * normalised because a scan records the seed term it matched, and a term edited
 * to a different case must still find its counts.
 */
export function seedCounts(items) {
  const counts = {};
  for (const item of items || []) {
    const status = String(item?.status || "new");
    for (const seed of item?.found_by || []) {
      const term = String(seed).replace(/\s+/g, " ").trim().toLowerCase();
      if (!term) continue;
      const bucket = counts[term] || { found: 0, hidden: 0, shortlisted: 0 };
      bucket.found += 1;
      if (status === "hidden") bucket.hidden += 1;
      else if (status === "shortlisted") bucket.shortlisted += 1;
      counts[term] = bucket;
    }
  }
  return counts;
}

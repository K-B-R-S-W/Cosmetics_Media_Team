/**
 * The read/write helpers for trend_* rows.
 *
 * Only the three trend tables are named. Every function takes the server Supabase
 * client so a unit test can pass a fake, and no function deletes a row.
 */

import { SCAN_HARD_TIMEOUT_MS } from "./constants.js";
import { SCRAPER_RUNS_TABLE, TRENDS_SCAN_RUN_TYPE } from "./queue.js";

export const ITEMS_TABLE = "trend_items";
export const RUNS_TABLE = "trend_runs";
export const SEEDS_TABLE = "trend_seeds";
export const CATEGORIES_TABLE = "trend_categories";

// Migration 068 added platform, category and region to the seeds.
const SEED_COLUMNS = "id,term,kind,is_active,platform,category,region";
const CATEGORY_COLUMNS = "slug,label,include_keywords,exclude_keywords,is_active,sort_order";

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
    .select(SEED_COLUMNS)
    .order("id");
  if (error) throw new Error(error.message || "Failed to load Trend sources");
  return data || [];
}

export async function createSeed(
  supabase,
  { term, kind = "search", isActive = true, platform = "tiktok", category = null, region = "global" },
) {
  const now = new Date().toISOString();
  const { data, error } = await supabase
    .from(SEEDS_TABLE)
    .insert({
      term,
      kind,
      is_active: Boolean(isActive),
      platform,
      category,
      region,
      created_at: now,
      updated_at: now,
    })
    .select(SEED_COLUMNS);
  if (error) throw new Error(error.message || "Failed to add the source");
  return (data || [])[0] || null;
}

export async function updateSeed(supabase, seedId, patch) {
  const { data, error } = await supabase
    .from(SEEDS_TABLE)
    .update({ ...patch, updated_at: new Date().toISOString() })
    .eq("id", Number(seedId))
    .select(SEED_COLUMNS);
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
    .select(SEED_COLUMNS);
  if (error) throw new Error(error.message || "Failed to delete the source");
  return (data || [])[0] || null;
}

/** The editable relevance categories. Categories are switched off, never deleted. */
export async function listCategories(supabase) {
  const { data, error } = await supabase
    .from(CATEGORIES_TABLE)
    .select(CATEGORY_COLUMNS)
    .order("sort_order");
  if (error) throw new Error(error.message || "Failed to load categories");
  return data || [];
}

export async function createCategory(supabase, row) {
  const now = new Date().toISOString();
  const { data, error } = await supabase
    .from(CATEGORIES_TABLE)
    .insert({ ...row, created_at: now, updated_at: now })
    .select(CATEGORY_COLUMNS);
  if (error) throw new Error(error.message || "Failed to add the category");
  return (data || [])[0] || null;
}

export async function updateCategory(supabase, slug, patch) {
  const { data, error } = await supabase
    .from(CATEGORIES_TABLE)
    .update({ ...patch, updated_at: new Date().toISOString() })
    .eq("slug", slug)
    .select(CATEGORY_COLUMNS);
  if (error) throw new Error(error.message || "Failed to update the category");
  return (data || [])[0] || null;
}

export async function listRuns(supabase, limit = 20) {
  const { data, error } = await supabase
    .from(RUNS_TABLE)
    // `error_msg` is what the page reports when a run ends failed or cancelled (A2);
    // the progress columns are what the outcome/kept count comes from.
    .select("id,created_at,started_at,finished_at,status,seeds,cost_usd,estimated_cost_usd,items_found,items_kept,items_excluded,error_msg")
    .order("created_at", { ascending: false })
    .limit(limit);
  if (error) throw new Error(error.message || "Failed to load scans");
  return data || [];
}

/**
 * The columns the active-scan check reads.
 *
 * The progress fields were added by migration 054, which may not be applied on a
 * given deployment. Selecting a missing column makes PostgREST fail the WHOLE read,
 * which would hide a real live scan. So the first read asks for the full set and, on
 * that ONE error, falls back to the original column set and remembers it for the
 * life of the process. The scan feature keeps working either way; only the progress
 * bar degrades to indeterminate.
 */
const ACTIVE_SCAN_COLUMNS =
  "id,status,created_at,started_at,progress_phase,progress_items,progress_expected,progress_updated_at";
const ACTIVE_SCAN_COLUMNS_BASE = "id,status,created_at,started_at";

let activeScanColumnsMigrated = null;

export async function activeScanRun(supabase, { now = Date.now() } = {}) {
  let rows = await loadActiveScanRows(supabase);
  // STEP 3: a queued row older than 15 minutes with no live queue row behind it
  // can never start. Close it here as well as in the worker's startup recovery,
  // so a lost enqueue cannot block scanning for ever.
  const cutoff = now - STALE_QUEUED_SCAN_MS;
  const stale = rows.filter((row) => {
    if (String(row.status) !== "queued") return false;
    const createdAt = rowCreatedMs(row);
    return createdAt !== null && createdAt <= cutoff;
  });
  if (stale.length) {
    await reapStaleQueuedScans(supabase, { now });
    // Re-read rather than guessing which rows the reaper closed; a failed read
    // keeps the original list so a scan is never declared gone by accident.
    const reread = await loadActiveScanRows(supabase).catch(() => null);
    if (reread) rows = reread;
  }
  // A running row whose worker was killed is ignored here, never closed: a GET
  // writes nothing. The worker's startup recovery (and the stale-scraper reaper)
  // do the actual closing; until then the page must not offer a scan that the
  // dead run would refuse.
  const active = (await withoutOrphanedRunningScans(supabase, rows, { now }))[0] || null;
  return active ? withScanPlatform(supabase, active) : null;
}

/**
 * trend_runs has no platform column; the queue row that points at the run does. Best
 * effort: without it the banner simply names no platform.
 */
async function withScanPlatform(supabase, run) {
  try {
    const { data, error } = await supabase
      .from(SCRAPER_RUNS_TABLE)
      .select("details")
      .eq("run_type", TRENDS_SCAN_RUN_TYPE)
      .eq("details->>trend_run_id", String(run.id))
      .limit(1);
    const platform = error ? null : data?.[0]?.details?.platform;
    return platform ? { ...run, platform: String(platform) } : run;
  } catch {
    return run;
  }
}

/** A queued scan this old with no live queue row is a lost enqueue, not work. */
export const STALE_QUEUED_SCAN_MS = 15 * 60 * 1000;

/**
 * A Trends job is hard-killed at SCAN_HARD_TIMEOUT_SEC (240 s) by the worker, so a
 * run still "running" this long after it started has no worker. Mirrors
 * backend/trends/repository.py RUNNING_SCAN_DEAD_AFTER_SEC (240 + 300 = 540 s).
 *
 * The numbers come from constants.js (a dependency-free module) and are re-exported
 * here so existing importers keep working. They must NOT be defined here only: the
 * progress card is a client module, and importing this file would pull the
 * server-only queue/wakeWorker chain into the browser bundle.
 */
export { SCAN_HARD_TIMEOUT_MS };
export const STALE_RUNNING_SCAN_GRACE_MS = 300 * 1000;
export const RUNNING_SCAN_DEAD_AFTER_MS = SCAN_HARD_TIMEOUT_MS + STALE_RUNNING_SCAN_GRACE_MS;

function rowTimeMs(row, column) {
  const value = Date.parse(String(row?.[column] || ""));
  return Number.isFinite(value) ? value : null;
}

/**
 * Every trends_scan queue row, grouped by the run it points at.
 *
 * All statuses are read, not only the live ones: a link that already ended
 * (error/cancelled/success) is proof that no worker can finish its run.
 * Returns null on a failed read, because a failed read proves nothing.
 */
export async function linkedTrendRunJobs(supabase, { limit = 500 } = {}) {
  const { data, error } = await supabase
    .from(SCRAPER_RUNS_TABLE)
    .select("id,run_type,status,started_at,details")
    .eq("run_type", TRENDS_SCAN_RUN_TYPE)
    .order("started_at", { ascending: false })
    .limit(limit);
  if (error) return null;
  const linked = new Map();
  for (const row of data || []) {
    const trendRunId = row?.details?.trend_run_id;
    if (!trendRunId) continue;
    const key = String(trendRunId);
    if (!linked.has(key)) linked.set(key, []);
    linked.get(key).push({ id: String(row.id), status: String(row.status || "") });
  }
  return linked;
}

/**
 * Whether a running scan can no longer be running.
 *
 *   - every linked queue row has ended      -> orphaned at any age;
 *   - a linked queue row is still running    -> orphaned only past the deadline;
 *   - a linked queue row is still queued     -> not orphaned (15-minute rule);
 *   - no linked queue row at all (a CLI run) -> orphaned only past the deadline.
 *
 * A live CLI scan has no queue row either, which is why age is required there.
 */
export function isOrphanedRunningScan(row, linked, { now = Date.now() } = {}) {
  if (String(row?.status || "") !== "running") return false;
  const links = linked instanceof Map ? linked.get(String(row.id)) || [] : [];
  const statuses = new Set(links.map((link) => String(link.status || "")));
  if (statuses.has("queued")) return false;

  const startedAt = rowTimeMs(row, "started_at") ?? rowTimeMs(row, "created_at");
  const tooOld = startedAt !== null && startedAt + RUNNING_SCAN_DEAD_AFTER_MS <= now;
  if (statuses.has("running")) return tooOld;
  return links.length > 0 || tooOld;
}

/** The rows that may still be running, in order. A failed link read keeps all. */
async function withoutOrphanedRunningScans(supabase, rows, { now = Date.now() } = {}) {
  if (!rows.some((row) => String(row?.status || "") === "running")) return rows;
  const linked = await linkedTrendRunJobs(supabase).catch(() => null);
  if (!linked) return rows;
  return rows.filter((row) => !isOrphanedRunningScan(row, linked, { now }));
}

function rowCreatedMs(row) {
  const value = Date.parse(String(row?.created_at || ""));
  return Number.isFinite(value) ? value : null;
}

async function loadActiveScanRows(supabase) {
  const columns = activeScanColumnsMigrated === false
    ? ACTIVE_SCAN_COLUMNS_BASE
    : ACTIVE_SCAN_COLUMNS;
  const { data, error } = await supabase
    .from(RUNS_TABLE)
    .select(columns)
    .in("status", ["queued", "running"])
    .limit(10);

  if (error) {
    // One fallback only, and only for the narrower set: a genuine failure (auth, a
    // network error) must still throw so a scan is never declared gone by accident.
    if (columns === ACTIVE_SCAN_COLUMNS) {
      activeScanColumnsMigrated = false;
      return loadActiveScanRows(supabase);
    }
    throw new Error(error.message || "Failed to check the active scan");
  }
  if (columns === ACTIVE_SCAN_COLUMNS) activeScanColumnsMigrated = true;
  return data || [];
}

async function liveTrendRunIds(supabase) {
  const { data, error } = await supabase
    .from("scraper_runs")
    .select("id,run_type,status,details")
    .in("run_type", ["trends_scan"])
    .in("status", ["queued", "running"])
    .limit(200);
  // A failed read proves nothing, so nothing is reaped on it.
  if (error) return null;
  const ids = new Set();
  for (const row of data || []) {
    const trendRunId = row?.details?.trend_run_id;
    if (trendRunId) ids.add(String(trendRunId));
  }
  return ids;
}

/** Cancel queued scans that no worker can ever pick up. Returns how many closed. */
export async function reapStaleQueuedScans(
  supabase,
  { now = Date.now(), maxAgeMs = STALE_QUEUED_SCAN_MS } = {},
) {
  const { data, error } = await supabase
    .from(RUNS_TABLE)
    .select("id,status,created_at")
    .eq("status", "queued")
    .limit(100);
  if (error) return 0;
  const cutoff = now - maxAgeMs;
  const stale = (data || []).filter((row) => {
    const createdAt = rowCreatedMs(row);
    return createdAt !== null && createdAt <= cutoff;
  });
  if (!stale.length) return 0;

  const live = await liveTrendRunIds(supabase);
  if (!live) return 0;

  let closed = 0;
  for (const row of stale) {
    if (live.has(String(row.id))) continue;
    const { error: updateError } = await supabase
      .from(RUNS_TABLE)
      .update({
        status: "cancelled",
        finished_at: new Date(now).toISOString(),
        error_msg: "Queued for over 15 minutes with no worker picked it up.",
      })
      .eq("id", String(row.id))
      .eq("status", "queued");
    if (!updateError) closed += 1;
  }
  return closed;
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

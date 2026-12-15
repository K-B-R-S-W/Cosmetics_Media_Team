/**
 * competitorPurge.js: remove a tracked competitor and ALL of its data.
 *
 * The Settings delete button used to delete one `competitors` row and leave every post,
 * ad, snapshot and Product Intel row behind (they are keyed by the brand NAME, with no
 * foreign key). This module is the explicit, safe replacement:
 *
 *   1. impact():  what will be deleted (row counts), for the confirmation dialog.
 *   2. purge():   stop queued/running work for the brand, then call the database
 *                 function `purge_competitor_data` (migration 072), which deletes
 *                 everything in ONE transaction.
 *
 * Own brands are never purged: the caller deletes their row the old way.
 */
import { normalizeDomain, normalizeDomains } from "./competitorStore.js";

export const PURGE_FUNCTION = "purge_competitor_data";

/** Escape % _ and \ so a brand name is matched literally by ILIKE. */
export function escapeLike(value) {
  return String(value ?? "").replace(/[\\%_]/g, (char) => `\\${char}`);
}

/** Check runs (queued/running) that include any of the brand's competitor row ids. */
export function matchingCheckRunIds(runs = [], rowIds = []) {
  const wanted = new Set((rowIds || []).map(String));
  const hits = [];
  for (const run of runs || []) {
    const ids = Array.isArray(run?.competitor_ids) ? run.competitor_ids : [];
    if (ids.some((value) => wanted.has(String(value?.id ?? value)))) hits.push(run);
  }
  return hits;
}

/** The brand's website domains: website_domain plus alternate_domains of every row. */
export function brandDomains(rows = []) {
  const out = [];
  for (const row of rows || []) {
    const main = normalizeDomain(row?.website_domain);
    if (main) out.push(main);
    out.push(...normalizeDomains(row?.alternate_domains));
  }
  return [...new Set(out)];
}

async function loadBrand(supabase, id) {
  const { data: row, error } = await supabase
    .from("competitors")
    .select("id,name,is_own,website_domain,alternate_domains")
    .eq("id", id)
    .maybeSingle();
  if (error) throw new Error(`Failed to read competitor: ${error.message}`);
  if (!row) return null;
  const { data: rows, error: rowsError } = await supabase
    .from("competitors")
    .select("id,name,is_own,website_domain,alternate_domains")
    .ilike("name", escapeLike(String(row.name || "").trim()));
  if (rowsError) throw new Error(`Failed to read competitor rows: ${rowsError.message}`);
  const brandRows = (rows && rows.length ? rows : [row]).filter(
    (entry) => String(entry.name || "").trim().toLowerCase() === String(row.name || "").trim().toLowerCase(),
  );
  return {
    name: String(row.name || "").trim(),
    isOwn: brandRows.some((entry) => entry.is_own === true),
    rowIds: brandRows.map((entry) => String(entry.id)),
    domains: brandDomains(brandRows),
  };
}

async function storeIdsFor(supabase, domains) {
  if (!domains.length) return [];
  const { data, error } = await supabase
    .from("product_intel_stores")
    .select("id,domain,is_own")
    .in("domain", domains);
  if (error) return [];
  return (data || []).filter((store) => !store.is_own).map((store) => String(store.id));
}

async function headCount(supabase, table, apply) {
  try {
    const { count, error } = await apply(supabase.from(table).select("id", { count: "exact", head: true }));
    if (error) return null;
    return Number.isFinite(Number(count)) ? Number(count) : null;
  } catch {
    return null;
  }
}

/** What deleting this brand would remove. A count that cannot be read is null (shown as "unknown"). */
export async function impact(supabase, id) {
  const brand = await loadBrand(supabase, id);
  if (!brand) return null;
  const like = escapeLike(brand.name);
  const storeIds = await storeIdsFor(supabase, brand.domains);
  const counts = {
    posts: await headCount(supabase, "competitor_posts", (q) => q.ilike("competitor_name", like)),
    ads: await headCount(supabase, "competitor_ads", (q) => q.ilike("competitor_name", like)),
    account_snapshots: await headCount(supabase, "competitor_account_snapshots", (q) => q.ilike("competitor_name", like)),
    kpi_metrics: await headCount(supabase, "kpi_manual_metrics", (q) => q.ilike("account", like)),
    stores: storeIds.length,
    store_offers: storeIds.length
      ? await headCount(supabase, "product_intel_offers", (q) => q.in("store_id", storeIds))
      : 0,
  };
  return { name: brand.name, isOwn: brand.isOwn, domains: brand.domains, platformRows: brand.rowIds.length, counts };
}

async function stopRunningWork(supabase, brand, storeIds, { waitMs, pollMs }) {
  const stopped = { checkRuns: 0, scanJobs: 0 };

  // Ad / social check runs that include this competitor.
  const { data: runs } = await supabase
    .from("competitor_check_runs")
    .select("id,status,competitor_ids")
    .in("status", ["queued", "running"]);
  const hits = matchingCheckRunIds(runs, brand.rowIds);
  for (const run of hits) {
    const patch = run.status === "queued"
      ? { cancel_requested: true, status: "cancelled" }
      : { cancel_requested: true };
    const { error } = await supabase.from("competitor_check_runs").update(patch).eq("id", run.id);
    if (!error) stopped.checkRuns += 1;
  }

  // Product Intel scan jobs for the brand's stores.
  if (storeIds.length) {
    const { data: jobs } = await supabase
      .from("product_intel_scan_jobs")
      .select("id,status")
      .in("store_id", storeIds)
      .in("status", ["queued", "running"]);
    for (const job of jobs || []) {
      const patch = job.status === "queued"
        ? { cancel_requested: true, status: "stopped" }
        : { cancel_requested: true };
      const { error } = await supabase.from("product_intel_scan_jobs").update(patch).eq("id", job.id);
      if (!error) stopped.scanJobs += 1;
    }
    // Give a running worker a moment to see the flag and leave, so it does not write
    // rows for a competitor that is about to disappear.
    const deadline = Date.now() + waitMs;
    while (Date.now() < deadline) {
      const { data: still } = await supabase
        .from("product_intel_scan_jobs")
        .select("id")
        .in("store_id", storeIds)
        .eq("status", "running");
      if (!still || still.length === 0) break;
      await new Promise((resolve) => setTimeout(resolve, pollMs));
    }
  }
  return stopped;
}

async function callPurge(supabase, brand) {
  const { data, error } = await supabase.rpc(PURGE_FUNCTION, { p_name: brand.name, p_domains: brand.domains });
  if (error) throw new Error(`Failed to delete competitor data: ${error.message}`);
  return data || {};
}

/**
 * Delete the brand and everything it owns. Returns { counts, stopped }.
 * `settleMs` is the pause before the second pass that sweeps rows a still-finishing
 * worker may have written in the meantime (the function is idempotent).
 */
export async function purge(supabase, id, { waitMs = 10000, pollMs = 500, settleMs = 1500 } = {}) {
  const brand = await loadBrand(supabase, id);
  if (!brand) return { notFound: true };
  if (brand.isOwn) {
    // Own brands keep the old behaviour: the row only, never the catalogue or posts.
    const { error } = await supabase.from("competitors").delete().eq("id", id);
    if (error) throw new Error(`Failed to delete competitor: ${error.message}`);
    return { ownBrand: true, counts: { competitor_rows: 1 }, stopped: { checkRuns: 0, scanJobs: 0 } };
  }
  const storeIds = await storeIdsFor(supabase, brand.domains);
  const stopped = await stopRunningWork(supabase, brand, storeIds, { waitMs, pollMs });
  const first = await callPurge(supabase, brand);
  if (settleMs > 0) await new Promise((resolve) => setTimeout(resolve, settleMs));
  const second = await callPurge(supabase, brand);
  const counts = { ...first };
  for (const [key, value] of Object.entries(second)) {
    counts[key] = Number(counts[key] || 0) + Number(value || 0);
  }
  return { counts, stopped, name: brand.name };
}

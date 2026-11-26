import { randomUUID } from "node:crypto";

import { buildStoreHealth, loadStoreScans, loadStores } from "./data.js";
import { bumpEpoch } from "./epoch.js";
import { estimateStore, storeDeadlines, storeScopeFor, validateScanRequest } from "./scanPlan.js";

export class ScanRequestError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.name = "ScanRequestError";
    this.status = status;
  }
}

function envInt(name, fallback) {
  const value = Number.parseInt(String(process.env[name] ?? ""), 10);
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

function deadlinesFor(store, mode, scope) {
  const base = storeDeadlines(store, mode, scope);
  if (store.domain === "watsans.lk") return base;
  const configured = envInt("PRODUCT_INTEL_SCAN_SOFT_DEADLINE_SEC", base.soft);
  const margin = envInt("PRODUCT_INTEL_SCAN_HARD_MARGIN_SEC", 600);
  const soft = mode === "tracked" ? Math.min(configured, 2400) : configured;
  return { soft, hard: soft + margin };
}

async function finaliseScan(supabase, scanId) {
  const { data: scan, error } = await supabase
    .from("product_intel_scans")
    .select("*")
    .eq("id", scanId)
    .maybeSingle();
  if (error) throw error;
  if (!scan) return null;
  if (!["queued", "running"].includes(String(scan.status))) return scan;
  const { data: stores, error: storeError } = await supabase
    .from("product_intel_store_scans")
    .select("status")
    .eq("scan_id", scanId);
  if (storeError) throw storeError;
  const statuses = (stores || []).map((row) => String(row.status || ""));
  if (!statuses.length || statuses.some((status) => ["queued", "running"].includes(status))) {
    return scan;
  }
  let status = "partial";
  if (statuses.every((value) => value === "complete")) status = "complete";
  else if (statuses.every((value) => ["failed", "blocked"].includes(value))) status = "failed";
  else if (scan.stop_requested_at) status = "stopped";
  const { data: updated, error: updateError } = await supabase
    .from("product_intel_scans")
    .update({ status, finished_at: new Date().toISOString(), updated_at: new Date().toISOString() })
    .eq("id", scanId)
    .in("status", ["queued", "running"])
    .select("*");
  if (updateError) throw updateError;
  return updated?.[0] || scan;
}

export async function enqueueScan({ supabase, userId, storeIds, mode, scope }) {
  const validation = validateScanRequest({ storeIds, mode, scope });
  if (validation) throw new ScanRequestError(validation);
  const wanted = [...new Set(storeIds.map(String))];
  const { data: stores, error: storeError } = await supabase
    .from("product_intel_stores")
    .select("*")
    .in("id", wanted)
    .eq("is_enabled", true)
    .order("domain");
  if (storeError) throw storeError;
  if (!stores?.length) throw new ScanRequestError("No enabled stores selected.", 400);

  const scanId = randomUUID();
  const now = new Date().toISOString();
  const parent = {
    id: scanId,
    mode,
    scope,
    status: "queued",
    requested_store_ids: stores.map((store) => String(store.id)),
    triggered_by: userId || null,
    apify_enabled: false,
    apify_cap_usd: 0,
    created_at: now,
    updated_at: now,
  };
  const { error: parentError } = await supabase.from("product_intel_scans").insert(parent);
  if (parentError) throw parentError;

  const storeRows = stores.map((store) => {
    const effectiveScope = storeScopeFor(store, scope);
    return {
      id: randomUUID(),
      scan_id: scanId,
      store_id: store.id,
      status: "queued",
      scope: effectiveScope,
      created_at: now,
      updated_at: now,
    };
  });
  const { error: storeInsertError } = await supabase.from("product_intel_store_scans").insert(storeRows);
  if (storeInsertError) throw storeInsertError;

  let jobsCreated = 0;
  for (const [index, store] of stores.entries()) {
    const effectiveScope = storeRows[index].scope;
    const deadlines = deadlinesFor(store, mode, effectiveScope);
    const job = {
      id: randomUUID(),
      scan_id: scanId,
      store_id: store.id,
      mode,
      scope: effectiveScope,
      status: "queued",
      soft_deadline_sec: deadlines.soft,
      hard_deadline_sec: deadlines.hard,
      details: {
        store_domain: store.domain,
        extraction_route: store.extraction_route,
      },
      created_at: now,
      updated_at: now,
    };
    const { error: jobError } = await supabase.from("product_intel_scan_jobs").insert(job);
    if (!jobError) {
      jobsCreated += 1;
      continue;
    }
    if (String(jobError.code || "") !== "23505") throw jobError;
    await supabase
      .from("product_intel_store_scans")
      .update({
        status: "not_checked",
        note: "Scan already running for this store",
        finished_at: now,
        updated_at: now,
      })
      .eq("scan_id", scanId)
      .eq("store_id", store.id);
  }
  const scan = jobsCreated ? parent : await finaliseScan(supabase, scanId);
  return {
    scan: scan || parent,
    stores: storeRows,
    jobs_created: jobsCreated,
    wake: wakeProductIntelWorker(),
  };
}

export async function stopScan({ supabase, scanId, userId }) {
  const now = new Date().toISOString();
  const { data: scan, error } = await supabase
    .from("product_intel_scans")
    .update({ stop_requested_at: now, stop_requested_by: userId || null, updated_at: now })
    .eq("id", scanId)
    .in("status", ["queued", "running"])
    .select("*");
  if (error) throw error;
  if (!scan?.length) {
    const { data } = await supabase.from("product_intel_scans").select("*").eq("id", scanId).maybeSingle();
    return data || null;
  }
  const { data: queuedJobs } = await supabase
    .from("product_intel_scan_jobs")
    .select("id,store_id")
    .eq("scan_id", scanId)
    .eq("status", "queued");
  if (queuedJobs?.length) {
    await supabase
      .from("product_intel_scan_jobs")
      .update({
        status: "stopped",
        error_class: "stopped",
        error_message: "Stopped before the worker claimed this store",
        finished_at: now,
        updated_at: now,
      })
      .eq("scan_id", scanId)
      .eq("status", "queued");
    await supabase
      .from("product_intel_store_scans")
      .update({
        status: "partial",
        note: "Stopped before the worker claimed this store",
        finished_at: now,
        updated_at: now,
      })
      .eq("scan_id", scanId)
      .eq("status", "queued");
  }
  await supabase
    .from("product_intel_scan_jobs")
    .update({ cancel_requested: true, updated_at: now })
    .eq("scan_id", scanId)
    .eq("status", "running");
  const finalScan = await finaliseScan(supabase, scanId);
  // A stop can change store rows with no worker finishing the scan, so bump.
  await bumpEpoch(supabase, "scan_stop");
  return finalScan;
}

export async function scanProgress({ supabase, scanId }) {
  const [{ data: scan, error }, { data: stores, error: storeError }, { data: jobs, error: jobError }] =
    await Promise.all([
      supabase.from("product_intel_scans").select("*").eq("id", scanId).maybeSingle(),
      supabase.from("product_intel_store_scans").select("*").eq("scan_id", scanId).order("created_at"),
      supabase.from("product_intel_scan_jobs").select("*").eq("scan_id", scanId).order("created_at"),
    ]);
  if (error) throw error;
  if (storeError) throw storeError;
  if (jobError) throw jobError;
  const storeIds = [...new Set((stores || []).map((row) => row.store_id).filter(Boolean))];
  let domains = {};
  if (storeIds.length) {
    const { data: storeRows, error: domainError } = await supabase
      .from("product_intel_stores")
      .select("id,domain")
      .in("id", storeIds);
    if (domainError) throw domainError;
    domains = Object.fromEntries((storeRows || []).map((row) => [String(row.id), row.domain]));
  }
  return {
    scan,
    stores: (stores || []).map((row) => ({ ...row, domain: domains[String(row.store_id)] || row.store_id })),
    jobs: jobs || [],
  };
}

export async function estimateScan({ supabase }) {
  const stores = await loadStores(supabase);
  const storeScans = await loadStoreScans(supabase);
  const health = buildStoreHealth(stores, storeScans);
  const healthById = Object.fromEntries(health.map((row) => [String(row.store_id), row]));
  return {
    stores: stores.map((store) => {
      const estimate = estimateStore(store, healthById[String(store.id)]?.last_scan || null);
      return {
        ...store,
        estimate,
        last_scan: healthById[String(store.id)]?.last_scan || null,
      };
    }),
    first_scan: !storeScans.some(
      (row) => String(row.status) === "complete" && String(row.scope) === "full_catalogue",
    ),
    apify_cap_usd: 0,
    wake_enabled: false,
  };
}

export function wakeProductIntelWorker() {
  return {
    enabled: false,
    reason:
      "Product Intel wake is disabled in this build. Run python -m product_intel.worker locally or start the separate worker.",
  };
}

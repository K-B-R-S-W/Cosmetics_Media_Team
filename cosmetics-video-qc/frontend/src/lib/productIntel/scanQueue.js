import { randomUUID } from "node:crypto";

import { onDemandWakeProvider, onDemandWorkerActive } from "../onDemandWorker.js";
import { HEARTBEAT_STALE_MS, heartbeatTimestampMs } from "../healthContract.js";
import { wakeWorkerSafely } from "../wakeWorker.js";
import {
  buildStoreHealth,
  latestFeedCheckpointsByStore,
  loadFeedCheckpoints,
  loadStoreScans,
  loadStores,
} from "./data.js";
import { bumpEpoch } from "./epoch.js";
import { estimateStore, storeDeadlines, storeScopeFor, validateScanRequest } from "./scanPlan.js";
import { jobDetailsOf, latestJobByStore, checkpointOfStore, rateLimitOfJob } from "./rateLimit.js";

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

export async function finaliseScan(supabase, scanId) {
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
  if (statuses.some((status) => ["queued", "running"].includes(status))) {
    return scan;
  }
  let status;
  if (!statuses.length) {
    // PART B: a STUCK parent has no store rows at all. It used to return here
    // untouched, so Stop did nothing. A stop request must close it; without one
    // an empty scan is left exactly as it was.
    if (!scan.stop_requested_at) return scan;
    status = "stopped";
  } else if (statuses.every((value) => value === "complete")) {
    status = "complete";
  } else if (statuses.every((value) => ["failed", "blocked"].includes(value))) {
    status = "failed";
  } else if (scan.stop_requested_at) {
    status = "stopped";
  } else {
    status = "partial";
  }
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
  const createdJobIds = [];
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
      createdJobIds.push(job.id);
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
  // CHECKPOINT 17: wake the ONE worker, after every row is committed, with the
  // same hook the competitor scan uses. No Product Intel machine id, process
  // group, token or env variable exists; it is the existing Fly Machine.
  const wake = jobsCreated
    ? await wakeProductIntelWorker({ jobIds: createdJobIds })
    : notQueuedWake();
  return {
    scan: scan || parent,
    stores: storeRows,
    jobs_created: jobsCreated,
    wake,
  };
}

const STOP_OFFLINE_NOTE = "Stopped by user; the worker went offline";

export function isJobHeartbeatStale(job, now = Date.now()) {
  const raw = job?.heartbeat_at || job?.started_at || "";
  const at = Date.parse(raw);
  if (!Number.isFinite(at)) return false;
  return now - at > HEARTBEAT_STALE_MS;
}

export async function stopScan({ supabase, scanId, userId, now = Date.now() }) {
  const nowIso = new Date(now).toISOString();
  const { data: scan, error } = await supabase
    .from("product_intel_scans")
    .update({ stop_requested_at: nowIso, stop_requested_by: userId || null, updated_at: nowIso })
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
        finished_at: nowIso,
        updated_at: nowIso,
      })
      .eq("scan_id", scanId)
      .eq("status", "queued");
    await supabase
      .from("product_intel_store_scans")
      .update({
        status: "partial",
        note: "Stopped before the worker claimed this store",
        finished_at: nowIso,
        updated_at: nowIso,
      })
      .eq("scan_id", scanId)
      .eq("status", "queued");
  }
  const { data: runningJobs } = await supabase
    .from("product_intel_scan_jobs")
    .update({ cancel_requested: true, updated_at: nowIso })
    .eq("scan_id", scanId)
    .eq("status", "running")
    .select("id,store_id,heartbeat_at,started_at");
  if (runningJobs?.length) {
    const worker = await readSharedWorker(supabase, now);
    const workerAlive = worker?.heartbeat_fresh === true;
    if (!workerAlive) {
      for (const job of runningJobs) {
        if (!isJobHeartbeatStale(job, now)) continue;
        const { data: closedRows } = await supabase
          .from("product_intel_scan_jobs")
          .update({
            status: "stopped",
            error_class: "stopped",
            error_message: STOP_OFFLINE_NOTE,
            finished_at: nowIso,
            updated_at: nowIso,
          })
          .eq("id", job.id)
          .eq("status", "running")
          .select("id");
        if (closedRows?.length) {
          await supabase
            .from("product_intel_store_scans")
            .update({
              status: "partial",
              error_class: "stopped",
              note: STOP_OFFLINE_NOTE,
              finished_at: nowIso,
              updated_at: nowIso,
            })
            .eq("scan_id", scanId)
            .eq("store_id", job.store_id)
            .eq("status", "running");
        }
      }
    }
  }
  const finalScan = await finaliseScan(supabase, scanId);
  // A stop can change store rows with no worker finishing the scan, so bump.
  await bumpEpoch(supabase, "scan_stop");
  return finalScan;
}

/**
 * The shared worker's own heartbeat, for the page banner.
 *
 * One worker writes `__system_worker_heartbeat`; Product Intel progress is no
 * longer a separate key the banner can depend on. `running_job_kind` says
 * whether the store work is actually running, and the freshness check is the
 * same 120 s rule the sidebar badge uses.
 */
export async function readSharedWorker(supabase, now = Date.now()) {
  try {
    const { data, error } = await supabase
      .from("settings")
      .select("key, value, updated_at")
      .eq("key", "__system_worker_heartbeat")
      .maybeSingle();
    if (error) return null;
    const at = heartbeatTimestampMs(data);
    const fresh = Number.isFinite(at) && now - at <= HEARTBEAT_STALE_MS;
    const value = data?.value && typeof data.value === "object" ? data.value : {};
    const activeKind = value.active_work?.kind;
    const kind = value.running_job_kind
      || (activeKind === "job"
        ? "analysis"
        : activeKind === "scraper"
          ? "scrape"
          : activeKind || null);
    const active = value.active_work && typeof value.active_work === "object"
      ? value.active_work
      : null;
    return {
      heartbeat_fresh: fresh,
      running_job_kind: fresh ? kind || null : null,
      // Which job id is actually running. The banner may only say "behind
      // another job" when this id is not one of the scan's own jobs.
      active_job_id: fresh && active?.id ? String(active.id) : null,
      active_job_kind: fresh && active?.kind ? String(active.kind) : null,
      active_store_id: fresh && active?.store_id ? String(active.store_id) : null,
    };
  } catch {
    return null;
  }
}

export async function scanProgress({ supabase, scanId, now = Date.now() }) {
  const [
    { data: scan, error },
    { data: stores, error: storeError },
    { data: jobs, error: jobError },
    worker,
  ] = await Promise.all([
    supabase.from("product_intel_scans").select("*").eq("id", scanId).maybeSingle(),
    supabase.from("product_intel_store_scans").select("*").eq("scan_id", scanId).order("created_at"),
    supabase.from("product_intel_scan_jobs").select("*").eq("scan_id", scanId).order("created_at"),
    readSharedWorker(supabase, now),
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
  const jobByStore = latestJobByStore(jobs || []);
  return {
    scan,
    stores: (stores || []).map((row) => {
      const job = jobByStore.get(String(row.store_id)) || null;
      const details = jobDetailsOf(job);
      const rateLimit = rateLimitOfJob(job);
      return {
        ...row,
        domain: domains[String(row.store_id)] || row.store_id,
        // The live phase and page counters, read from the existing job JSONB.
        job_id: job?.id || null,
        progress: details.progress || null,
        rate_limit: details.rate_limit || null,
        rate_limited_until: rateLimit?.retry_at || null,
      };
    }),
    jobs: jobs || [],
    worker: worker || null,
  };
}

export async function estimateScan({ supabase }) {
  const [stores, storeScans, checkpoints] = await Promise.all([
    loadStores(supabase),
    loadStoreScans(supabase),
    loadFeedCheckpoints(supabase),
  ]);
  const health = buildStoreHealth(stores, storeScans);
  const healthById = Object.fromEntries(health.map((row) => [String(row.store_id), row]));
  const checkpointsByStore = latestFeedCheckpointsByStore(checkpoints);
  return {
    stores: stores.map((store) => {
      const healthRow = healthById[String(store.id)] || {};
      // Use the last COMPLETE full scan: a newer blocked run has only a few
      // pages and would understate the 30 s/page estimate.
      const estimate = estimateStore(
        store,
        healthRow.last_complete_scan || healthRow.last_scan || null,
        // A resume reads only the pages it has not saved yet. The count comes
        // from the store's last Complete scan, which is the only run that knows
        // how many pages the catalogue actually has.
        checkpointOfStore({
          feed_checkpoint: checkpointsByStore[String(store.id)] || null,
        }) || null,
      );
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
    // The real provider switch, not a hard-coded false: the same one worker is
    // started by the same wake as Analyzer and Competitor Intel.
    wake: wakeConfiguration(),
  };
}

/** The wake provider as configured on the server; never a token or a machine id. */
export function wakeConfiguration(env = process.env) {
  return {
    enabled: onDemandWorkerActive(env),
    provider: onDemandWakeProvider(env),
  };
}

/**
 * Map a `wakeWorkerSafely` result to the shape the scan response and the banner
 * use. Pure, so a unit test can prove every outcome without a Fly call.
 *
 * `enabled` means "the wake is configured", not "a start happened": a disabled
 * wake and a failed start both leave the rows queued, and the page must say why.
 */
export function describeWakeResult(result = {}, { provider = null } = {}) {
  const chosen = result.provider || provider || "off";
  if (chosen === "off") {
    return {
      enabled: false,
      provider: "off",
      started: false,
      already_running: false,
      reason: "disabled",
      message:
        "Automatic start-up is off, so the scan waits for a worker to be started by hand.",
    };
  }
  if (result.error) {
    return {
      enabled: true,
      provider: chosen,
      started: false,
      already_running: false,
      reason: "failed",
      message: String(result.error),
    };
  }
  if (result.started && result.alreadyStarted) {
    return {
      enabled: true,
      provider: chosen,
      started: true,
      already_running: true,
      reason: "already_running",
      message: "The worker was already running.",
    };
  }
  if (result.started) {
    return {
      enabled: true,
      provider: chosen,
      started: true,
      already_running: false,
      reason: "started",
      message: "Worker start requested.",
    };
  }
  return {
    enabled: true,
    provider: chosen,
    started: false,
    already_running: false,
    reason: "failed",
    message: String(result.reason || "The worker did not start."),
  };
}

function notQueuedWake(env = process.env) {
  return {
    ...wakeConfiguration(env),
    started: false,
    already_running: false,
    reason: "nothing_queued",
    message: "No new store job was queued, so there was nothing to start.",
  };
}

/**
 * Wake the one worker after the Product Intel rows are inserted.
 *
 * Never throws: `wakeWorkerSafely` swallows and returns a failure, so a failed
 * wake cannot fail the enqueue. The rows stay queued and the result travels in
 * the scan response.
 */
export async function wakeProductIntelWorker({
  jobIds = [],
  wake = wakeWorkerSafely,
  env = process.env,
  logger = console,
} = {}) {
  const provider = onDemandWakeProvider(env);
  const result = await wake({
    source: "product-intel",
    jobId: jobIds[0] || null,
    logger,
  });
  return describeWakeResult(result, { provider });
}

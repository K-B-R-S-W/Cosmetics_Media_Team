import { WAKE_LIMIT_MESSAGE } from "./wakeAttemptStore.js";

export const HEALTH_CONTRACT_VERSION = 1;
export const HEARTBEAT_STALE_MS = 120_000;
export const STALE_QUEUE_PROBLEM_SEC = 180;
// The main poll loop writes last_poll_at every cycle (~3 s). A gap longer than
// this means the process is alive enough to send a heartbeat but its loop is
// wedged, so the badge must not claim the system is healthy.
export const POLL_STALL_MS = 150_000;
export const RECENT_JOB_FAILURE_STREAK = 3;
export const DEFAULT_JOB_HARD_TIMEOUT_SEC = 1800;
export const DEFAULT_SCRAPER_HARD_TIMEOUT_SEC = 3600;
export const DEFAULT_COMPETITOR_CHECK_HARD_TIMEOUT_SEC = 3600;
// CHECKPOINT 17: a Product Intel store job runs on the same worker. Its own
// deadline is written to active_work.hard_timeout_sec; this default only covers
// an old row that lacks it (the enqueue default is 4200 s).
export const DEFAULT_PRODUCT_INTEL_HARD_TIMEOUT_SEC = 4200;
export const DEFAULT_PREDICTION_CHECKPOINT_HARD_TIMEOUT_SEC = 3000;
export const CHECKPOINT_TICK_STALE_MS = 35 * 60 * 1000;
export const CHECKPOINT_TICK_DELIVERY_GRACE_MS = 120_000;
// A bogus heartbeat value must never keep the badge busy indefinitely.
export const MAX_ACTIVE_WORK_TIMEOUT_SEC = 4 * 60 * 60;
export const ACTIVE_WORK_GRACE_MS = 120_000;

function epochMs(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return NaN;
  return number > 1e11 ? number : number * 1000;
}

// The worker writes either updated_at or value.timestamp (seconds or ms).
// Keep the timestamp logic in one place so the health badge and the Fly wake
// guard agree on what "fresh" means.
export function heartbeatTimestampMs(heartbeatRow) {
  if (!heartbeatRow || !heartbeatRow.value || typeof heartbeatRow.value !== "object") {
    return NaN;
  }
  const updatedAt = Date.parse(heartbeatRow.updated_at || "");
  const rawTimestamp = Number(heartbeatRow.value.timestamp);
  const payloadTimestamp = Number.isFinite(rawTimestamp)
    ? (rawTimestamp > 1e11 ? rawTimestamp : rawTimestamp * 1000)
    : NaN;
  const candidates = [updatedAt, payloadTimestamp].filter(Number.isFinite);
  return candidates.length ? Math.max(...candidates) : NaN;
}

const response = (statusCode, status, reason, worker, deployPaused, heartbeatFreshness, now, extra = {}) => ({
  statusCode,
  body: {
    version: HEALTH_CONTRACT_VERSION,
    status,
    reason,
    worker,
    deployPaused,
    heartbeatFreshness,
    timestamp: new Date(now).toISOString(),
    ...extra,
  },
});

const EMPTY_DIAGNOSTICS = {
  workerKind: null,
  lastPollAgeSec: null,
  lastJobStatus: null,
  lastJobFinishedAt: null,
  consecutiveDegradedOrFailedJobs: 0,
  busy: false,
};

function baseHealthResponse({ databaseOk, heartbeatRow, pauseValue, now }) {
  const deployPaused = pauseValue === true || Boolean(pauseValue && pauseValue.paused === true);
  if (!databaseOk) {
    return response(503, "error", "database_unavailable", "unknown", deployPaused, "unknown", now, EMPTY_DIAGNOSTICS);
  }

  const value = heartbeatRow?.value;
  if (!heartbeatRow || !value || typeof value !== "object") {
    return response(503, "error", "heartbeat_absent", "offline", deployPaused, "absent", now, EMPTY_DIAGNOSTICS);
  }

  const heartbeatAt = heartbeatTimestampMs(heartbeatRow);
  if (!Number.isFinite(heartbeatAt)) {
    return response(503, "error", "heartbeat_malformed", "unknown", deployPaused, "unknown", now, EMPTY_DIAGNOSTICS);
  }

  const workerKind = value.worker_kind === "local" || value.worker_kind === "fly" ? value.worker_kind : null;
  const lastPollAt = epochMs(value.last_poll_at);
  const lastPollAgeSec = Number.isFinite(lastPollAt) ? Math.max(0, Math.round((now - lastPollAt) / 1000)) : null;
  const finishedAtRaw = epochMs(value.last_job_finished_at);
  const streak = Math.max(0, Math.trunc(Number(value.consecutive_degraded_or_failed_jobs) || 0));
  const rawWork = value.active_work;
  const startedAt = epochMs(rawWork?.started_at);
  const hasActiveWork = Boolean(rawWork)
    && typeof rawWork === "object"
    && (rawWork.kind === "job"
      || rawWork.kind === "scraper"
      || rawWork.kind === "competitor_check"
      || rawWork.kind === "product_intel"
      || rawWork.kind === "prediction_checkpoint")
    && Number.isFinite(startedAt);
  // The main loop runs jobs and scrapes inline, so last_poll_at stops moving
  // while work is active. A fresh heartbeat plus work inside its own hard
  // deadline is busy, not dead. `active_work.hard_timeout_sec` is authoritative;
  // old rows fall back to job_hard_timeout_sec, then to a per-kind default.
  const explicitTimeout = Number(rawWork?.hard_timeout_sec);
  const legacyTimeout = Number(value.job_hard_timeout_sec);
  const fallbackTimeout = rawWork?.kind === "scraper"
    ? DEFAULT_SCRAPER_HARD_TIMEOUT_SEC
    : rawWork?.kind === "competitor_check"
      ? DEFAULT_COMPETITOR_CHECK_HARD_TIMEOUT_SEC
      : rawWork?.kind === "product_intel"
        ? DEFAULT_PRODUCT_INTEL_HARD_TIMEOUT_SEC
        : rawWork?.kind === "prediction_checkpoint"
          ? DEFAULT_PREDICTION_CHECKPOINT_HARD_TIMEOUT_SEC
          : DEFAULT_JOB_HARD_TIMEOUT_SEC;
  const timeoutSec = Number.isFinite(explicitTimeout) && explicitTimeout > 0
    ? explicitTimeout
    : Number.isFinite(legacyTimeout) && legacyTimeout > 0
      ? legacyTimeout
      : fallbackTimeout;
  const hardTimeoutMs = Math.min(timeoutSec, MAX_ACTIVE_WORK_TIMEOUT_SEC) * 1000;
  const busy = hasActiveWork && now >= startedAt && now - startedAt <= hardTimeoutMs + ACTIVE_WORK_GRACE_MS;
  const extra = {
    workerKind,
    lastPollAgeSec,
    lastJobStatus: typeof value.last_job_status === "string" ? value.last_job_status : null,
    lastJobFinishedAt: Number.isFinite(finishedAtRaw) ? new Date(finishedAtRaw).toISOString() : null,
    consecutiveDegradedOrFailedJobs: streak,
    busy,
  };

  const age = now - heartbeatAt;
  if (age < 0 || age > HEARTBEAT_STALE_MS) {
    return response(503, "error", "heartbeat_stale", "offline", deployPaused, "stale", now, extra);
  }
  // Old heartbeat rows (written before last_poll_at existed) keep the previous
  // behaviour: a fresh heartbeat alone means online. A busy worker is exempt
  // from the poll-stall rule until its own hard deadline expires.
  if (Number.isFinite(lastPollAt) && now - lastPollAt > POLL_STALL_MS && !busy) {
    return response(503, "error", "poll_loop_stalled", "offline", deployPaused, "fresh", now, extra);
  }
  const online = value.system_status === "SYSTEM ONLINE" && value.status === "200 OK";
  if (!online) return response(503, "error", "worker_unavailable", "offline", deployPaused, "fresh", now, extra);
  if (streak >= RECENT_JOB_FAILURE_STREAK) {
    return response(200, "degraded", "recent_jobs_failing", "online", deployPaused, "fresh", now, extra);
  }
  if (deployPaused) return response(200, "degraded", "deployment_paused", "online", true, "fresh", now, extra);
  return response(200, "ok", "ready", "online", false, "fresh", now, extra);
}

function normalizeQueue(queue) {
  const count = (value) => Math.max(0, Number(value) || 0);
  const analysisQueued = count(queue?.analysisQueued);
  const analysisRunning = count(queue?.analysisRunning);
  const scraperQueued = count(queue?.scraperQueued);
  const scraperRunning = count(queue?.scraperRunning);
  // RUN 11 / F-22: competitor checks are work too. Older payloads have no check
  // fields, so they default to 0 and the totals fall back to the two known queues.
  const checkQueued = count(queue?.checkQueued);
  const checkRunning = count(queue?.checkRunning);
  // CHECKPOINT 17: Product Intel store jobs run on the same worker and are the
  // same kind of work for the badge. Old payloads have no fields, so they are 0.
  const productIntelQueued = count(queue?.productIntelQueued);
  const productIntelRunning = count(queue?.productIntelRunning);
  return {
    analysisQueued,
    analysisRunning,
    scraperQueued,
    scraperRunning,
    checkQueued,
    checkRunning,
    productIntelQueued,
    productIntelRunning,
    // The standby decision reads these sums, so one code path can never forget a
    // queue that normalizeQueue already knows about.
    queuedTotal: analysisQueued + scraperQueued + checkQueued + productIntelQueued,
    runningTotal: analysisRunning + scraperRunning + checkRunning + productIntelRunning,
    oldestQueuedAt: queue?.oldestQueuedAt || null,
  };
}

function isCleanIdle(heartbeatValue) {
  // The worker writes this marker as its FINAL heartbeat after a deliberate idle
  // exit. It is the only signal that separates "stopped on purpose" from "died".
  if (!heartbeatValue || typeof heartbeatValue !== "object") return false;
  return heartbeatValue.clean_exit === true
    || heartbeatValue.system_status === "SYSTEM STANDBY";
}

function attachOnDemand(result, onDemandWorker, queue, now, heartbeatValue, wakeLimitReached = false) {
  if (!onDemandWorker) return result;
  const q = normalizeQueue(queue);
  const age = q.oldestQueuedAt
    ? Math.max(0, Math.round((now - Date.parse(q.oldestQueuedAt)) / 1000))
    : 0;
  const fresh = result.body.heartbeatFreshness === "fresh";
  const workerOnline = result.body.worker === "online";
  const queued = q.queuedTotal > 0;
  // A video job and a competitor scan are different display states, so they stay
  // separate counts; a competitor check and a Product Intel store are scan-like
  // work (F-22 / CHECKPOINT 17).
  const activeJob = q.analysisRunning > 0;
  const scanRunning = q.scraperRunning + q.checkRunning + q.productIntelRunning > 0;
  const wakeLimitHit = Boolean(wakeLimitReached && queued && !fresh && !activeJob && !scanRunning);

  // Standby: the machine exited on purpose and there is provably no work. The
  // queue must be KNOWN (a failed queue query cannot prove "nothing queued"), the
  // worker must not be online, and the final heartbeat must carry the clean-exit
  // marker. This is a healthy idle state, so it answers 200 instead of the 503
  // that an uptime monitor would read as an outage.
  const cleanIdle = Boolean(queue)
    && isCleanIdle(heartbeatValue)
    && !workerOnline
    && !queued
    && !q.runningTotal
    && !scanRunning;

  if (cleanIdle) {
    return {
      ...result,
      statusCode: 200,
      body: {
        ...result.body,
        status: "ok",
        reason: "clean_idle_exit",
        worker: "standby",
        onDemandWorker: true,
        queue: { ...q, queuedAgeSec: age },
        displayState: "standby",
      },
    };
  }

  let displayState;
  if (!queue) {
    displayState = fresh && workerOnline ? "online" : "problem";
  } else if (activeJob && !fresh) {
    displayState = "problem";
  } else if (queued && !fresh && age > STALE_QUEUE_PROBLEM_SEC) {
    displayState = "problem";
  } else if (wakeLimitHit) {
    displayState = "problem";
  } else if (queued && !fresh) {
    displayState = "starting";
  } else if (scanRunning && !fresh) {
    displayState = "scan_running";
  } else if (fresh && workerOnline) {
    if (result.body.status === "degraded") {
      displayState = "degraded";
    } else {
      // A fresh heartbeat with a job inside its own hard deadline is busy, not
      // offline and not merely online: the poll loop is inside the job.
      displayState = result.body.busy ? "busy" : "online";
    }
  } else if (fresh) {
    displayState = "problem";
  } else if (!queued && !activeJob && !scanRunning && result.body.heartbeatFreshness === "absent") {
    // No heartbeat has ever been written: the worker has not run yet. That is an
    // idle deployment, not a failure. A STALE heartbeat without the clean-exit
    // marker is different: it ran and stopped answering, so it stays a problem.
    displayState = "standby";
  } else if (!queued && !activeJob && !scanRunning) {
    displayState = "problem";
  } else {
    displayState = "starting";
  }

  // RUN 15 / F2-06: a deliberate deploy drain is not an incident. The HTTP status and
  // `reason` stay exactly as they were (API consumers are unaffected); only the DISPLAY
  // state says what is really happening, and only when nothing worse already applies -
  // a paused system with a dead worker must still read "problem", not "paused".
  if (displayState === "degraded" && result.body.reason === "deployment_paused") {
    displayState = "paused";
  }

  return {
    ...result,
    body: {
      ...result.body,
      onDemandWorker: true,
      queue: { ...q, queuedAgeSec: age },
      displayState,
      ...(wakeLimitHit ? { wakeLimitReached: true, message: WAKE_LIMIT_MESSAGE } : {}),
    },
  };
}

export function evaluateCheckpointSchedulerHealth(checkpointScheduler, now = Date.now()) {
  if (!checkpointScheduler || checkpointScheduler.installed !== true) {
    return null;
  }
  const tickMs = Date.parse(checkpointScheduler.lastTickAt || "");
  const cronMs = Date.parse(checkpointScheduler.lastCronRunAt || "");
  const hasRecentCron = Number.isFinite(cronMs) && now >= cronMs && now - cronMs <= CHECKPOINT_TICK_STALE_MS;
  const hasRecentTick = Number.isFinite(tickMs) && now >= tickMs && now - tickMs <= CHECKPOINT_TICK_STALE_MS;

  let status = "ok";
  let reason = "ok";
  if (
    hasRecentCron
    && now - cronMs > CHECKPOINT_TICK_DELIVERY_GRACE_MS
    && (!Number.isFinite(tickMs) || tickMs < cronMs)
  ) {
    status = "degraded";
    reason = "tick_not_delivered";
  } else if (!hasRecentTick) {
    status = "degraded";
    reason = "no_recent_tick";
  } else if (checkpointScheduler.lastWakeAttempted && checkpointScheduler.lastWakeOk === false) {
    status = "degraded";
    reason = "worker_wake_failed";
  }

  return {
    status,
    reason,
    lastTickAt: checkpointScheduler.lastTickAt || null,
    lastWakeAttempted: Boolean(checkpointScheduler.lastWakeAttempted),
    lastWakeOk: checkpointScheduler.lastWakeOk ?? null,
    lastWakeReason: checkpointScheduler.lastWakeReason || null,
  };
}

export function buildHealthResponse({
  databaseOk,
  heartbeatRow,
  pauseValue,
  now = Date.now(),
  onDemandWorker = false,
  queue = null,
  wakeLimitReached = false,
  wakeWarning = null,
  checkpointScheduler = null,
}) {
  const base = baseHealthResponse({ databaseOk, heartbeatRow, pauseValue, now });
  const schedulerDiag = evaluateCheckpointSchedulerHealth(checkpointScheduler, now);
  const result = attachOnDemand(
    { ...base, body: { ...base.body, wakeWarning } },
    onDemandWorker,
    queue,
    now,
    heartbeatRow?.value,
    wakeLimitReached,
  );
  if (!schedulerDiag) return result;
  return {
    ...result,
    body: {
      ...result.body,
      checkpointScheduler: schedulerDiag,
    },
  };
}

import { WAKE_LIMIT_MESSAGE } from "./wakeAttemptStore.js";

export const HEALTH_CONTRACT_VERSION = 1;
export const HEARTBEAT_STALE_MS = 120_000;
export const STALE_QUEUE_PROBLEM_SEC = 180;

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

const response = (statusCode, status, reason, worker, deployPaused, heartbeatFreshness, now) => ({
  statusCode,
  body: {
    version: HEALTH_CONTRACT_VERSION,
    status,
    reason,
    worker,
    deployPaused,
    heartbeatFreshness,
    timestamp: new Date(now).toISOString(),
  },
});

function baseHealthResponse({ databaseOk, heartbeatRow, pauseValue, now }) {
  const deployPaused = pauseValue === true || Boolean(pauseValue && pauseValue.paused === true);
  if (!databaseOk) return response(503, "error", "database_unavailable", "unknown", deployPaused, "unknown", now);
  if (!heartbeatRow || !heartbeatRow.value || typeof heartbeatRow.value !== "object") {
    return response(503, "error", "heartbeat_absent", "offline", deployPaused, "absent", now);
  }

  const heartbeatAt = heartbeatTimestampMs(heartbeatRow);
  if (!Number.isFinite(heartbeatAt)) {
    return response(503, "error", "heartbeat_malformed", "unknown", deployPaused, "unknown", now);
  }

  const age = now - heartbeatAt;
  if (age < 0 || age > HEARTBEAT_STALE_MS) {
    return response(503, "error", "heartbeat_stale", "offline", deployPaused, "stale", now);
  }
  const online = heartbeatRow.value.system_status === "SYSTEM ONLINE" && heartbeatRow.value.status === "200 OK";
  if (!online) return response(503, "error", "worker_unavailable", "offline", deployPaused, "fresh", now);
  if (deployPaused) return response(200, "degraded", "deployment_paused", "online", true, "fresh", now);
  return response(200, "ok", "ready", "online", false, "fresh", now);
}

function normalizeQueue(queue) {
  const count = (value) => Math.max(0, Number(value) || 0);
  return {
    analysisQueued: count(queue?.analysisQueued),
    analysisRunning: count(queue?.analysisRunning),
    scraperQueued: count(queue?.scraperQueued),
    scraperRunning: count(queue?.scraperRunning),
    oldestQueuedAt: queue?.oldestQueuedAt || null,
  };
}

function attachOnDemand(result, onDemandWorker, queue, now, wakeLimitReached = false) {
  if (!onDemandWorker) return result;
  const q = normalizeQueue(queue);
  const age = q.oldestQueuedAt
    ? Math.max(0, Math.round((now - Date.parse(q.oldestQueuedAt)) / 1000))
    : 0;
  const fresh = result.body.heartbeatFreshness === "fresh";
  const workerOnline = result.body.worker === "online";
  const queued = q.analysisQueued + q.scraperQueued > 0;
  const activeJob = q.analysisRunning > 0;
  const scanRunning = q.scraperRunning > 0;
  const wakeLimitHit = Boolean(wakeLimitReached && queued && !fresh && !activeJob && !scanRunning);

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
    displayState = result.body.status === "degraded" ? "degraded" : "online";
  } else if (fresh) {
    displayState = "problem";
  } else if (!queued && !activeJob && !scanRunning) {
    displayState = "standby";
  } else {
    displayState = "starting";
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

export function buildHealthResponse({
  databaseOk,
  heartbeatRow,
  pauseValue,
  now = Date.now(),
  onDemandWorker = false,
  queue = null,
  wakeLimitReached = false,
}) {
  return attachOnDemand(
    baseHealthResponse({ databaseOk, heartbeatRow, pauseValue, now }),
    onDemandWorker,
    queue,
    now,
    wakeLimitReached,
  );
}

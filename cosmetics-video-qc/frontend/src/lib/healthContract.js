export const HEALTH_CONTRACT_VERSION = 1;
export const HEARTBEAT_STALE_MS = 120_000;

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

export function buildHealthResponse({ databaseOk, heartbeatRow, pauseValue, now = Date.now() }) {
  const deployPaused = pauseValue === true || Boolean(pauseValue && pauseValue.paused === true);
  if (!databaseOk) return response(503, "error", "database_unavailable", "unknown", deployPaused, "unknown", now);
  if (!heartbeatRow || !heartbeatRow.value || typeof heartbeatRow.value !== "object") {
    return response(503, "error", "heartbeat_absent", "offline", deployPaused, "absent", now);
  }

  const updatedAt = Date.parse(heartbeatRow.updated_at || "");
  const rawTimestamp = Number(heartbeatRow.value.timestamp);
  const payloadTimestamp = Number.isFinite(rawTimestamp)
    ? (rawTimestamp > 1e11 ? rawTimestamp : rawTimestamp * 1000)
    : NaN;
  const candidates = [updatedAt, payloadTimestamp].filter(Number.isFinite);
  if (!candidates.length) return response(503, "error", "heartbeat_malformed", "unknown", deployPaused, "unknown", now);

  const age = now - Math.max(...candidates);
  if (age < 0 || age > HEARTBEAT_STALE_MS) {
    return response(503, "error", "heartbeat_stale", "offline", deployPaused, "stale", now);
  }
  const online = heartbeatRow.value.system_status === "SYSTEM ONLINE" && heartbeatRow.value.status === "200 OK";
  if (!online) return response(503, "error", "worker_unavailable", "offline", deployPaused, "fresh", now);
  if (deployPaused) return response(200, "degraded", "deployment_paused", "online", true, "fresh", now);
  return response(200, "ok", "ready", "online", false, "fresh", now);
}

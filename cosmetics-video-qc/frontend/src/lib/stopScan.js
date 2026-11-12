export const ACTIVE_SCAN_STATUSES = ["queued", "running"];

export function isActiveScanStatus(status) {
  return ACTIVE_SCAN_STATUSES.includes(String(status || "").trim().toLowerCase());
}

export function parseScanDetails(value) {
  if (!value) return {};
  let parsed = value;
  if (typeof value === "string") {
    try {
      parsed = JSON.parse(value);
    } catch {
      return {};
    }
  }
  return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
}

export function validateStopRequest(body) {
  const runId = typeof body?.runId === "string" ? body.runId.trim() : "";
  if (!runId) return { error: "runId is required" };
  return { runId };
}

export function buildCancelDetails(existing, user, now = Date.now()) {
  return {
    ...parseScanDetails(existing),
    cancel_requested: true,
    cancel_requested_at: new Date(now).toISOString(),
    cancel_requested_by: user?.email || user?.id || "unknown",
  };
}

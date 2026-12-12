/**
 * Classify a YouTube Data API v3 key check. Pure and dependency-free so it is unit
 * tested and shared by the Settings "Test key" route. Never contains the key.
 */
export function classifyYoutubeKeyResponse({ missing = false, network = false, status = 0, payload = null } = {}) {
  if (missing) return { ok: false, status: "missing", message: "No YouTube API key is set." };
  if (network) return { ok: false, status: "network", message: "Could not reach YouTube. Try again." };
  if (status === 200) return { ok: true, status: "ok", message: "Key works (1 quota unit used)." };
  const reason = String(payload?.error?.errors?.[0]?.reason || "");
  if (["quotaExceeded", "dailyLimitExceeded", "rateLimitExceeded"].includes(reason)) {
    return { ok: false, status: "quota", message: "Key is valid but today's quota is used up." };
  }
  if (status === 400 || status === 403) {
    return { ok: false, status: "invalid", message: "YouTube rejected the key (invalid, restricted, or API not enabled)." };
  }
  return { ok: false, status: "error", message: `YouTube answered HTTP ${status || "error"}.` };
}

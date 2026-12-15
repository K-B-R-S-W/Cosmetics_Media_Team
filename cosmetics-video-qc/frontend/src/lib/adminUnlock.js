/**
 * What the Settings "Admin Password Required" screen should say for each answer of
 * GET /api/settings/keys. A wrong key is HTTP 403 and is not a server error.
 */
export function unlockOutcome(status, retryAfterSec) {
  if (status === 403) return { kind: "wrong" };
  if (status === 429) {
    const wait = Math.max(1, Number(retryAfterSec) || 60);
    return { kind: "blocked", message: `Too many attempts. Try again in ${wait} second${wait === 1 ? "" : "s"}.` };
  }
  if (status === 503) {
    return { kind: "error", message: "Admin unlock is unavailable right now. Check ADMIN_OVERRIDE_KEY (12+ characters) and the database." };
  }
  return { kind: "error", message: "Server error. Please try again." };
}

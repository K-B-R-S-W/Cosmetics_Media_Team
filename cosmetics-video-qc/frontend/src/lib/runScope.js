// RUN 2 / W5: the scope key, built exactly as backend/competitors/run_scope.py.
//
// A scope key names one unit of scraper work. The Python enqueue paths and this
// helper must produce the same string for the same work, otherwise the partial
// unique index in migration 028 refuses a row one of them considers new.

export const RUN_TYPE_ALIASES = { competitor: "competitor_posts" };

const UNSAFE = /[^a-z0-9_-]+/g;

export function canonicalRunType(runType) {
  const value = String(runType ?? "").trim().toLowerCase();
  return RUN_TYPE_ALIASES[value] || value;
}

export function canonicalPlatform(platform) {
  const value = String(platform ?? "").trim().toLowerCase();
  return value || "all";
}

export function canonicalTarget(target) {
  const value = String(target ?? "").trim().toLowerCase().replace(/^@/, "");
  return value || "all";
}

function safe(value, limit = 80) {
  const cleaned = value.replace(UNSAFE, "-").replace(/^-+|-+$/g, "");
  return (cleaned || "all").slice(0, limit);
}

function daysInt(days) {
  if (days === null || days === undefined || typeof days === "boolean") return null;
  const value = Number(days);
  if (!Number.isFinite(value)) return null;
  const whole = Math.trunc(value);
  return whole > 0 ? whole : null;
}

export function scopeKey(runType, platform = "all", target = "all", days = null) {
  const parts = [
    safe(canonicalRunType(runType)),
    safe(canonicalPlatform(platform)),
    safe(canonicalTarget(target)),
  ];
  const window = daysInt(days);
  if (window !== null) parts.push(String(window));
  return parts.join(":");
}

export function detailsWithScope(details, key) {
  return { ...(details && typeof details === "object" ? details : {}), scope_key: key };
}

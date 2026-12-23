/** The recommended maximum length per platform when Settings has no value (seconds). */
export const DEFAULT_DURATION_LIMIT_SEC = 180;
export const DEFAULT_DURATION_LIMIT_TEXT = `${DEFAULT_DURATION_LIMIT_SEC}s max`;

/**
 * Seconds in a Settings limit: "180s max", "180", "3 min" and "3:00" are all understood.
 * Mirrors `_seconds_from_text` in backend/agents/rules_compat.py. Null when unreadable.
 */
export function limitSeconds(value) {
  const text = String(value ?? "").trim().toLowerCase();
  const clock = text.match(/^(\d+):([0-5]\d)(?!\d)/);
  if (clock) return Number(clock[1]) * 60 + Number(clock[2]) || null;
  const minutes = text.match(/^(\d+(?:\.\d+)?)\s*(?:m|mins?|minutes?)(?![a-z])/);
  if (minutes) return Math.round(Number(minutes[1]) * 60) || null;
  const seconds = text.match(/^\d+(?:\.\d+)?/);
  return seconds ? Math.round(Number(seconds[0])) || null : null;
}

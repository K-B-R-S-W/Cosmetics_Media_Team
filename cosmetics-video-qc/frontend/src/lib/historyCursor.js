// RUN 2 / W4: keyset cursor for the history list.
//
// The cursor is the last row's (created_at, id) tuple. `created_at` is not
// unique, so a plain offset duplicates or skips rows when two reports share a
// timestamp; the tuple is stable and also covers ties.

export const HISTORY_PAGE_SIZE = 50;

/** A cursor is `<created_at>_<id>`, URL-safe and reversible without JSON. */
export function encodeCursor(createdAt, id) {
  if (!createdAt || !id) return null;
  return `${createdAt}_${id}`;
}

export function encodeHistoryCursor(rows, limit) {
  if (!Array.isArray(rows) || rows.length < limit) return null;
  const last = rows[rows.length - 1];
  if (!last) return null;
  return encodeCursor(last.created_at, last.id);
}

export function decodeHistoryCursor(value) {
  const raw = String(value || "").trim();
  if (!raw) return null;
  // The timestamp contains no underscore, so the LAST underscore separates the id.
  const splitAt = raw.lastIndexOf("_");
  if (splitAt <= 0 || splitAt === raw.length - 1) return null;
  const createdAt = raw.slice(0, splitAt);
  const id = raw.slice(splitAt + 1);
  if (!createdAt || !id) return null;
  if (Number.isNaN(Date.parse(createdAt))) return null;
  return { createdAt, id };
}

/**
 * Build the PostgREST filter for "after this cursor" in descending order.
 *
 * Kept as a pure function so the tie behaviour is testable without a database.
 */
export function cursorFilter(cursor) {
  if (!cursor) return null;
  return `created_at.lt.${cursor.createdAt},and(created_at.eq.${cursor.createdAt},id.lt.${cursor.id})`;
}

/**
 * Apply the cursor to an in-memory page, mirroring the SQL predicate. Used by the
 * tests to prove no row is lost or duplicated when several share created_at.
 */
export function pageAfterCursor(rows, cursor, limit = HISTORY_PAGE_SIZE) {
  const ordered = [...(rows || [])].sort((a, b) => {
    const byDate = String(b.created_at).localeCompare(String(a.created_at));
    if (byDate !== 0) return byDate;
    return String(b.id).localeCompare(String(a.id));
  });
  const filtered = cursor
    ? ordered.filter((row) => {
        const date = String(row.created_at);
        if (date < cursor.createdAt) return true;
        if (date > cursor.createdAt) return false;
        return String(row.id) < cursor.id;
      })
    : ordered;
  return filtered.slice(0, limit);
}

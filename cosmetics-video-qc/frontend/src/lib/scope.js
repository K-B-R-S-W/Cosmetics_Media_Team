/**
 * P31 — Ours / Competitors scope, decided on the SERVER.
 *
 * A row is ours when its competitor name (trimmed, lowercased) matches a competitors row
 * with is_own = true. The client never filters a page; it sends scope= and renders what
 * comes back, so totals and badges describe the whole scope, not the loaded page.
 */

export const SCOPES = Object.freeze(["all", "own", "competitors"]);

export function normalizeScope(value) {
  const scope = String(value ?? "").trim().toLowerCase();
  return SCOPES.includes(scope) ? scope : "all";
}

export function normalizeName(value) {
  return String(value ?? "").trim().replace(/\s+/g, " ").toLowerCase();
}

export function ownNameSet(names = []) {
  return new Set((names || []).map(normalizeName).filter(Boolean));
}

export function rowIsOwn(row, ownSet) {
  return ownSet.has(normalizeName(row?.competitor_name ?? row?.competitor));
}

/** Filter DB-shaped rows by scope; `ownSet` is the lowercased set of is_own brands. */
export function scopeRows(rows = [], scope = "all", ownSet = new Set()) {
  const wanted = normalizeScope(scope);
  if (wanted === "all") return [...rows];
  return rows.filter((row) => (wanted === "own" ? rowIsOwn(row, ownSet) : !rowIsOwn(row, ownSet)));
}

/** Counts per platform for the rows in the current scope. */
export function groupCounts(rows = []) {
  const counts = {};
  for (const row of rows || []) {
    const name = String(row?.competitor_name ?? row?.competitor ?? "").trim();
    if (!name) continue;
    counts[name] = (counts[name] || 0) + 1;
  }
  return counts;
}

export function platformCountsFor(rows = []) {
  const counts = {};
  for (const row of rows || []) {
    const platform = String(row?.platform || "").toLowerCase();
    if (!platform) continue;
    counts[platform] = (counts[platform] || 0) + 1;
  }
  return counts;
}

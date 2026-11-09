/**
 * Competitor picker state (P4.1 A2 follow-up).
 *
 * The page needs "one, several or all" competitors for Check progress and the same
 * control as a filter on the ads view. The selection is a plain object so the trigger
 * label, the API payload and the grouping can be unit-tested without React:
 *
 *     { all: true, ids: [] }          -> every competitor (the default)
 *     { all: false, ids: ["c1","c3"] } -> an explicit subset
 *
 * "All" is sent to the API as an empty id list, which is exactly what the check route
 * already means by "no selection".
 */

import { perSourceCounts, platformRank } from "./adVisibility.js";

export const ALL_COMPETITORS_LABEL = "All competitors";
export const SEARCH_THRESHOLD = 8;

export function allSelection() {
  return { all: true, ids: [] };
}

export function noSelection() {
  return { all: false, ids: [] };
}

export function isAllSelected(selection) {
  return Boolean(selection?.all);
}

/** Ids of the options (in option order, deduplicated). */
function optionIds(options = []) {
  const seen = new Set();
  const ids = [];
  for (const option of options) {
    const id = String(option?.id ?? "");
    if (!id || seen.has(id)) continue;
    seen.add(id);
    ids.push(id);
  }
  return ids;
}

export function selectedIds(selection, options = []) {
  if (isAllSelected(selection)) return optionIds(options);
  const known = new Set(optionIds(options));
  const wanted = (selection?.ids || []).map(String).filter((id) => known.size === 0 || known.has(id));
  // Keep option order, not click order, so the list and the payload are stable.
  return optionIds(options).filter((id) => wanted.includes(id));
}

export function selectedCount(selection, options = []) {
  return selectedIds(selection, options).length;
}

export function selectedNames(selection, options = []) {
  const ids = new Set(selectedIds(selection, options));
  return options.filter((option) => ids.has(String(option.id))).map((option) => option.name);
}

/** What the trigger says: All competitors / one name / "3 of 12 competitors" / None. */
export function selectionLabel(selection, options = []) {
  if (isAllSelected(selection)) return ALL_COMPETITORS_LABEL;
  const names = selectedNames(selection, options);
  if (names.length === 0) return "No competitor selected";
  if (names.length === 1) return names[0];
  return `${names.length} of ${options.length} competitors`;
}

/** The payload the check route expects: empty means "all". */
export function selectionPayload(selection) {
  return isAllSelected(selection) ? [] : [...(selection?.ids || [])];
}

/**
 * Toggle one competitor. Toggling inside "All" starts from the full list and removes
 * the clicked one; ticking the last missing one goes back to "All".
 */
export function toggleSelection(selection, id, options = []) {
  const target = String(id ?? "");
  if (!target) return selection;
  const ids = optionIds(options);
  if (isAllSelected(selection)) {
    const remaining = ids.filter((value) => value !== target);
    return remaining.length === ids.length ? selection : { all: false, ids: remaining };
  }
  const current = new Set((selection?.ids || []).map(String));
  if (current.has(target)) current.delete(target);
  else current.add(target);
  if (ids.length && ids.every((value) => current.has(value))) return allSelection();
  return { all: false, ids: ids.filter((value) => current.has(value)) };
}

export function toggleAll(selection, options = []) {
  return isAllSelected(selection) ? noSelection() : allSelection();
}

/** Search appears only when the list is long enough to need it. */
export function showSearch(options = []) {
  return options.length > SEARCH_THRESHOLD;
}

/** Case-insensitive name filter for the search box. */
export function filterOptions(options = [], query = "") {
  const needle = String(query || "").trim().toLowerCase();
  if (!needle) return [...options];
  return options.filter((option) => String(option?.name || "").toLowerCase().includes(needle));
}

/**
 * ONE option list for the picker (P4.2 STEP 3).
 *
 * `/api/competitors/check` returns one row per platform profile, so a brand with a
 * Facebook and an Instagram row appears twice (16 rows for 14 brands) and ticking a
 * duplicated brand looked like it did nothing. The check options and the brands seen in
 * the ads are merged here by NAME (case-insensitive), keeping one id per brand (the
 * check row wins, because the check route expands a brand to all of its platform rows)
 * and the number of ads each brand has.
 */
export function mergeCompetitorOptions(checkOptions = [], adOptions = []) {
  const merged = new Map();
  const upsert = (option, source) => {
    const name = String(option?.name || "").trim();
    if (!name) return;
    const key = name.toLowerCase();
    const ads = Number(option?.ads) || 0;
    const existing = merged.get(key);
    if (!existing) {
      merged.set(key, { id: String(option?.id ?? name), name, ads, fromCheck: source === "check" });
      return;
    }
    existing.ads = Math.max(existing.ads, ads);
    if (source === "check" && !existing.fromCheck) {
      existing.id = String(option?.id ?? existing.id);
      existing.fromCheck = true;
    }
  };
  for (const option of checkOptions) upsert(option, "check");
  for (const option of adOptions) upsert(option, "ads");
  return [...merged.values()]
    .map(({ id, name, ads }) => ({ id, name, ads }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** The label of the Check progress button: the count of the current selection. */
export function checkButtonLabel(selection, options = []) {
  if (isAllSelected(selection)) return `Check progress (all ${options.length})`;
  const count = selectedCount(selection, options);
  if (count === 0) return "Check progress (none)";
  return `Check progress (${count})`;
}

/**
 * Ads grouped by competitor for the ads view: one heading per brand with its ad count,
 * brands in name order, ads grouped by source in the fixed Meta -> TikTok -> Google order
 * (P9 STEP 1) and newest first inside each source, so the "n / N" slider reaches every ad.
 */
export function groupAdsByCompetitor(ads = []) {
  const groups = new Map();
  for (const ad of ads) {
    const name = String(ad?.competitor || "Unknown competitor");
    if (!groups.has(name)) groups.set(name, []);
    groups.get(name).push(ad);
  }
  return [...groups.entries()]
    .map(([competitor, items]) => ({
      competitor,
      count: items.length,
      sources: perSourceCounts(items),
      ads: [...items].sort((a, b) => {
        const bySource = platformRank(a.platform) - platformRank(b.platform);
        if (bySource !== 0) return bySource;
        return String(b.startDate || b.firstShown || "").localeCompare(String(a.startDate || a.firstShown || ""));
      }),
    }))
    .sort((a, b) => a.competitor.localeCompare(b.competitor));
}

/** Filter the ads to the picked competitors (an "All" selection changes nothing). */
export function filterAdsBySelection(ads = [], selection, options = []) {
  if (isAllSelected(selection)) return [...ads];
  const names = new Set(selectedNames(selection, options).map((name) => name.toLowerCase()));
  if (names.size === 0) return [];
  return ads.filter((ad) => names.has(String(ad?.competitor || "").toLowerCase()));
}

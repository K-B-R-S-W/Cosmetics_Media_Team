/**
 * P24 — the Settings > Tracked Competitors brand view.
 *
 * The table stores one row per (platform, handle). A brand can therefore have several rows
 * per platform after a link change (the old link is deactivated, never deleted, P21/P24).
 * This module chooses exactly ONE row per (brand, platform) and builds one brand object,
 * so the UI shows a stable, honest state:
 *
 *   preference: is_active, then newest verified_at/updated_at, then created_at, then id
 *   superseded inactive duplicates are ignored when an active row exists
 *   a platform with only inactive rows is still shown (deactivated)
 *   the brand id is the OLDEST row's id, so it does not change after an upsert
 */

export function normalizeBrandName(value) {
  return String(value ?? "").trim().replace(/\s+/g, " ").toLowerCase();
}

function time(value) {
  const parsed = Date.parse(value || "");
  return Number.isFinite(parsed) ? parsed : 0;
}

/** Newest update timestamp a row has (verified_at, updated_at, created_at). */
function freshness(row) {
  return Math.max(time(row?.verified_at), time(row?.updated_at), time(row?.created_at));
}

function rowRank(row) {
  return [
    row?.is_active ? 1 : 0,
    time(row?.verified_at),
    time(row?.updated_at),
    time(row?.created_at),
    String(row?.id || ""),
  ];
}

function compareRows(a, b) {
  const left = rowRank(a);
  const right = rowRank(b);
  for (let index = 0; index < left.length; index += 1) {
    if (left[index] === right[index]) continue;
    if (typeof left[index] === "number") return right[index] - left[index];
    return String(left[index]) < String(right[index]) ? -1 : 1;
  }
  return 0;
}

/** The row to show for one platform: active wins, then the newest, then the lowest id. */
export function pickPlatformRow(rows = []) {
  const list = (rows || []).filter(Boolean);
  if (!list.length) return null;
  return [...list].sort(compareRows)[0];
}

function oldestRow(rows = []) {
  return [...(rows || [])].filter(Boolean).sort((a, b) => {
    const byCreated = time(a?.created_at) - time(b?.created_at);
    if (byCreated !== 0) return byCreated;
    return String(a?.id || "") < String(b?.id || "") ? -1 : 1;
  })[0] || null;
}

/**
 * Build one brand entry per name from raw competitors rows (already scope-filtered).
 * Pure: the route and the tests share it.
 */
export function buildBrandViews(rows = [], { isOwn = false } = {}) {
  const groups = new Map();
  for (const row of rows || []) {
    const key = normalizeBrandName(row?.name);
    if (!key) continue;
    // A link the user cleared (see REMOVED_PREFIX in competitorStore.js) is not shown.
    if (String(row?.platform || "").startsWith("removed:")) continue;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(row);
  }

  const brands = [];
  for (const [key, brandRows] of groups) {
    const byPlatform = new Map();
    for (const row of brandRows) {
      const platform = String(row?.platform || "").toLowerCase();
      if (!platform) continue;
      if (!byPlatform.has(platform)) byPlatform.set(platform, []);
      byPlatform.get(platform).push(row);
    }

    const chosen = [];
    for (const platformRows of byPlatform.values()) {
      chosen.push(pickPlatformRow(platformRows));
    }
    if (!chosen.length) continue;

    const oldest = oldestRow(brandRows);
    const first = oldest || brandRows[0];
    const linkFor = (platform) => {
      const row = chosen.find((entry) => String(entry?.platform || "").toLowerCase() === platform);
      return row ? (row.profile_url || row.handle || "") : "";
    };
    const firstValue = (field) => {
      const ordered = [...brandRows].sort((a, b) => time(a?.created_at) - time(b?.created_at));
      const found = ordered.find((row) => {
        const value = row?.[field];
        return Array.isArray(value) ? value.length > 0 : Boolean(String(value || "").trim());
      });
      return found ? found[field] : (Array.isArray(first?.[field]) ? [] : "");
    };

    brands.push({
      id: String(first?.id || ""),
      name: first?.name || brandRows[0]?.name || "",
      instagram_handle: linkFor("instagram"),
      tiktok_handle: linkFor("tiktok"),
      facebook_url: linkFor("facebook"),
      youtube_url: linkFor("youtube"),
      profile_url: chosen[0]?.profile_url || chosen[0]?.handle || "",
      website_domain: String(firstValue("website_domain") || ""),
      alternate_domains: firstValue("alternate_domains") || [],
      search_keywords: firstValue("search_keywords") || [],
      verified_at: chosen.reduce(
        (latest, row) => (time(row?.verified_at) > time(latest) ? row.verified_at : latest),
        null,
      ),
      // A brand is on only when every platform row it shows is active.
      active: chosen.every((row) => row?.is_active) ? 1 : 0,
      // True while at least one platform is on: one platform off alone does not switch
      // the brand off (the rest of the system uses the same rule).
      any_active: chosen.some((row) => row?.is_active) ? 1 : 0,
      // Migration 072 switches. A missing column (not migrated yet) means ON / direct.
      // The most restrictive row wins, like competitorScope.js.
      is_direct: brandRows.every((row) => row?.is_direct !== false),
      show_social: brandRows.every((row) => row?.show_social !== false),
      show_ads: brandRows.every((row) => row?.show_ads !== false),
      show_product_intel: brandRows.every((row) => row?.show_product_intel !== false),
      is_own: isOwn,
      row_ids: chosen.map((row) => String(row?.id || "")),
    });
  }

  return brands.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }));
}

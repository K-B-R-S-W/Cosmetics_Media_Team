/**
 * competitorScope.js: the ONE rule for "is this competitor shown / counted".
 * Twin of backend/competitors/scope.py (a parity test pins them together).
 *
 *   visible = the brand is Active AND the section switch (social / ads / product
 *             intel) is ON. Not visible -> hidden everywhere, data kept.
 *   counted = visible AND the brand is Direct. A non-direct ("show only") brand is
 *             shown but never enters a rank, median, average, benchmark or verdict.
 *
 * A brand has up to four `competitors` rows (one per platform). If rows disagree the
 * MOST RESTRICTIVE value wins. A name with no row (a removed competitor) is neither
 * visible nor counted. A column that does not exist yet (before migration 072)
 * behaves as ON, exactly as before.
 */

export const SECTION_SOCIAL = "social";
export const SECTION_ADS = "ads";
export const SECTION_PRODUCT_INTEL = "product_intel";

const SWITCH_COLUMN = {
  [SECTION_SOCIAL]: "show_social",
  [SECTION_ADS]: "show_ads",
  [SECTION_PRODUCT_INTEL]: "show_product_intel",
};

/** Columns every caller selects from `competitors` to build a scope. */
export const COMPETITOR_SCOPE_COLUMNS =
  "name,is_active,is_own,is_direct,show_social,show_ads,show_product_intel";

export function nameKey(name) {
  return String(name ?? "").trim().toLowerCase();
}

function flag(row, column) {
  const value = row?.[column];
  return value === undefined || value === null ? true : Boolean(value);
}

export function buildScope(rows = []) {
  const brands = new Map();
  for (const row of Array.isArray(rows) ? rows : []) {
    const key = nameKey(row?.name);
    if (!key) continue;
    if (!brands.has(key)) {
      brands.set(key, {
        active: false, own: false, direct: true,
        [SECTION_SOCIAL]: true, [SECTION_ADS]: true, [SECTION_PRODUCT_INTEL]: true,
      });
    }
    const brand = brands.get(key);
    brand.own = brand.own || Boolean(row?.is_own);
    // Active while ANY platform row is active (one platform can be off alone).
    brand.active = brand.active || flag(row, "is_active");
    brand.direct = brand.direct && flag(row, "is_direct");
    for (const [section, column] of Object.entries(SWITCH_COLUMN)) {
      brand[section] = brand[section] && flag(row, column);
    }
  }
  const visible = {};
  const counted = {};
  for (const section of Object.keys(SWITCH_COLUMN)) {
    visible[section] = new Set();
    counted[section] = new Set();
  }
  const own = new Set();
  for (const [key, brand] of brands) {
    if (brand.own) own.add(key);
    for (const section of Object.keys(SWITCH_COLUMN)) {
      if (brand.active && brand[section]) {
        visible[section].add(key);
        if (brand.direct) counted[section].add(key);
      }
    }
  }
  const known = new Set(brands.keys());
  return {
    known,
    own,
    /** For display lists: hide only a KNOWN brand that is switched off. A name with no
     *  competitors row (an old alias) is left as it was. */
    isHidden: (name, section = SECTION_SOCIAL) =>
      known.has(nameKey(name)) && !visible[section]?.has(nameKey(name)),
    /** Known and visible but non-direct: shown, never counted. */
    isReferenceOnly: (name, section = SECTION_SOCIAL) =>
      visible[section]?.has(nameKey(name)) === true && !counted[section]?.has(nameKey(name)),
    isVisible: (name, section = SECTION_SOCIAL) => visible[section]?.has(nameKey(name)) ?? false,
    isCounted: (name, section = SECTION_SOCIAL) => counted[section]?.has(nameKey(name)) ?? false,
    /** Known brands switched OFF for this section (inactive or the switch off). */
    hiddenNames: (section = SECTION_SOCIAL) =>
      [...known].filter((key) => !visible[section]?.has(key)).sort(),
    visibleNames: (section = SECTION_SOCIAL) => [...(visible[section] || [])].sort(),
    countedNames: (section = SECTION_SOCIAL) => [...(counted[section] || [])].sort(),
    filterVisible: (list, key, section = SECTION_SOCIAL) =>
      (list || []).filter((item) => visible[section]?.has(nameKey(item?.[key]))),
    filterCounted: (list, key, section = SECTION_SOCIAL) =>
      (list || []).filter((item) => counted[section]?.has(nameKey(item?.[key]))),
  };
}

/** Read the competitors table (server side) and build the scope. Falls back to the
 *  pre-072 column list when the new columns do not exist yet. */
export async function loadScope(supabase) {
  let result = await supabase.from("competitors").select(COMPETITOR_SCOPE_COLUMNS);
  if (result.error) {
    result = await supabase.from("competitors").select("name,is_active,is_own");
  }
  if (result.error) throw new Error(`Failed to load competitors: ${result.error.message}`);
  return buildScope(result.data || []);
}

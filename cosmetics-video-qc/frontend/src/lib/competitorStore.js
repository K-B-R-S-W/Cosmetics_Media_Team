/**
 * Competitor settings store (P4.4).
 *
 * Supabase is the single source of truth for `competitors`; the Vercel app and
 * the local app both write through it. The old POST route had REPLACE-ALL
 * semantics (it deleted every row that was missing from the posted array), so
 * saving from a stale page deleted rows that had been added elsewhere.
 *
 * Every write here is upsert-only. Removing a row is an explicit DELETE of that
 * one row's id.
 */

import { bumpEpoch } from "./productIntel/epoch.js";

export const COMPETITOR_TABLE = "competitors";
export const FACEBOOK_SETTINGS_KEY = "facebook_urls";
/** P5 STEP 1: at most this many alternate domains per competitor. */
export const MAX_ALTERNATE_DOMAINS = 3;

/**
 * Hosts that are never a brand's own website (they are platform links or shorteners).
 * Mirrors REJECTED_HOSTS in backend/competitors/domains.py.
 */
const REJECTED_DOMAIN_HOSTS = [
  "instagram.com",
  "tiktok.com",
  "facebook.com",
  "fb.com",
  "fb.watch",
  "linktr.ee",
  "linktree.com",
  "wa.me",
  "whatsapp.com",
  "youtube.com",
  "youtu.be",
  "twitter.com",
  "x.com",
  "t.me",
  "bit.ly",
  "google.com",
  "tiktokcdn.com",
];

const DOMAIN_LABEL = "[a-z0-9](?:[a-z0-9-]*[a-z0-9])?";
const DOMAIN_PATTERN = new RegExp(`^${DOMAIN_LABEL}(?:\\.${DOMAIN_LABEL})+$`);
const TLD_PATTERN = /^[a-z]{2,24}$|^xn--[a-z0-9-]+$/;

/**
 * The bare lowercase host of a brand website, or null when it is not one.
 *
 * Twin of `normalize_domain` in backend/competitors/domains.py: the same cases are
 * covered on both sides so the settings page and the backend cannot drift.
 * "beautyharbour.lk/en" -> "beautyharbour.lk", "blushme.lk/" -> "blushme.lk",
 * "https://www.Spaceylon.com/x" -> "spaceylon.com".
 */
export function normalizeDomain(raw) {
  let text = String(raw ?? "").trim().toLowerCase();
  if (!text) return null;
  text = text.replace(/^[a-z][a-z0-9+.-]*:\/\//, "");
  text = text.split("#")[0].split("?")[0].split("/")[0];
  text = text.replace(/^\.+|\.+$/g, "");
  if (text.startsWith("www.")) text = text.slice(4);
  text = text.replace(/\.+$/, "");
  if (!text || text.includes("@") || text.includes(" ")) return null;
  if (!DOMAIN_PATTERN.test(text)) return null;
  const labels = text.split(".");
  if (labels.length < 2 || !TLD_PATTERN.test(labels[labels.length - 1])) return null;
  if (labels.every((label) => /^\d+$/.test(label))) return null;
  for (const host of REJECTED_DOMAIN_HOSTS) {
    if (text === host || text.endsWith(`.${host}`)) return null;
  }
  return text;
}

/** Normalise up to `MAX_ALTERNATE_DOMAINS` alternates (list or comma/space string). */
export function normalizeDomains(values) {
  if (values === null || values === undefined) return [];
  const candidates = Array.isArray(values)
    ? values
    : typeof values === "string"
      ? values.split(/[,\s]+/)
      : [];
  const cleaned = [];
  for (const value of candidates) {
    const domain = normalizeDomain(value);
    if (domain && !cleaned.includes(domain)) cleaned.push(domain);
    if (cleaned.length >= MAX_ALTERNATE_DOMAINS) break;
  }
  return cleaned;
}


/**
 * P5.2 STEP 1: how many extra search keywords one competitor may carry.
 * Mirrors MAX_SEARCH_KEYWORDS in backend/competitors/search_keywords.py.
 */
export const MAX_SEARCH_KEYWORDS = 5;
const MIN_SEARCH_KEYWORD_LEN = 4;

/** The comparison key of a keyword: lowercase, letters and digits only (Python twin). */
export function searchKeywordKey(value) {
  return String(value ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");
}

/**
 * Normalise the optional extra TikTok search keywords (a comma separated string or a list).
 *
 * "Janet skincare, glow booster" -> ["Janet skincare", "glow booster"]. Duplicates are
 * dropped after lowercasing and removing spaces and punctuation, and a keyword shorter
 * than four characters is dropped because it finds noise, not ads. Empty stays empty.
 */
export function normalizeSearchKeywords(values) {
  let candidates = [];
  if (typeof values === "string") candidates = values.split(/[,;\n]+/);
  else if (Array.isArray(values)) candidates = values;
  else return [];
  const kept = [];
  const seen = new Set();
  for (const raw of candidates) {
    const text = String(raw ?? "").trim().replace(/\s+/g, " ");
    const key = searchKeywordKey(text);
    if (key.length < MIN_SEARCH_KEYWORD_LEN || seen.has(key)) continue;
    seen.add(key);
    kept.push(text);
    if (kept.length >= MAX_SEARCH_KEYWORDS) break;
  }
  return kept;
}

/** The keywords as the settings field shows them (comma separated). */
export function searchKeywordsText(values) {
  return normalizeSearchKeywords(values).join(", ");
}



/** The primary domain first, then the alternates (deduplicated). */
export function competitorDomains(record) {
  if (!record || typeof record !== "object") return [];
  const primary = normalizeDomain(record.website_domain);
  const ordered = [];
  for (const domain of [...(primary ? [primary] : []), ...normalizeDomains(record.alternate_domains)]) {
    if (domain && !ordered.includes(domain)) ordered.push(domain);
  }
  return ordered;
}


/** P4.1 STEP 2: the link field per platform, validated by pattern AND platform. */
export const PLATFORM_LINK_FIELDS = Object.freeze({
  instagram: "instagram_handle",
  tiktok: "tiktok_handle",
  facebook: "facebook_url",
  youtube: "youtube_url",
});

const PLATFORM_HOSTS = {
  instagram: "instagram.com",
  tiktok: "tiktok.com",
  facebook: "facebook.com",
  youtube: "youtube.com",
};

const PLATFORM_HOST_PATTERNS = {
  instagram: /(^|\.)instagram\.com$/i,
  tiktok: /(^|\.)tiktok\.com$/i,
  facebook: /(^|\.)facebook\.com$/i,
  youtube: /(^|\.)(youtube\.com|youtu\.be)$/i,
};

const PLATFORM_LABELS = {
  instagram: "Instagram",
  tiktok: "TikTok",
  facebook: "Facebook",
  youtube: "YouTube",
};

function cleanRaw(raw) {
  return String(raw ?? "").trim().replace(/\/+$/, "");
}

function hostOf(value) {
  const withScheme = /^https?:\/\//i.test(value) ? value : `https://${value}`;
  try {
    return new URL(withScheme).hostname.toLowerCase();
  } catch (_) {
    return "";
  }
}

function platformOfHost(host) {
  for (const [platform, pattern] of Object.entries(PLATFORM_HOST_PATTERNS)) {
    if (pattern.test(host)) return platform;
  }
  return "";
}

function handleFromPath(value) {
  const withScheme = /^https?:\/\//i.test(value) ? value : `https://${value}`;
  let path = "";
  try {
    path = new URL(withScheme).pathname;
  } catch (_) {
    return "";
  }
  const segment = path.split("/").filter(Boolean)[0] || "";
  return segment.replace(/^@/, "");
}

/**
 * Validate a profile link for one platform.
 *
 * Returns { ok, url, handle, error }. An empty value is valid (it clears the
 * field). A link for another platform is rejected, so a TikTok URL cannot be
 * saved in the Instagram field.
 */
/**
 * P6 STEP 1d: a YouTube channel link or an @handle.
 *
 * A youtube.com / youtu.be link is kept as entered; a bare @handle becomes the canonical
 * channel URL. The URL is stored in `handle` as well, like the other platform rows.
 */
export function validateYouTubeLink(raw) {
  const value = cleanRaw(raw);
  if (!value) return { ok: true, url: "", handle: "", error: null };

  const looksLikeLink = /^https?:\/\//i.test(value)
    || /^(www\.)?(youtube\.com|youtu\.be)\//i.test(value)
    || value.includes("/");
  if (looksLikeLink) {
    const host = hostOf(value);
    if (!/(^|\.)(youtube\.com|youtu\.be)$/i.test(host)) {
      return {
        ok: false,
        url: "",
        handle: "",
        error: "Enter a youtube.com channel link or an @handle",
      };
    }
    const url = /^https?:\/\//i.test(value) ? value : `https://${value}`;
    return { ok: true, url, handle: url, error: null };
  }

  const handle = value.replace(/^@/, "");
  if (!/^[A-Za-z0-9._-]{1,80}$/.test(handle)) {
    return {
      ok: false,
      url: "",
      handle: "",
      error: "Enter a YouTube channel link or an @handle",
    };
  }
  const url = `https://www.youtube.com/@${handle}`;
  return { ok: true, url, handle: url, error: null };
}

export function validateProfileLink(platform, raw) {
  if (platform === "youtube") return validateYouTubeLink(raw);
  const value = cleanRaw(raw).replace(/^@/, "");
  if (!value) return { ok: true, url: "", handle: "", error: null };

  const host = hostOf(value);
  const detected = host ? platformOfHost(host) : "";
  // A bare handle (the old UI accepted "@name" and "name.lk") is not a link.
  const looksLikeLink = /^https?:\/\//i.test(value) || Boolean(detected) || value.includes("/");

  if (looksLikeLink) {
    if (detected && detected !== platform) {
      return {
        ok: false,
        url: "",
        handle: "",
        error: `That is a ${PLATFORM_LABELS[detected]} link; the ${PLATFORM_LABELS[platform]} field needs a ${PLATFORM_LABELS[platform]} link`,
      };
    }
    if (!detected) {
      return {
        ok: false,
        url: "",
        handle: "",
        error: `Enter a ${PLATFORM_LABELS[platform]} link, for example https://${PLATFORM_HOSTS[platform]}/name`,
      };
    }
  }

  const handle = looksLikeLink ? handleFromPath(value) : value;
  if (!handle) {
    return {
      ok: false,
      url: "",
      handle: "",
      error: `Enter a ${PLATFORM_LABELS[platform]} profile link with a valid handle`,
    };
  }
  if (platform === "facebook") {
    const normalized = looksLikeLink ? normalizeFacebookUrl(value) : `https://facebook.com/${handle}`;
    if (!/^[A-Za-z0-9._-]{1,80}$/.test(handle)) {
      return {
        ok: false,
        url: "",
        handle: "",
        error: "Enter a Facebook page link, for example https://facebook.com/yourpage",
      };
    }
    return { ok: true, url: normalized, handle, error: null };
  }
  if (!/^[A-Za-z0-9._]{1,60}$/.test(handle)) {
    return {
      ok: false,
      url: "",
      handle: "",
      error: `Enter a ${PLATFORM_LABELS[platform]} profile link with a valid handle`,
    };
  }
  const url = platform === "instagram"
    ? `https://www.instagram.com/${handle}`
    : `https://www.tiktok.com/@${handle}`;
  return { ok: true, url, handle, error: null };
}

/** The first invalid link in a list of competitor rows, or null when all are valid. */
export function firstInvalidCompetitorLink(competitors) {
  for (const entry of Array.isArray(competitors) ? competitors : []) {
    const name = String(entry?.name ?? "").trim() || "this competitor";
    for (const [platform, field] of Object.entries(PLATFORM_LINK_FIELDS)) {
      const result = validateProfileLink(platform, entry?.[field]);
      if (!result.ok) return { name, platform, field, message: result.error };
    }
  }
  return null;
}

export function normalizeInstagramUrl(raw) {
  const result = validateProfileLink("instagram", raw);
  return result.ok ? result.url : "";
}

export function normalizeTikTokUrl(raw) {
  const result = validateProfileLink("tiktok", raw);
  return result.ok ? result.url : "";
}

export function normalizeFacebookUrl(raw) {
  const cleaned = cleanRaw(raw);
  if (!cleaned) return "";
  if (/^https?:\/\//i.test(cleaned)) return cleaned;
  if (/^(www\.)?facebook\.com\//i.test(cleaned)) return `https://${cleaned}`;
  const match = cleaned.match(/facebook\.com\/([^/?]+)/i);
  if (match) return `https://facebook.com/${match[1]}`;
  return `https://facebook.com/${cleaned}`;
}

/** P6 STEP 1d: the canonical YouTube channel URL, or "" when the field is empty/invalid. */
export function normalizeYouTubeUrl(raw) {
  const result = validateYouTubeLink(raw);
  return result.ok ? result.url : "";
}

/**
 * The brand's website domain and alternates from one import/export entry (P5 STEP 1).
 *
 * Accepts both shapes: the current one (`website_domain` + `alternate_domains`) and the
 * file exported before P5, where `profile_url` held a bare domain. That value is a
 * website, never a platform link, so it never overwrites one.
 */
export function websiteFields(entry) {
  const source = entry && typeof entry === "object" ? entry : {};
  const domain = normalizeDomain(source.website_domain) || normalizeDomain(source.profile_url);
  const alternates = normalizeDomains(source.alternate_domains).filter((value) => value !== domain);
  return { websiteDomain: domain, alternateDomains: alternates };
}

/**
 * A tracked brand exists only as its `competitors` rows, so a brand with a website and
 * no social link is stored as one row on this placeholder platform (handle = domain).
 */
export const WEBSITE_PLATFORM = "website";

/**
 * A link the user cleared keeps its row under `removed:<platform>`, switched off. The row
 * is never deleted: follower history references it with ON DELETE CASCADE.
 */
export const REMOVED_PREFIX = "removed:";

export function isRemovedRow(row) {
  return String(row?.platform || "").startsWith(REMOVED_PREFIX);
}

async function retireRows(supabase, name, platform, isOwn) {
  const { error } = await supabase
    .from(COMPETITOR_TABLE)
    .update({ platform: `${REMOVED_PREFIX}${platform}`, is_active: false, website_domain: null })
    .eq("name", name)
    .eq("platform", platform)
    .eq("is_own", isOwn);
  if (error) throw new Error(`Failed to remove the ${platform} link: ${error.message}`);
}

/** A link added back takes its old row (and that row's history) instead of a new one. */
export async function restoreRemovedRows(supabase, records, { isOwn = false } = {}) {
  for (const record of records || []) {
    const { error } = await supabase
      .from(COMPETITOR_TABLE)
      .update({ platform: record.platform })
      .eq("platform", `${REMOVED_PREFIX}${record.platform}`)
      .eq("handle", record.handle)
      .eq("is_own", isOwn);
    if (error) throw new Error(`Failed to restore a removed link: ${error.message}`);
  }
}

/**
 * Apply what the user cleared on the Settings page. Only fields listed in `entry.cleared`
 * AND still empty are touched, so a stale page that merely lacks a link removes nothing.
 * Call after the upsert, and only for entries that wrote at least one row, so a brand is
 * never left with no row at all.
 */
export async function applyClearedFields(supabase, competitors, { isOwn = false } = {}) {
  for (const entry of Array.isArray(competitors) ? competitors : []) {
    const name = String(entry?.name ?? "").trim();
    if (!name) continue;
    const built = buildCompetitorRecords([entry], { isOwn });
    if (!built.records.length) continue;
    const cleared = new Set(Array.isArray(entry.cleared) ? entry.cleared : []);
    for (const [platform, field] of Object.entries(PLATFORM_LINK_FIELDS)) {
      if (cleared.has(field) && !String(entry[field] ?? "").trim()) {
        await retireRows(supabase, name, platform, isOwn);
      }
    }
    const hasLink = built.records.some((record) => record.platform !== WEBSITE_PLATFORM);
    if (hasLink && !isOwn) await retireRows(supabase, name, WEBSITE_PLATFORM, false);
    if (cleared.has("website_domain") && !String(entry.website_domain ?? "").trim()) {
      const { error } = await supabase
        .from(COMPETITOR_TABLE)
        .update({ website_domain: null })
        .eq("name", name)
        .eq("is_own", isOwn);
      if (error) throw new Error(`Failed to remove the website: ${error.message}`);
    }
    // Retired rows still take part in the most-restrictive switch rule, so they follow.
    const switches = Object.fromEntries(
      SWITCH_FIELDS.filter((field) => entry[field] !== undefined).map((field) => [field, Boolean(entry[field])]),
    );
    if (Object.keys(switches).length) {
      const { error } = await supabase
        .from(COMPETITOR_TABLE)
        .update(switches)
        .eq("name", name)
        .eq("is_own", isOwn)
        .like("platform", `${REMOVED_PREFIX}%`);
      if (error && !isMissingSwitchColumn(error)) throw new Error(error.message);
    }
  }
}

/** The per-brand switches added by migration 072 (all default ON / direct). */
export const SWITCH_FIELDS = ["is_direct", "show_social", "show_ads", "show_product_intel"];

/** True when a Supabase error is only "that column does not exist yet" (before 072). */
export function isMissingSwitchColumn(error) {
  const text = String(error?.message || error || "");
  return SWITCH_FIELDS.some((field) => text.includes(field));
}

function withoutSwitches(records) {
  return records.map((record) => {
    const copy = { ...record };
    for (const field of SWITCH_FIELDS) delete copy[field];
    return copy;
  });
}

/** The competitor row shape the UI exports and imports (same JSON either way). */
export function buildCompetitorRecords(competitors, { isOwn = false, inactiveKeys = new Set() } = {}) {
  // P33: a handle already deactivated as a superseded duplicate stays inactive.
  const forcedOff = (platform, link) => inactiveKeys.has(`${platform}|${link}`);
  const records = [];
  const keys = new Set();
  const activeIg = [];
  const activeTt = [];
  const activeFb = [];
  const facebookUrlMap = new Map();
  let saved = 0;

  for (const entry of Array.isArray(competitors) ? competitors : []) {
    const name = String(entry?.name ?? "").trim();
    if (!name) continue;
    saved += 1;

    const isActive = Boolean(entry?.active ?? 1);
    const instagram = normalizeInstagramUrl(entry?.instagram_handle);
    const tiktok = normalizeTikTokUrl(entry?.tiktok_handle);
    const facebook = normalizeFacebookUrl(entry?.facebook_url);
    const youtube = normalizeYouTubeUrl(entry?.youtube_url ?? entry?.youtube_handle);
    const { websiteDomain, alternateDomains } = websiteFields(entry);
    // Migration 072 switches. Sent only when the caller supplied them, so a CSV import
    // or an older page can never silently flip a switch back on.
    const switches = SWITCH_FIELDS.some((field) => entry?.[field] !== undefined)
      ? Object.fromEntries(SWITCH_FIELDS.map((field) => [field, entry?.[field] === undefined ? true : Boolean(entry[field])]))
      : null;
    // P5.2 STEP 1: the optional extra TikTok search keywords for this competitor.
    const searchKeywords = normalizeSearchKeywords(entry?.search_keywords);

    if (facebook) facebookUrlMap.set(name, facebook);

    const withWebsite = (record) => {
      if (websiteDomain) record.website_domain = websiteDomain;
      // `alternate_domains` is NOT NULL in the table, so it is always sent.
      record.alternate_domains = alternateDomains;
      // P5.2 STEP 1: `search_keywords` is NOT NULL too, so it is always sent.
      record.search_keywords = searchKeywords;
      // P20: only the Our brands block sets is_own. A tracked save deliberately omits
      // the column, so an upsert can never flip an own row (and vice versa).
      if (isOwn) record.is_own = true;
      if (switches) Object.assign(record, switches);
      return record;
    };

    if (instagram) {
      records.push(withWebsite({ name, platform: "instagram", handle: instagram, profile_url: instagram, is_active: isActive && !forcedOff("instagram", instagram) }));
      keys.add(`instagram:${instagram}`);
      if (isActive && !forcedOff("instagram", instagram)) activeIg.push(instagram);
    }
    if (tiktok) {
      records.push(withWebsite({ name, platform: "tiktok", handle: tiktok, profile_url: tiktok, is_active: isActive && !forcedOff("tiktok", tiktok) }));
      keys.add(`tiktok:${tiktok}`);
      if (isActive && !forcedOff("tiktok", tiktok)) activeTt.push(tiktok);
    }
    if (facebook) {
      records.push(withWebsite({ name, platform: "facebook", handle: facebook, profile_url: facebook, is_active: isActive && !forcedOff("facebook", facebook) }));
      keys.add(`facebook:${facebook}`);
      if (isActive && !forcedOff("facebook", facebook)) activeFb.push(facebook);
    }
    if (youtube) {
      records.push(withWebsite({ name, platform: "youtube", handle: youtube, profile_url: youtube, is_active: isActive && !forcedOff("youtube", youtube) }));
      keys.add(`youtube:${youtube}`);
    }
    if (!isOwn && websiteDomain && !(instagram || tiktok || facebook || youtube)) {
      records.push(withWebsite({ name, platform: WEBSITE_PLATFORM, handle: websiteDomain, profile_url: null, is_active: isActive }));
      keys.add(`${WEBSITE_PLATFORM}:${websiteDomain}`);
    }
  }

  return { records, keys, activeIg, activeTt, activeFb, facebookUrlMap, saved };
}

/**
 * The route's write path: upsert the posted rows, keep the facebook URL
 * side-tables in step, and never delete anything.
 */
/** The note a store carries until the worker has read its platform (the Python twin is
 *  PENDING_NOTE in backend/product_intel/store_sync.py). */
export const PENDING_STORE_NOTE = "Pending: waiting for platform detection.";

/**
 * Give every saved competitor website a Product Intel store row right away, so it shows as
 * "Needs setup" at once instead of when the worker next starts. The row is the same
 * disabled "pending detection" placeholder the worker's store_sync would add; the worker
 * fills in the platform later. Existing stores are never touched. Best effort: a failure
 * here never fails the competitor save.
 */
export async function ensurePendingStores(supabase, records) {
  try {
    const wanted = new Map();
    for (const record of records || []) {
      const domain = normalizeDomain(record?.website_domain);
      if (!domain) continue;
      const entry = wanted.get(domain) || { name: record.name, isOwn: false };
      entry.isOwn = entry.isOwn || record.is_own === true;
      wanted.set(domain, entry);
    }
    if (!wanted.size) return { added: 0 };
    const domains = [...wanted.keys()];
    const { data: existing, error } = await supabase
      .from("product_intel_stores")
      .select("domain")
      .in("domain", domains);
    if (error) return { added: 0 };
    const have = new Set((existing || []).map((row) => String(row.domain || "").toLowerCase()));
    const rows = domains
      .filter((domain) => !have.has(domain))
      .map((domain) => ({
        domain,
        display_name: wanted.get(domain).name,
        is_own: wanted.get(domain).isOwn,
        platform: "custom",
        extraction_route: "custom_generic",
        base_url: `https://${domain}`,
        feed_origin: null,
        brand_source: "title_derived",
        barcode_source: "none",
        stock_source: "page",
        default_scope: "full_catalogue",
        notes: PENDING_STORE_NOTE,
        is_enabled: false,
      }));
    if (!rows.length) return { added: 0 };
    const inserted = await supabase.from("product_intel_stores").insert(rows);
    if (inserted.error) return { added: 0 };
    await bumpEpoch(supabase, "competitor_store_pending");
    return { added: rows.length };
  } catch (_) {
    return { added: 0 };
  }
}

export function createSupabaseCompetitorStore(supabase) {
  return {
    async save(competitors, { isOwn = false, inactiveKeys = new Set() } = {}) {
      // P4.1 STEP 2: a link for the wrong platform is refused before any write.
      const invalid = firstInvalidCompetitorLink(competitors);
      if (invalid) {
        throw new Error(`${invalid.name}: ${invalid.message}`);
      }
      const built = buildCompetitorRecords(competitors, { isOwn, inactiveKeys });

      if (built.records.length > 0) {
        let { error } = await supabase
          .from(COMPETITOR_TABLE)
          .upsert(built.records, { onConflict: "platform,handle" });
        // Before migration 072 is applied the switch columns do not exist: save the rest
        // exactly as before instead of failing the whole save.
        if (error && isMissingSwitchColumn(error)) {
          ({ error } = await supabase
            .from(COMPETITOR_TABLE)
            .upsert(withoutSwitches(built.records), { onConflict: "platform,handle" }));
        }
        if (error) throw new Error(`Failed to upsert competitors: ${error.message}`);
      }

      await ensurePendingStores(supabase, built.records);

      // P20: own brands are not part of the legacy competitor env lists; writing them
      // there would feed them to the old scheduler.
      if (!isOwn && built.facebookUrlMap.size > 0) {
        // Kept readable for the old Facebook-only consumers; profile_url is the
        // authoritative value and the schema migration copies it across.
        try {
          await supabase
            .from("settings")
            .upsert(
              { key: FACEBOOK_SETTINGS_KEY, value: Object.fromEntries(built.facebookUrlMap.entries()) },
              { onConflict: "key" },
            );
        } catch (_) {}
      }

      return {
        saved: built.saved,
        activeIg: built.activeIg,
        activeTt: built.activeTt,
        activeFb: built.activeFb,
      };
    },

    async remove(id) {
      const target = String(id ?? "").trim();
      if (!target) throw new Error("A competitor id is required");
      const { error } = await supabase.from(COMPETITOR_TABLE).delete().eq("id", target);
      if (error) throw new Error(`Failed to delete competitor: ${error.message}`);
      return { deleted: 1, id: target };
    },
  };
}

/** The page's write path: the same operations through the two API routes. */
export function createHttpCompetitorStore(fetcher = (...args) => fetch(...args)) {
  const readError = async (response, fallback) => {
    const body = await response.json().catch(() => ({}));
    return body.error || fallback;
  };

  return {
    async list() {
      const response = await fetcher("/api/settings/competitors", { cache: "no-store" });
      if (!response.ok) throw new Error(await readError(response, "Failed to load competitors"));
      const rows = await response.json();
      return Array.isArray(rows) ? rows : [];
    },

    async save(competitors) {
      const response = await fetcher("/api/settings/competitors", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(competitors),
      });
      if (!response.ok) throw new Error(await readError(response, "Failed to save competitors"));
      return response.json();
    },

    async remove(id) {
      const response = await fetcher(`/api/settings/competitors/${encodeURIComponent(id)}`, {
        method: "DELETE",
      });
      if (!response.ok) throw new Error(await readError(response, "Failed to delete competitor"));
      return response.json();
    },
  };
}

function newClientId() {
  const uuid = globalThis.crypto?.randomUUID?.();
  if (uuid) return uuid;
  return `local-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

/** Parse the exported JSON (array of competitor rows) and drop unusable entries. */
export function parseCompetitorImport(text) {
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    throw new Error(`Expected a JSON array (${error.message})`);
  }
  if (!Array.isArray(parsed)) throw new Error("Expected a JSON array");
  const valid = parsed.filter(
    (entry) =>
      entry &&
      typeof entry === "object" &&
      (entry.name || entry.instagram_handle || entry.tiktok_handle || entry.facebook_url || entry.youtube_url),
  );
  if (valid.length === 0) throw new Error("No valid competitor entries found");
  // P5 STEP 1: both file shapes are accepted. A bare domain in profile_url becomes
  // website_domain and never a platform link.
  return valid.map((entry) => {
    const { websiteDomain, alternateDomains } = websiteFields(entry);
    const next = { ...entry };
    if (websiteDomain) next.website_domain = websiteDomain;
    if (alternateDomains.length) next.alternate_domains = alternateDomains;
    // P5.2 STEP 1: an imported keyword list is normalised the same way as a typed one.
    if (entry.search_keywords !== undefined) {
      next.search_keywords = normalizeSearchKeywords(entry.search_keywords);
    }
    return next;
  });
}

/** Merge imported rows into the current list, matching on the brand name. */
export function mergeImportedCompetitors(current, incoming) {
  const merged = (Array.isArray(current) ? current : []).map((row) => ({ ...row }));
  for (const row of Array.isArray(incoming) ? incoming : []) {
    const name = String(row?.name ?? "").trim();
    if (!name) continue;
    const index = merged.findIndex(
      (existing) => String(existing?.name ?? "").trim().toLowerCase() === name.toLowerCase(),
    );
    if (index >= 0) {
      merged[index] = { ...merged[index], ...row, id: merged[index].id };
    } else {
      merged.push({ active: 1, ...row, id: newClientId() });
    }
  }
  return merged;
}

/**
 * Server rows are authoritative; a row the user is still editing (or with a save in
 * flight) keeps the LOCAL version, and a blank-name draft is kept as-is.
 *
 * P5 STEP 1: an in-flight row that the server already returned is merged in place
 * instead of being appended, so it can never be rendered twice (React logs a
 * duplicate-key error and the user sees the same competitor twice after a save).
 */
export function reconcileCompetitors(serverRows, localRows = [], protectedIds = new Set()) {
  const server = Array.isArray(serverRows) ? serverRows : [];
  const local = Array.isArray(localRows) ? localRows : [];
  const nameKey = (value) => String(value ?? "").trim().replace(/\s+/g, " ").toLowerCase();
  const localById = new Map(
    local.filter((row) => row && row.id).map((row) => [String(row.id), row]),
  );
  // P24: a brand id can change after a save (the server picks the oldest row), so a name
  // match is required as well as the id. That is what stops a saved row appearing twice.
  const localByName = new Map(
    local.filter((row) => nameKey(row?.name)).map((row) => [nameKey(row.name), row]),
  );
  const merged = server.map((row) => {
    const id = String(row?.id ?? "");
    const localRow = (id ? localById.get(id) : null) || localByName.get(nameKey(row?.name));
    const key = localRow?._key || localRow?.id || row?._key || row?.id;
    const next = { ...row, _key: key };
    // Keep what the user is typing while the row is being saved, and keep its DOM key, so
    // the inputs never remount (focus is not lost).
    if (localRow && protectedIds.has(String(localRow.id))) {
      // The server id wins after a save; only the in-flight field values are kept.
      return { ...next, ...localRow, id: row.id, _key: key };
    }
    return next;
  });
  const serverIds = new Set(merged.map((row) => String(row?.id ?? "")));
  const serverNames = new Set(merged.map((row) => nameKey(row?.name)));
  const keep = local.filter(
    (row) =>
      !serverIds.has(String(row?.id ?? "")) &&
      !serverNames.has(nameKey(row?.name)) &&
      (!String(row?.name ?? "").trim() || protectedIds.has(row.id)),
  );
  return [...merged, ...keep];
}

export function savedCompetitorsMessage(count) {
  const total = Number.isFinite(count) ? count : 0;
  return `Saved ${total} competitor${total === 1 ? "" : "s"}`;
}

/**
 * The import flow: validate the file, upsert the imported rows straight away,
 * then re-read the table so the page shows what Supabase really holds.
 */
export async function importCompetitors(store, current, text) {
  const incoming = parseCompetitorImport(text);
  const result = await store.save(incoming);
  const serverRows = await store.list();
  const saved = result?.saved ?? incoming.length;
  return {
    competitors: reconcileCompetitors(serverRows, mergeImportedCompetitors(current, incoming)),
    saved,
    message: savedCompetitorsMessage(saved),
  };
}

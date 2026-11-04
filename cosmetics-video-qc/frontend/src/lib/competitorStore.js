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

export const COMPETITOR_TABLE = "competitors";
export const FACEBOOK_SETTINGS_KEY = "facebook_urls";

/** P4.1 STEP 2: the link field per platform, validated by pattern AND platform. */
export const PLATFORM_LINK_FIELDS = Object.freeze({
  instagram: "instagram_handle",
  tiktok: "tiktok_handle",
  facebook: "facebook_url",
});

const PLATFORM_HOSTS = {
  instagram: "instagram.com",
  tiktok: "tiktok.com",
  facebook: "facebook.com",
};

const PLATFORM_HOST_PATTERNS = {
  instagram: /(^|\.)instagram\.com$/i,
  tiktok: /(^|\.)tiktok\.com$/i,
  facebook: /(^|\.)facebook\.com$/i,
};

const PLATFORM_LABELS = { instagram: "Instagram", tiktok: "TikTok", facebook: "Facebook" };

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
export function validateProfileLink(platform, raw) {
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

/** The competitor row shape the UI exports and imports (same JSON either way). */
export function buildCompetitorRecords(competitors) {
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

    if (facebook) facebookUrlMap.set(name, facebook);

    if (instagram) {
      records.push({ name, platform: "instagram", handle: instagram, profile_url: instagram, is_active: isActive });
      keys.add(`instagram:${instagram}`);
      if (isActive) activeIg.push(instagram);
    }
    if (tiktok) {
      records.push({ name, platform: "tiktok", handle: tiktok, profile_url: tiktok, is_active: isActive });
      keys.add(`tiktok:${tiktok}`);
      if (isActive) activeTt.push(tiktok);
    }
    if (facebook) {
      records.push({ name, platform: "facebook", handle: facebook, profile_url: facebook, is_active: isActive });
      keys.add(`facebook:${facebook}`);
      if (isActive) activeFb.push(facebook);
    }
  }

  return { records, keys, activeIg, activeTt, activeFb, facebookUrlMap, saved };
}

/**
 * The route's write path: upsert the posted rows, keep the facebook URL
 * side-tables in step, and never delete anything.
 */
export function createSupabaseCompetitorStore(supabase) {
  return {
    async save(competitors) {
      // P4.1 STEP 2: a link for the wrong platform is refused before any write.
      const invalid = firstInvalidCompetitorLink(competitors);
      if (invalid) {
        throw new Error(`${invalid.name}: ${invalid.message}`);
      }
      const built = buildCompetitorRecords(competitors);

      if (built.records.length > 0) {
        const { error } = await supabase
          .from(COMPETITOR_TABLE)
          .upsert(built.records, { onConflict: "platform,handle" });
        if (error) throw new Error(`Failed to upsert competitors: ${error.message}`);
      }

      if (built.facebookUrlMap.size > 0) {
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
      (entry.name || entry.instagram_handle || entry.tiktok_handle || entry.facebook_url),
  );
  if (valid.length === 0) throw new Error("No valid competitor entries found");
  return valid;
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
 * Server rows are authoritative; keep the local rows the user is still editing
 * (a blank name is a draft that was never saved) and the ones with a save in
 * flight.
 */
export function reconcileCompetitors(serverRows, localRows = [], protectedIds = new Set()) {
  const server = Array.isArray(serverRows) ? serverRows : [];
  const keep = (Array.isArray(localRows) ? localRows : []).filter(
    (row) => !String(row?.name ?? "").trim() || protectedIds.has(row.id),
  );
  return [...server, ...keep];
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

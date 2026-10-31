export const MASKED_SECRET = "••••••••";

export const KEY_GROUPS = Object.freeze({
  gemini: ["GEMINI_API_KEY_1", "GEMINI_API_KEY_2", "GEMINI_API_KEY_3", "GEMINI_API_KEY_4", "GEMINI_API_KEY_5"],
  groq: ["GROQ_API_KEY_1", "GROQ_API_KEY_2", "GROQ_API_KEY_3", "GROQ_API_KEY_4", "GROQ_API_KEY_5"],
  acrcloud: ["ACRCLOUD_HOST", "ACRCLOUD_ACCESS_KEY", "ACRCLOUD_ACCESS_SECRET"],
  facepp: ["FACEPP_API_KEY", "FACEPP_API_SECRET", "FACEPP_API_URL"],
  rapidapi: ["RAPIDAPI_KEY"],
  youtube: ["YOUTUBE_API_KEY"],
  apify: [
    "APIFY_API_TOKEN_INSTAGRAM_1", "APIFY_API_TOKEN_INSTAGRAM_2",
    "APIFY_API_TOKEN_TIKTOK_1", "APIFY_API_TOKEN_TIKTOK_2",
    "APIFY_API_TOKEN_YOUTUBE_1", "APIFY_API_TOKEN_YOUTUBE_2",
    "APIFY_API_TOKEN_FACEBOOK_1", "APIFY_API_TOKEN_FACEBOOK_2",
    "APIFY_API_TOKEN_META_ADS_1", "APIFY_API_TOKEN_META_ADS_2",
    "APIFY_API_TOKEN_TIKTOK_ADS_1", "APIFY_API_TOKEN_TIKTOK_ADS_2",
    "APIFY_API_TOKEN_RESERVE_1", "APIFY_API_TOKEN_RESERVE_2",
  ],
});

const NON_SECRET = new Set(["ACRCLOUD_HOST", "FACEPP_API_URL"]);

export function maskSavedKeyUpdates(current, dirtyEntries) {
  const masked = Object.fromEntries(
    Object.entries(current).map(([group, values]) => [group, { ...values }])
  );
  for (const entry of dirtyEntries) {
    const [group, key] = entry.split(".");
    if (!masked[group] || !Object.prototype.hasOwnProperty.call(masked[group], key)) continue;
    if (!NON_SECRET.has(key)) masked[group][key] = MASKED_SECRET;
  }
  return masked;
}

export function maskConfiguredKeys(saved = {}, runtime = {}, local = {}) {
  const response = {};
  for (const [group, keys] of Object.entries(KEY_GROUPS)) {
    response[group] = {};
    for (const key of keys) {
      const configured = saved[key] ?? runtime[key] ?? local[key] ?? "";
      response[group][key] = configured ? (NON_SECRET.has(key) ? String(configured) : MASKED_SECRET) : "";
    }
  }
  return response;
}

export function extractDirtyKeyUpdates(body = {}) {
  const updates = {};
  for (const [group, allowed] of Object.entries(KEY_GROUPS)) {
    const submitted = body[group];
    if (!submitted || typeof submitted !== "object") continue;
    for (const key of allowed) {
      if (!Object.prototype.hasOwnProperty.call(submitted, key)) continue;
      const value = submitted[key];
      if (typeof value !== "string" || /[\r\n]/.test(value)) throw new Error(`Invalid value for ${key}`);
      const normalized = value.trim();
      if (!normalized || /^[*\u2022]+$/u.test(normalized)) continue;
      updates[key] = normalized;
    }
  }
  return updates;
}

export function isAllowedKeyName(keyName) {
  return Object.values(KEY_GROUPS).some((keys) => keys.includes(keyName));
}

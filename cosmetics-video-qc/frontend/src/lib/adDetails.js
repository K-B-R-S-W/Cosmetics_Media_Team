/**
 * Ad card details (P4.1 A2 follow-up).
 *
 * Turns one stored ad payload into readable, grouped rows for the ad Details dialog.
 * Pure functions so the grouping, the truncation and the "Last shown" rule are
 * unit-testable and the card never decides what counts as "provided".
 */

export const NOT_PROVIDED_FOR_LK = Object.freeze([
  "spend",
  "reach",
  "impressions",
  "likes",
  "comments",
  "shares",
]);

/** URLs longer than this are truncated in the dialog (the full value stays copyable). */
export const URL_DISPLAY_LIMIT = 56;

function text(value) {
  if (value === null || value === undefined) return "";
  if (Array.isArray(value)) return value.filter(Boolean).join(", ");
  return String(value).trim();
}

function number(value) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function isHttp(value) {
  return typeof value === "string" && value.startsWith("http");
}

/**
 * Shorten a long URL for display: host plus the head and tail of the path, with an
 * ellipsis in the middle. The full URL is always available for the copy button.
 */
export function truncateUrl(url, limit = URL_DISPLAY_LIMIT) {
  const value = text(url);
  if (!value) return "";
  const max = Number(limit) > 8 ? Math.trunc(Number(limit)) : URL_DISPLAY_LIMIT;
  if (value.length <= max) return value;
  let host = "";
  try {
    host = new URL(value).host;
  } catch (_) {
    host = "";
  }
  const head = Math.max(8, Math.ceil((max - host.length) / 2));
  const tail = Math.max(6, max - host.length - head - 1);
  return `${value.slice(0, head)}…${value.slice(-tail)}`;
}

/** Is this field a URL (so the dialog shows copy + open controls)? */
export function isUrlValue(value) {
  return isHttp(text(value));
}

/** The public Ad Library link for one ad (works for every ad id). */
export function metaAdLibraryUrl(adArchiveId) {
  const id = text(adArchiveId);
  if (!id) return null;
  return `https://www.facebook.com/ads/library/?id=${encodeURIComponent(id)}`;
}

function urlsFrom(list) {
  if (!Array.isArray(list)) return [];
  const out = [];
  for (const item of list) {
    const value = typeof item === "string"
      ? item
      : item?.originalImageUrl || item?.videoHdUrl || item?.videoSdUrl || item?.url || "";
    if (isHttp(value)) out.push(value);
  }
  return out;
}

/** Every image of the ad, de-duplicated, for the thumbnail gallery.
 *  A video URL is never an image (P4.2 STEP 2): it would render as a black square. */
export function adImages(rawJson = {}, ad = {}) {
  const raw = rawJson && typeof rawJson === "object" ? rawJson : {};
  const snapshot = raw.snapshot && typeof raw.snapshot === "object" ? raw.snapshot : {};
  const videos = [
    ...(Array.isArray(snapshot.videos) ? snapshot.videos : []),
    ...(Array.isArray(snapshot.extraVideos) ? snapshot.extraVideos : []),
  ];
  const images = [
    // A video's own cover image is the first real image of that ad.
    ...videos.map(videoPoster).filter(isHttp),
    ...urlsFrom(snapshot.images),
    ...urlsFrom(snapshot.extraImages),
    ...(Array.isArray(ad.creativeUrls)
      ? ad.creativeUrls.filter((url) => isHttp(url) && !isVideoUrl(url))
      : []),
  ];
  return [...new Set(images)];
}

/** Every video URL of the ad (opened in a new tab, never embedded). */
export function adVideos(rawJson = {}) {
  const raw = rawJson && typeof rawJson === "object" ? rawJson : {};
  const snapshot = raw.snapshot && typeof raw.snapshot === "object" ? raw.snapshot : {};
  return [...new Set([...urlsFrom(snapshot.videos), ...urlsFrom(snapshot.extraVideos)])];
}

/**
 * Is this URL a video file (never valid as an <img> src)?
 *
 * Meta puts the MP4 (videoHdUrl / videoSdUrl) next to the images, so every list of
 * "images" has to filter these out or the card renders a black box.
 */
export function isVideoUrl(url) {
  const value = text(url);
  if (!value) return false;
  if (/\.(mp4|m4v|mov|webm)(\?|#|$)/i.test(value)) return true;
  if (/\/video\//i.test(value)) return true;
  if (/video\/(mp4|webm|quicktime)/i.test(value)) return true;
  return false;
}

function cardImageUrl(card) {
  if (!card || typeof card !== "object") return "";
  return card.resizableImageUrl || card.resizedImageUrl || card.originalImageUrl
    || card.image_url || card.imageUrl || card.url || "";
}

function videoPoster(video) {
  if (!video || typeof video !== "object") return "";
  return video.videoPreviewImageUrl || video.previewImageUrl || video.thumbnailUrl
    || video.videoPreviewImageURL || "";
}

function videoUrl(video) {
  if (!video || typeof video !== "object") return "";
  return video.videoHdUrl || video.videoSdUrl || video.videoUrl || video.url || "";
}

function uniqueHttp(values) {
  const out = [];
  for (const value of values) {
    if (isHttp(value) && !out.includes(value)) out.push(value);
  }
  return out;
}

/**
 * What the card and the dialog should show for one ad (P4.2 STEP 2a).
 *
 * - ``kind``: "video" | "image" | "carousel" | "none"
 * - ``posterUrl``: the cached copy first (our storage, so it cannot expire), then the
 *   video's own cover image, then the first real image, else null
 * - ``imageUrls``: real images only — a video URL is NEVER in this list
 * - ``videoUrls``: the video files (opened as links, never embedded as an image)
 */
export function adPreview(rawJson = {}, ad = {}) {
  const raw = rawJson && typeof rawJson === "object" ? rawJson : {};
  const snapshot = raw.snapshot && typeof raw.snapshot === "object" ? raw.snapshot : {};
  const videos = [
    ...(Array.isArray(snapshot.videos) ? snapshot.videos : []),
    ...(Array.isArray(snapshot.extraVideos) ? snapshot.extraVideos : []),
  ];
  const cards = [
    ...(Array.isArray(snapshot.cards) ? snapshot.cards : []),
    ...(Array.isArray(raw.cards) ? raw.cards : []),
  ];

  const videoUrls = uniqueHttp([
    ...videos.map(videoUrl),
    ...(Array.isArray(ad.creativeUrls) ? ad.creativeUrls.filter(isVideoUrl) : []),
    ...(Array.isArray(ad.videoUrls) ? ad.videoUrls : []),
    raw.videoHdUrl,
    raw.videoSdUrl,
    raw.video_hd_url,
    raw.video_sd_url,
  ]);

  const imageUrls = uniqueHttp([
    ad.previewCacheUrl,
    ...videos.map(videoPoster),
    ...cards.map(cardImageUrl),
    ...urlsFrom(snapshot.images),
    ...urlsFrom(snapshot.extraImages),
    ...(Array.isArray(ad.creativeUrls) ? ad.creativeUrls.filter((url) => !isVideoUrl(url)) : []),
    raw.resizedImageUrl,
    raw.originalImageUrl,
    raw.image_url,
  ].filter((url) => !isVideoUrl(url) && !(
    ad.previewCacheUrl && ad.previewSourceUrl && url === ad.previewSourceUrl
  )));

  const posterUrl = ad.previewCacheUrl && isHttp(ad.previewCacheUrl)
    ? ad.previewCacheUrl
    : (imageUrls.find((url) => url !== ad.previewCacheUrl) || null);

  // A video ad stays a video however many stills it carries: its poster strip is not a
  // carousel. The cached copy of the poster never counts as a second image.
  let kind = "none";
  if (videoUrls.length) kind = "video";
  else if (imageUrls.length > 1) kind = "carousel";
  else if (imageUrls.length === 1) kind = "image";

  return { kind, posterUrl, imageUrls, videoUrls };
}

/**
 * The platform chips of the dialog header (P4.2 STEP 4).
 * Unknown platform strings are shown capitalised rather than dropped.
 */
export const PLATFORM_LABELS = Object.freeze({
  facebook: "Facebook",
  instagram: "Instagram",
  threads: "Threads",
  whatsapp: "WhatsApp",
  messenger: "Messenger",
  audience_network: "Audience Network",
  tiktok: "TikTok",
});

export function platformChips(values = []) {
  const out = [];
  for (const value of Array.isArray(values) ? values : []) {
    const key = String(value || "").trim().toLowerCase();
    if (!key || out.some((chip) => chip.key === key)) continue;
    const label = PLATFORM_LABELS[key] || key.charAt(0).toUpperCase() + key.slice(1);
    out.push({ key, label });
  }
  return out;
}

/**
 * The four stat tiles under the hero. A missing value is ABSENT, never "0" or
 * "undefined" (P4.2 STEP 4).
 */
export function adStatTiles(ad = {}) {
  const tiles = [];
  const start = text(ad.startDate);
  if (start) tiles.push({ label: "Started", value: start });
  const end = text(ad.endDate);
  if (end) tiles.push({ label: ad.isActive === false ? "End" : "Last shown", value: end });
  // Number(null) is 0, so null/"" must be rejected before the numeric check: a missing
  // value is absent, never "0 days".
  const days = ad.daysRunning === null || ad.daysRunning === undefined || ad.daysRunning === ""
    ? null
    : number(ad.daysRunning);
  if (days !== null) tiles.push({ label: "Running", value: `${days} days` });
  const variants = ad.variants === null || ad.variants === undefined || ad.variants === ""
    ? null
    : number(ad.variants);
  if (variants !== null && variants > 0) tiles.push({ label: "Variants", value: String(variants) });
  return tiles;
}

const TECHNICAL_LABELS = new Set([
  "Page id", "Page category", "Page likes", "Hidden ads", "Ad archive id", "Collation id",
  "Gated type", "Data status", "Sensitive content", "AI-created media", "AAA eligible",
  "Reported by users", "Impressions index", "System status",
]);

/** The collapsed "Technical details" rows, taken from the built groups. */
export function adTechnicalRows(details = {}) {
  const rows = [];
  for (const group of details.groups || []) {
    for (const field of group.fields || []) {
      if (TECHNICAL_LABELS.has(field.label) && text(field.value)) {
        rows.push({ label: field.label, value: field.value, kind: field.kind || null });
      }
    }
  }
  return rows;
}

/** "Where it runs": the platforms and the countries actually captured. */
export function adWhere(details = {}) {
  const rows = [];
  for (const group of details.groups || []) {
    if (group.title !== "Where it runs") continue;
    for (const field of group.fields || []) {
      if (text(field.value)) rows.push({ label: field.label, value: field.value });
    }
  }
  return rows;
}

/** The landing link and the CTA pill of the "Call to action and landing link" card. */
export function adCallToAction(ad = {}, details = {}) {
  let landing = "";
  let cta = text(ad.ctaText);
  for (const group of details.groups || []) {
    for (const field of group.fields || []) {
      if (field.label === "Landing link" && text(field.value)) landing = text(field.value);
      if (field.label === "CTA" && !cta && text(field.value)) cta = text(field.value);
    }
  }
  return { cta: cta || null, landingUrl: landing || null };
}

/**
 * Groups: Who, When, Where it runs, Creative, Meta labels.
 * A field with no value is simply absent here; the card lists the known gaps once.
 */
export function buildAdDetails(rawJson = {}, ad = {}) {
  const raw = rawJson && typeof rawJson === "object" ? rawJson : {};
  const snapshot = raw.snapshot && typeof raw.snapshot === "object" ? raw.snapshot : {};
  const pageInfo = raw.pageInfo && typeof raw.pageInfo === "object" ? raw.pageInfo : {};
  const page = pageInfo.page && typeof pageInfo.page === "object" ? pageInfo.page : {};
  const adLibraryPageInfo = pageInfo.adLibraryPageInfo?.pageInfo || {};
  const isActive = ad.isActive !== false;

  const who = [
    { label: "Page", value: text(raw.pageName || snapshot.pageName || page.name) },
    { label: "Page id", value: text(raw.pageId || raw.pageID || page.id) },
    { label: "Page category", value: text(snapshot.pageCategories) },
    { label: "Page likes", value: text(snapshot.pageLikeCount) },
    { label: "Hidden ads", value: text(adLibraryPageInfo.hiddenAds) },
  ];

  const when = [
    { label: "Start", value: text(ad.startDate || raw.startDateFormatted) },
    // On an ACTIVE ad Meta's endDate is only the last day it was shown, so it is not
    // an end date. "End" is shown for an inactive ad only.
    { label: isActive ? "Last shown" : "End", value: text(ad.endDate || raw.endDateFormatted) },
    { label: "Running", value: number(ad.daysRunning) === null ? "" : `${ad.daysRunning} days` },
    // P11: say what the status rests on, and keep the stored flag for anyone comparing.
    { label: "Status", value: isActive ? "active" : "ended" },
    { label: "Status basis", value: text(ad.statusBasis) },
    { label: "Stored is_active", value: ad.storedIsActive === null || ad.storedIsActive === undefined ? "" : String(ad.storedIsActive) },
  ];

  const where = [
    { label: "Platforms", value: text(ad.publisherPlatforms || raw.publisherPlatform) },
    { label: "Countries", value: text(raw.targetedOrReachedCountries) },
    { label: "Country captured", value: text(ad.countryCaptured) },
  ];

  const videos = adVideos(raw);
  const creative = [
    { label: "Title", value: text(snapshot.title) },
    { label: "Ad text", value: text(snapshot.body?.text || ad.adText) },
    { label: "Caption", value: text(snapshot.caption) },
    { label: "CTA", value: text(snapshot.ctaText || snapshot.ctaType || ad.ctaText) },
    { label: "Format", value: text(snapshot.displayFormat || ad.adFormat) },
    { label: "Variants", value: text(raw.collationCount) },
    { label: "Landing link", value: text(snapshot.linkUrl), kind: "url" },
    { label: "Link description", value: text(snapshot.linkDescription) },
    // Images are shown as a thumbnail gallery instead of a URL row.
    ...videos.map((url, index) => ({
      label: videos.length > 1 ? `Video ${index + 1}` : "Video",
      value: url,
      kind: "url",
    })),
  ];

  const meta = [
    { label: "Ad archive id", value: text(ad.adArchiveId || raw.adArchiveId || raw.adArchiveID) },
    { label: "Collation id", value: text(raw.collationId) },
    { label: "Gated type", value: text(raw.gatedType) },
    { label: "Data status", value: text(raw.hideDataStatus) },
    { label: "Sensitive content", value: text(raw.containsSensitiveContent) },
    { label: "AI-created media", value: text(raw.containsDigitalCreatedMedia) },
    { label: "AAA eligible", value: text(raw.isAaaEligible) },
    { label: "Reported by users", value: text(raw.reportCount) },
    { label: "Impressions index", value: text(raw.impressionsWithIndex?.impressionsIndex) },
    { label: "System status", value: text(pageInfo.adLibrarySystemStatus?.systemStatus) },
  ];

  const groups = [
    { title: "Who", fields: who },
    { title: "When", fields: when },
    { title: "Where it runs", fields: where },
    { title: "Creative", fields: creative },
    { title: "Meta labels", fields: meta },
  ]
    .map((group) => ({ ...group, fields: group.fields.filter((field) => field.value !== "") }))
    .filter((group) => group.fields.length > 0);

  return {
    groups,
    images: adImages(raw, ad),
    videos,
    preview: adPreview(raw, ad),
    isActive,
    // P5 STEP 3e: TikTok ads have no Meta Ad Library page; the dialog offers the TikTok
    // post/landing URL instead and labels the button "Open on TikTok".
    platform: ad.platform || "meta",
    adLibraryUrl: (ad.platform === "tiktok")
      ? (ad.adDetailUrl || ad.landingUrl || null)
      : metaAdLibraryUrl(ad.adArchiveId || raw.adArchiveId || raw.adArchiveID),
    notProvided: [...NOT_PROVIDED_FOR_LK],
  };
}

// ---------------------------------------------------------------- P5.1 TikTok ---

/** "5 Nov 2026" (en-GB, UTC) for a stored timestamp/date, or null. */
export function formatAdDate(value) {
  const raw = text(value);
  if (!raw) return null;
  const date = new Date(raw);
  if (Number.isNaN(date.getTime())) return null;
  return new Intl.DateTimeFormat("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  }).format(date);
}

function trimOneDecimal(value) {
  return Number(value).toFixed(1).replace(/\.0$/, "");
}

/** "2.3K" / "11.3K" / "733.2K" / "1.2M"; a real 0 stays "0", unknown is null. */
export function compactNumber(value) {
  if (value === null || value === undefined || value === "" || typeof value === "boolean") return null;
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < 0) return null;
  if (parsed >= 1000000) return `${trimOneDecimal(parsed / 1000000)}M`;
  if (parsed >= 1000) return `${trimOneDecimal(parsed / 1000)}K`;
  return String(Math.trunc(parsed));
}

/** The exact number for a title/tooltip ("2,314"), or null. */
export function exactNumber(value) {
  if (value === null || value === undefined || value === "" || typeof value === "boolean") return null;
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < 0) return null;
  return Math.trunc(parsed).toLocaleString("en-US");
}

/** "0:10" from a duration in seconds, or null. */
export function formatDuration(seconds) {
  if (seconds === null || seconds === undefined || seconds === "") return null;
  const parsed = Number(seconds);
  if (!Number.isFinite(parsed) || parsed < 0) return null;
  const total = Math.round(parsed);
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
}

/**
 * A retention share as a percentage string. The stored TikTok data uses 0-1
 * (0.1675 = 16.75%); 0-100 values are also accepted.
 */
export function retentionPercent(value) {
  const width = retentionWidth(value);
  if (width === null) return null;
  return `${trimOneDecimal(width)}%`;
}

/** The same value as a 0-100 bar width, or null. */
export function retentionWidth(value) {
  if (value === null || value === undefined || value === "") return null;
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < 0) return null;
  const percent = parsed <= 1 ? parsed * 100 : parsed;
  if (percent > 100) return null;
  return percent;
}

const OBJECTIVE_LABELS = {
  campaign_objective_traffic: "Traffic",
  campaign_objective_conversions: "Conversions",
  campaign_objective_video_views: "Video Views",
  campaign_objective_reach: "Reach",
  campaign_objective_app_install: "App Installs",
  campaign_objective_lead_generation: "Lead Generation",
  campaign_objective_product_sales: "Product Sales",
  campaign_objective_awareness: "Awareness",
  campaign_objective_engagement: "Engagement",
};

function titleWords(value) {
  return String(value)
    .replace(/[_-]+/g, " ")
    .replace(/\b\w/g, (char) => char.toUpperCase())
    .trim();
}

/** Decode a TikTok objective code; an unknown value is shown as stored. */
export function decodeObjective(value) {
  const raw = text(value);
  if (!raw) return null;
  if (OBJECTIVE_LABELS[raw]) return OBJECTIVE_LABELS[raw];
  if (raw.startsWith("campaign_objective_")) {
    return titleWords(raw.slice("campaign_objective_".length));
  }
  return raw;
}

const INDUSTRY_LABELS = {
  "14000000000": "Beauty & Personal Care",
  "14103000000": "Skincare",
};

/** Decode a TikTok industry id/label; an unknown value is shown as stored. */
export function decodeIndustry(value, id) {
  const candidates = [text(value), text(id)];
  for (const candidate of candidates) {
    if (!candidate) continue;
    const key = candidate.startsWith("label_") ? candidate.slice(6) : candidate;
    if (INDUSTRY_LABELS[key]) return INDUSTRY_LABELS[key];
  }
  const raw = text(value);
  if (raw) return raw;
  const rawId = text(id);
  if (!rawId) return null;
  return rawId.startsWith("label_") ? rawId.slice(6) : rawId;
}

const LANGUAGE_LABELS = {
  si: "Sinhala",
  en: "English",
  ta: "Tamil",
};

/** "Sinhala" for "si"; an unknown language is shown as stored. */
export function decodeLanguage(value) {
  const raw = text(value);
  if (!raw) return null;
  return LANGUAGE_LABELS[raw.toLowerCase()] || raw;
}

/** "TikTok top ad" / "TikTok boosted post". */
export function tiktokSourceLabel(source) {
  if (source === "tiktok_creative_center") return "TikTok top ad";
  if (source === "tiktok_spark") return "TikTok boosted post";
  return source ? String(source) : "TikTok ad";
}

/** "Ranked top ad" / "Boosted post"; never "Active" for TikTok. */
export function tiktokStatusLabel(source) {
  if (source === "tiktok_creative_center") return "Ranked top ad";
  if (source === "tiktok_spark") return "Boosted post";
  return null;
}

/** The honest TikTok footnote; Meta keeps its own "not provided" line. */
export function tiktokFootnote() {
  return "TikTok does not publish spend, reach or audience size for Sri Lanka.";
}

/** "Matched by landing domain (janet.lk)" from the stored match method. */
export function tiktokMatchNote(method) {
  const raw = text(method);
  if (!raw) return null;
  if (raw.startsWith("landing domain ")) {
    return `Matched by landing domain (${raw.slice("landing domain ".length)})`;
  }
  if (raw.startsWith("Adyntel resolved ")) {
    return `Matched by TikTok handle (${raw.slice("Adyntel resolved ".length)})`;
  }
  if (raw.startsWith("brand name ")) {
    return `Matched by brand name (${raw.slice("brand name ".length)})`;
  }
  if (/mention/i.test(raw)) return "Matched by @mention";
  if (/handle/i.test(raw)) return `Matched by TikTok handle (${raw})`;
  return `Matched by ${raw}`;
}

function tiktokData(ad = {}) {
  return ad && ad.tiktok && typeof ad.tiktok === "object" ? ad.tiktok : {};
}

function firstPresent(objects, keys) {
  for (const object of objects) {
    if (!object || typeof object !== "object") continue;
    for (const key of keys) {
      if (object[key] !== null && object[key] !== undefined && object[key] !== "") {
        return object[key];
      }
    }
  }
  return null;
}

/** "First seen": capture date for a top ad, posted date for a boosted post. */
export function tiktokFirstSeen(ad = {}) {
  const data = tiktokData(ad);
  const source = ad.source === "tiktok_spark" ? (ad.startDate || data.firstSeen) : (data.firstSeen || ad.capturedAt || ad.startDate);
  const value = formatAdDate(source);
  return value ? { label: "First seen", value } : null;
}

/** The single "First seen" tile that replaces Started / Running N days. */
export function tiktokStatTiles(ad = {}) {
  const first = tiktokFirstSeen(ad);
  return first ? [first] : [];
}

/** Likes, comments, shares and plays, only when the source really has them. */
export function tiktokEngagement(ad = {}) {
  const data = tiktokData(ad);
  const metrics = data.metrics && typeof data.metrics === "object" ? data.metrics : {};
  const raw = data.raw && typeof data.raw === "object" ? data.raw : {};
  const stats = raw.stats && typeof raw.stats === "object" ? raw.stats : {};
  const definitions = [
    { key: "likes", label: "Likes", keys: ["likes", "digg_count"] },
    { key: "comments", label: "Comments", keys: ["comments", "comment_count"] },
    { key: "shares", label: "Shares", keys: ["shares", "share_count"] },
    { key: "plays", label: "Plays", keys: ["views", "play_count", "playCount"] },
  ];
  const tiles = [];
  for (const definition of definitions) {
    const value = firstPresent([metrics, raw, stats], definition.keys);
    const compact = compactNumber(value);
    if (compact === null) continue;
    tiles.push({
      key: definition.key,
      label: definition.label,
      value: compact,
      exact: exactNumber(value),
    });
  }
  return tiles;
}

/** CTR percentile/rank, likes rank and budget tier; each may be null. */
export function tiktokPerformance(ad = {}) {
  const data = tiktokData(ad);
  const metrics = data.metrics && typeof data.metrics === "object" ? data.metrics : {};
  const raw = data.raw && typeof data.raw === "object" ? data.raw : {};
  const top = firstPresent([metrics, raw], ["ctr_top_percent", "ctrTopPercent"]);
  const rank = firstPresent([metrics, raw], ["ctr_rank", "ctrRank"]);
  const likesRank = firstPresent([metrics, raw], ["likes_rank", "likesRank"]);
  const budget = firstPresent([metrics, raw], ["budget_level", "budgetLevel"]) || ad.budgetTier || null;
  return {
    ctr: top === null ? null : { topPercent: Number(top), rank: rank === null ? null : Number(rank) },
    likesRank: likesRank === null ? null : Number(likesRank),
    budgetLevel: budget ? String(budget) : null,
  };
}

/** The three retention bars, in the order TikTok reports them. */
export function tiktokRetention(ad = {}) {
  const data = tiktokData(ad);
  const metrics = data.metrics && typeof data.metrics === "object" ? data.metrics : {};
  const raw = data.raw && typeof data.raw === "object" ? data.raw : {};
  const definitions = [
    { key: "2s", label: "Still watching at 2s", value: firstPresent([metrics, raw], ["retention_2s", "retention2s"]) },
    { key: "6s", label: "Still watching at 6s", value: firstPresent([metrics, raw], ["retention_6s", "retention6s"]) },
    { key: "end", label: "Still watching at the end", value: firstPresent([metrics, raw], ["retention_end", "retentionEnd"]) },
  ];
  return definitions
    .map((definition) => {
      const percent = retentionPercent(definition.value);
      const width = retentionWidth(definition.value);
      return percent === null ? null : {
        key: definition.key,
        label: definition.label,
        percent,
        width,
        raw: Number(definition.value),
      };
    })
    .filter(Boolean);
}

/** Objective and industry pills, decoded from codes with a raw fallback. */
export function tiktokObjectiveIndustry(ad = {}) {
  const data = tiktokData(ad);
  const raw = data.raw && typeof data.raw === "object" ? data.raw : {};
  const objectiveRaw = data.objective || raw.objective || null;
  const industryRaw = data.industry || raw.industry || null;
  const industryId = data.industryId || raw.industryId || null;
  const objectives = Array.isArray(data.objectives) && data.objectives.length
    ? data.objectives
    : (Array.isArray(raw.objectives) ? raw.objectives : []);
  const objective = decodeObjective(objectiveRaw);
  const industry = decodeIndustry(industryRaw, industryId);
  return {
    objective: objective ? { label: objective, raw: objectiveRaw } : null,
    industry: industry ? { label: industry, raw: industryRaw || industryId } : null,
    objectives: objectives.map((value) => decodeObjective(value)).filter(Boolean),
  };
}

/** Countries/region actually captured; never the word "tiktok". */
export function tiktokWhere(ad = {}) {
  const data = tiktokData(ad);
  const raw = data.raw && typeof data.raw === "object" ? data.raw : {};
  const countries = Array.isArray(data.countries) && data.countries.length
    ? data.countries
    : (Array.isArray(raw.countries) ? raw.countries : []);
  const rows = [];
  if (countries.length) rows.push({ label: "Countries", value: countries.join(", ") });
  const region = data.region || raw.region || raw.countryCode || data.countryCaptured;
  if (region) {
    const upper = String(region).toUpperCase();
    if (!countries.some((country) => String(country).toUpperCase() === upper)) {
      rows.push({ label: "Region", value: String(region) });
    }
  }
  return rows;
}

/** Landing page, TikTok post and Creative Center links that really exist. */
export function tiktokLinks(ad = {}) {
  const data = tiktokData(ad);
  const raw = data.raw && typeof data.raw === "object" ? data.raw : {};
  return {
    landingUrl: data.landingUrl || raw.landingPageUrl || null,
    landingDomain: data.landingDomain || raw.landingDomain || null,
    postUrl: data.postUrl || (ad.source === "tiktok_spark" ? (ad.adDetailUrl || raw.url || null) : null),
    creativeCenterUrl: data.creativeCenterUrl
      || (ad.source === "tiktok_creative_center" ? (ad.adDetailUrl || raw.url || null) : null),
  };
}

function hostOf(value) {
  const raw = text(value);
  if (!raw) return null;
  try {
    return new URL(raw).host;
  } catch (_) {
    return null;
  }
}

function videoQuality(raw = {}) {
  const qualities = [
    ["videoUrl1080p", "1080p"],
    ["videoUrl720p", "720p"],
    ["videoUrl540p", "540p"],
    ["videoUrl480p", "480p"],
    ["videoUrl360p", "360p"],
  ];
  const found = qualities
    .filter(([key]) => typeof raw[key] === "string" && raw[key].startsWith("http"))
    .map(([, label]) => label);
  return found.length ? found.join(", ") : null;
}

function technicalValue(value) {
  if (value === null || value === undefined || value === "") return null;
  if (Array.isArray(value)) {
    if (!value.length) return null;
    if (value.every((item) => ["string", "number", "boolean"].includes(typeof item))) {
      return value.join(", ");
    }
    return JSON.stringify(value);
  }
  if (typeof value === "object") {
    if (!Object.keys(value).length) return null;
    return JSON.stringify(value);
  }
  return String(value);
}

/** Long values are shortened for display; the full value stays copyable. */
export function truncateText(value, limit = 120) {
  const raw = text(value);
  if (!raw) return "";
  const max = Number(limit) > 8 ? Math.trunc(Number(limit)) : 120;
  return raw.length <= max ? raw : `${raw.slice(0, max - 1)}…`;
}

const METRIC_LABELS = {
  reach_rank: "Reach rank",
  countries_count: "Countries count",
  saves: "Saves",
  downloads: "Downloads",
  is_spark: "Is Spark ad",
  preview_cache_key: "Preview cache key",
  preview_cache_url: "Preview cache URL",
  preview_source_url: "Preview source URL",
};

const RAW_LABELS = {
  rank: "Rank",
  rankedAmong: "Ranked among",
  period: "Period (days)",
  sortBy: "Sort by",
  source: "TikTok source",
  cvrRank: "CVR rank",
  videoId: "Video id",
  width: "Width",
  height: "Height",
  keywords: "Keywords",
  isSparkAd: "Is Spark ad (raw)",
  isSearchAd: "Is search ad",
  scrapedAt: "Scraped at",
  searchQuery: "Search query",
  hasVoiceOver: "Has voice over",
  view2sRateRank: "2s view rate rank",
  view6sRateRank: "6s view rate rank",
  patternLabels: "Pattern labels",
  tag: "Tag",
  retentionCurve: "Retention curve",
  reachRank: "Reach rank (raw)",
  countriesCount: "Countries count (raw)",
  videoUrl360p: "Video URL (360p)",
  videoUrl480p: "Video URL (480p)",
  videoUrl540p: "Video URL (540p)",
  videoUrl720p: "Video URL (720p)",
  videoUrl1080p: "Video URL (1080p)",
  fingerprint: "Fingerprint",
  stats: "Stats (raw)",
  posted_at: "Posted at",
  is_ad: "Is ad",
  aweme_id: "TikTok ad id (raw)",
};

const METRIC_SKIP = new Set([
  "likes", "comments", "shares", "views", "ctr_rank", "ctr_top_percent", "likes_rank",
  "budget_level", "retention_2s", "retention_6s", "retention_end", "match_method",
  "tiktok_ad_id", "region", "music",
]);

const RAW_SKIP = new Set([
  "id", "url", "coverUrl", "image_url", "landingPageUrl", "landingDomain", "brandName",
  "adLanguage", "countries", "countryCode", "objective", "objectives", "industry",
  "industryId", "industryGroup", "budgetLevel", "durationSeconds", "music", "region",
  "adTitle", "likes", "comments", "shares", "ctrRank", "ctrTopPercent", "likesRank",
  "retention2s", "retention6s", "retentionEnd", "aweme_id", "desc",
]);

function humanKey(key) {
  return String(key)
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/[_-]+/g, " ")
    .replace(/\b\w/g, (char) => char.toUpperCase())
    .trim();
}

/**
 * EVERY non-empty stored TikTok field, as readable label/value rows.
 *
 * Dedicated rows cover the values the tiles already show; the remaining metrics and
 * raw_json keys are appended with unique labels. Long values are truncated for display
 * and carry the full value for the copy button.
 */
export function tiktokTechnicalRows(ad = {}) {
  const data = tiktokData(ad);
  const metrics = data.metrics && typeof data.metrics === "object" ? data.metrics : {};
  const raw = data.raw && typeof data.raw === "object" ? data.raw : {};
  const rows = [];
  const seen = new Set();

  const add = (label, value, kind = "text") => {
    const full = technicalValue(value);
    if (full === null) return;
    let finalLabel = label;
    if (seen.has(finalLabel)) finalLabel = `${label} (raw)`;
    let counter = 2;
    while (seen.has(finalLabel)) {
      finalLabel = `${label} (raw ${counter})`;
      counter += 1;
    }
    seen.add(finalLabel);
    const isUrl = kind === "url" || isHttp(full);
    rows.push({
      label: finalLabel,
      value: isUrl ? truncateUrl(full) : truncateText(full, 120),
      full,
      kind: isUrl ? "url" : "text",
      copy: isUrl || full.length > 40,
    });
  };

  add("Ad id", ad.adArchiveId || data.tiktokAdId || raw.id);
  add("Fingerprint", raw.fingerprint);
  add("First seen", data.firstSeen || ad.capturedAt);
  add("Last seen", data.lastSeen || ad.lastSeenAt);
  add("Source", ad.source);
  add("Match method", data.matchMethod);
  add("Brand name (TikTok)", data.brandName || raw.brandName);
  add("Music", data.music || (raw.music && typeof raw.music === "object" ? raw.music.title : raw.music));
  add("Region", data.region || raw.region || raw.countryCode || data.countryCaptured);
  add("Countries", Array.isArray(data.countries) && data.countries.length ? data.countries.join(", ") : raw.countries);
  add("Video quality", videoQuality(raw));
  add("Cover URL host", hostOf(data.coverUrl || raw.coverUrl || raw.image_url));
  add("Cover URL", data.coverUrl || raw.coverUrl || raw.image_url, "url");
  add("Landing domain", data.landingDomain || raw.landingDomain);
  add("Landing page", data.landingUrl || raw.landingPageUrl, "url");
  add("TikTok post", data.postUrl, "url");
  add("Creative Center", data.creativeCenterUrl, "url");
  add("Duration", data.durationSeconds != null ? `${data.durationSeconds}s` : (raw.durationSeconds != null ? `${raw.durationSeconds}s` : null));
  add("Ad language", data.adLanguage || raw.adLanguage);
  add("Budget tier", data.budgetLevel || raw.budgetLevel || ad.budgetTier);
  add("Objective", data.objective || raw.objective);
  add("Objectives", data.objectives?.length ? data.objectives.join(", ") : raw.objectives);
  add("Industry", data.industry || raw.industry);
  add("Industry ID", data.industryId || raw.industryId);
  add("Industry group", data.industryGroup || raw.industryGroup);

  for (const [key, value] of Object.entries(metrics)) {
    if (METRIC_SKIP.has(key)) continue;
    add(METRIC_LABELS[key] || humanKey(key), value);
  }
  for (const [key, value] of Object.entries(raw)) {
    if (RAW_SKIP.has(key)) continue;
    add(RAW_LABELS[key] || humanKey(key), value);
  }
  return rows;
}

/** The one-line stats row on the TikTok card; only values that exist. */
export function tiktokCardStats(ad = {}) {
  const data = tiktokData(ad);
  const metrics = data.metrics && typeof data.metrics === "object" ? data.metrics : {};
  const stats = [];
  for (const [key, label] of [["likes", "likes"], ["comments", "comments"], ["shares", "shares"]]) {
    const value = compactNumber(metrics[key]);
    if (value !== null) stats.push({ key, label, value, exact: exactNumber(metrics[key]) });
  }
  const top = firstPresent([metrics], ["ctr_top_percent"]);
  if (top !== null) {
    stats.push({
      key: "ctr",
      label: "CTR",
      value: `Top ${Number(top)}% CTR`,
      exact: metrics.ctr_rank !== null && metrics.ctr_rank !== undefined
        ? `CTR rank ${metrics.ctr_rank} · relative ranking, not actual CTR`
        : "Relative ranking, not actual CTR",
    });
  }
  return stats;
}


// ---------------------------------------------------------------- P8 Google ---

/** "Google Search ad" / "Google Display ad" / "YouTube ad". */
export function googleSourceLabel(ad = {}) {
  const surface = String(ad.surface || "").toLowerCase();
  if (surface === "youtube") return "YouTube ad";
  if (surface === "search") return "Google Search ad";
  if (surface === "display") return "Google Display ad";
  const format = String(ad.adFormat || "").toLowerCase();
  if (format === "video") return "YouTube ad";
  if (format === "text") return "Google Search ad";
  return "Google Display ad";
}

export function googleFormatLabel(ad = {}) {
  const format = String(ad.adFormat || "").toLowerCase();
  if (format === "text") return "Text";
  if (format === "image") return "Image";
  if (format === "video") return "Video";
  return format ? format[0].toUpperCase() + format.slice(1) : "Ad";
}

export function googleStatusLabel(ad = {}) {
  const date = formatAdDate(ad.lastShown || ad.endDate);
  return date ? `Last shown ${date}` : "Google ad";
}

export function googleFootnote() {
  return "Google does not publish spend or impressions for Sri Lanka.";
}

/** Every non-empty Google field, as readable Technical-details rows. */
export function googleTechnicalRows(ad = {}) {
  const google = ad.google && typeof ad.google === "object" ? ad.google : {};
  const metrics = google.metrics && typeof google.metrics === "object" ? google.metrics : {};
  const raw = google.raw && typeof google.raw === "object" ? google.raw : {};
  const rows = [];
  const seen = new Set();
  const add = (label, value, kind = "text") => {
    const full = technicalValue(value);
    if (full === null) return;
    if (/impression|spend|reach/i.test(label)) return;
    let finalLabel = label;
    if (seen.has(finalLabel)) finalLabel = `${label} (raw)`;
    let counter = 2;
    while (seen.has(finalLabel)) {
      finalLabel = `${label} (raw ${counter})`;
      counter += 1;
    }
    seen.add(finalLabel);
    const isUrl = kind === "url" || isHttp(full);
    rows.push({
      label: finalLabel,
      value: isUrl ? truncateUrl(full) : truncateText(full, 120),
      full,
      kind: isUrl ? "url" : "text",
      copy: isUrl || full.length > 40,
    });
  };

  add("Ad id", ad.adArchiveId);
  add("Advertiser id", ad.advertiserId || raw.advertiserId);
  add("Advertiser name", ad.advertiserName || raw.advertiserName);
  add("Headline", ad.headline || raw.headline);
  add("Description", ad.description || raw.description || raw.body || raw.adText);
  add("Format", googleFormatLabel(ad));
  add("Surface", ad.surface || raw.platform);
  add("Landing page", ad.landingUrl || raw.destinationUrl || raw.landingDomain, "url");
  add("YouTube video id", ad.youtubeVideoId || raw.youtubeVideoId);
  add("YouTube duration (s)", ad.youtubeDurationSeconds ?? raw.youtubeDuration);
  add("Image URLs", Array.isArray(ad.imageUrls) && ad.imageUrls.length ? ad.imageUrls.join(", ") : raw.mediaUrls, "url");
  add("Regions", Array.isArray(ad.regions) && ad.regions.length ? ad.regions.join(", ") : raw.shownCountries);
  add("First shown", ad.firstShown || raw.firstShown);
  add("Last shown", ad.lastShown || raw.lastShown);
  add("Variations", ad.variationsCount ?? raw.variationsCount);
  add("Match method", ad.matchMethod || raw.matchMethod);
  add("Transparency Center", ad.adDetailUrl, "url");
  add("Days shown", raw.daysShown);
  add("Verified advertiser", raw.isVerified);
  add("Preview URL", raw.previewUrl, "url");
  add("Media URLs", raw.mediaUrls, "url");
  add("Call to action", raw.callToAction);
  add("Destination URL", raw.destinationUrl, "url");
  add("Platform", raw.platform);
  add("Region", raw.region);
  add("Shown countries", raw.shownCountries);
  add("Video detail", raw.video_detail);
  for (const [key, value] of Object.entries(metrics)) {
    add(humanKey(key), value);
  }
  for (const [key, value] of Object.entries(raw)) {
    if (key === "video_detail") continue;
    add(humanKey(key), value);
  }
  return rows;
}

/** P19: Google days shown, from the stored value or an inclusive first/last span. */
export function googleDaysShown(ad = {}) {
  const raw = (ad.google && ad.google.raw) || {};
  const stored = raw.daysShown === null || raw.daysShown === undefined || raw.daysShown === ""
    ? null
    : Number(raw.daysShown);
  if (Number.isFinite(stored) && stored >= 0) return stored;
  const first = Date.parse(ad.firstShown || raw.firstShown || "");
  const last = Date.parse(ad.lastShown || raw.lastShown || "");
  if (!Number.isFinite(first) || !Number.isFinite(last) || last < first) return null;
  return Math.round((last - first) / (1000 * 60 * 60 * 24)) + 1;
}

/**
 * P19: the Google popup "Key facts" grid, first thing after the hero.
 * Duplicates that already appear here are hidden from Technical details.
 */
export function googleKeyFacts(ad = {}) {
  const raw = (ad.google && ad.google.raw) || {};
  const days = googleDaysShown(ad);
  const rows = [
    ["First shown", formatAdDate(ad.firstShown || raw.firstShown)],
    ["Last shown", formatAdDate(ad.lastShown || raw.lastShown)],
    ["Days shown", days === null ? null : String(days)],
    ["Surface", googleSourceLabel(ad)],
    ["Advertiser", ad.advertiserName || raw.advertiserName || null],
    ["Format", googleFormatLabel(ad)],
    ["Regions", Array.isArray(ad.regions) && ad.regions.length ? ad.regions.join(", ") : null],
    ["Landing domain", raw.landingDomain || null],
  ];
  return rows
    .filter(([, value]) => value)
    .map(([label, value]) => ({ label, value }));
}

/** The labels already shown in Key facts: Technical details must not repeat them. */
export const GOOGLE_KEY_FACT_LABELS = Object.freeze(
  new Set(["First shown", "Last shown", "Days shown", "Surface", "Advertiser", "Format",
    "Regions", "Landing domain"]),
);

/** P19: drop the "(raw)" duplicates the technical builder appends. */
export function withoutRawDuplicates(rows = []) {
  return rows.filter((row) => !/\(raw( \d+)?\)$/.test(String(row?.label || "")));
}


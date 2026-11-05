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
  ].filter((url) => !isVideoUrl(url)));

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
    { label: "Status", value: isActive ? "active" : "stopped" },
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

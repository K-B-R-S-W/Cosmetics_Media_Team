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

/** Every image of the ad, de-duplicated, for the thumbnail gallery. */
export function adImages(rawJson = {}, ad = {}) {
  const raw = rawJson && typeof rawJson === "object" ? rawJson : {};
  const snapshot = raw.snapshot && typeof raw.snapshot === "object" ? raw.snapshot : {};
  const images = [
    ...urlsFrom(snapshot.images),
    ...urlsFrom(snapshot.extraImages),
    ...(Array.isArray(ad.creativeUrls) ? ad.creativeUrls.filter(isHttp) : []),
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
    isActive,
    adLibraryUrl: metaAdLibraryUrl(ad.adArchiveId || raw.adArchiveId || raw.adArchiveID),
    notProvided: [...NOT_PROVIDED_FOR_LK],
  };
}

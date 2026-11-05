/**
 * Ad card details (P4.1 A2 follow-up).
 *
 * Turns one stored Meta ad payload into readable, grouped rows for the card's
 * "Details" expander. Pure functions so the grouping is unit-testable and the card
 * never decides what counts as "provided".
 */

export const NOT_PROVIDED_FOR_LK = Object.freeze([
  "spend",
  "reach",
  "impressions",
  "likes",
  "comments",
  "shares",
]);

function text(value) {
  if (value === null || value === undefined) return "";
  if (Array.isArray(value)) return value.filter(Boolean).join(", ");
  return String(value).trim();
}

function number(value) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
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
    if (typeof value === "string" && value.startsWith("http")) out.push(value);
  }
  return out;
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

  const who = [
    { label: "Page", value: text(raw.pageName || snapshot.pageName || page.name) },
    { label: "Page id", value: text(raw.pageId || raw.pageID || page.id) },
    { label: "Page category", value: text(snapshot.pageCategories) },
    { label: "Page likes", value: text(snapshot.pageLikeCount) },
    { label: "Hidden ads", value: text(adLibraryPageInfo.hiddenAds) },
  ];

  const when = [
    { label: "Start", value: text(ad.startDate || raw.startDateFormatted) },
    { label: "End", value: text(ad.endDate || raw.endDateFormatted) },
    { label: "Running", value: number(ad.daysRunning) === null ? "" : `${ad.daysRunning} days` },
    { label: "Status", value: ad.isActive === false ? "stopped" : "active" },
  ];

  const where = [
    { label: "Platforms", value: text(ad.publisherPlatforms || raw.publisherPlatform) },
    { label: "Countries", value: text(raw.targetedOrReachedCountries) },
    { label: "Country captured", value: text(ad.countryCaptured) },
  ];

  const creative = [
    { label: "Title", value: text(snapshot.title) },
    { label: "Ad text", value: text(snapshot.body?.text || ad.adText) },
    { label: "Caption", value: text(snapshot.caption) },
    { label: "CTA", value: text(snapshot.ctaText || snapshot.ctaType || ad.ctaText) },
    { label: "Format", value: text(snapshot.displayFormat || ad.adFormat) },
    { label: "Variants", value: text(raw.collationCount) },
    { label: "Landing link", value: text(snapshot.linkUrl) },
    { label: "Link description", value: text(snapshot.linkDescription) },
    { label: "Images", value: text(urlsFrom(snapshot.images).concat(urlsFrom(snapshot.extraImages))) },
    { label: "Videos", value: text(urlsFrom(snapshot.videos).concat(urlsFrom(snapshot.extraVideos))) },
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
    adLibraryUrl: metaAdLibraryUrl(ad.adArchiveId || raw.adArchiveId || raw.adArchiveID),
    notProvided: [...NOT_PROVIDED_FOR_LK],
  };
}

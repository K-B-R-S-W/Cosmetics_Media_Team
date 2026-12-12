/**
 * P7 — organic post media helpers.
 *
 * The media tile and the post popup must show only what the platform really stored:
 * a media type (never the classifier's "Other"), the ordered carousel images, a
 * durable cached thumbnail, and stat tiles only for known counts.
 */
import { formatDuration } from "./adDetails.js";
import { formatCount } from "./competitorPosts.js";

export const MEDIA_LABELS = {
  video: "Video",
  reel: "Reel",
  short: "Short",
  photo: "Photo",
  carousel: "Carousel",
  stream: "Stream",
  post: "Post",
};

const VIDEO_TYPES = new Set(["video", "reel", "short", "stream"]);
const NON_CATEGORY = new Set([
  "", "other", "general", "post", "reel", "video", "photo", "carousel", "short", "stream",
  "unknown", "none", "null",
]);

export function isVideoMedia(mediaType) {
  return VIDEO_TYPES.has(String(mediaType || "").toLowerCase());
}

/** The media chip: the stored media type, or a safe platform fallback (never "Other"). */
export function mediaTypeLabel(post = {}) {
  const mediaType = String(post.mediaType || "").toLowerCase();
  if (MEDIA_LABELS[mediaType]) return MEDIA_LABELS[mediaType];
  const duration = Number(post.durationSeconds);
  if (String(post.platform) === "youtube" && Number.isFinite(duration) && duration > 0 && duration <= 180) {
    return "Short";
  }
  if (["tiktok", "instagram"].includes(String(post.platform)) && Number.isFinite(duration) && duration > 0) {
    return "Reel";
  }
  if (Number.isFinite(duration) && duration > 0) return "Video";
  return "Post";
}

export function platformLabel(platform) {
  const value = String(platform || "").toLowerCase();
  if (value === "instagram") return "Instagram";
  if (value === "tiktok") return "TikTok";
  if (value === "facebook") return "Facebook";
  if (value === "youtube") return "YouTube";
  return value ? value[0].toUpperCase() + value.slice(1) : "Platform";
}

/** The real category chip; "Other"/"general"/a media type never becomes a chip. */
export function categoryLabel(contentType, productCategory) {
  for (const value of [contentType, productCategory]) {
    const raw = String(value || "").trim().toLowerCase();
    if (!raw || NON_CATEGORY.has(raw)) continue;
    return raw.replace(/[_-]+/g, " ").replace(/\b\w/g, (char) => char.toUpperCase());
  }
  return null;
}

function isImageUrl(value) {
  const url = String(value || "").trim();
  return url.startsWith("http") || url.startsWith("/");
}

function httpImages(values) {
  const out = [];
  for (const value of values || []) {
    const url = String(value || "").trim();
    if (isImageUrl(url) && !out.includes(url)) out.push(url);
  }
  return out;
}

/** The ordered media images for the tile/popup; the cached first image wins. */
export function postImages(post = {}) {
  return postImageCandidates(post)
    .filter((entry) => !entry.fallback)
    .map((entry) => entry.url);
}

/**
 * P9 STEP 3e: every candidate URL, best first, with where it comes from.
 *
 * 1. the cached poster (our bucket),
 * 2. the live platform thumbnail,
 * 3. the stored carousel/media images.
 *
 * A Reel whose cache object was deleted by the bucket lifecycle therefore falls back to
 * the live URL, and only when BOTH fail does the tile show the designed placeholder —
 * never an empty box.
 */
export function postImageCandidates(post = {}, { thumbnailOnly = false } = {}) {
  const mediaType = String(post.mediaType || "").toLowerCase();
  const cached = String(post.previewCacheUrl || "").trim();
  const live = String(post.thumbnailUrl || "").trim();
  const candidates = [];
  const push = (url, source, { fallback = false } = {}) => {
    if (!isImageUrl(url)) return;
    if (candidates.some((entry) => entry.url === url)) return;
    candidates.push(fallback ? { url, source, fallback: true } : { url, source });
  };
  if (thumbnailOnly) {
    push(cached, "cache");
    // The live CDN copy is the rescue path when the cached object is gone.
    push(live, "live", { fallback: candidates.length > 0 });
    return candidates;
  }
  if (isVideoMedia(mediaType)) {
    // A video has ONE poster. The cached copy and the live platform thumbnail are the same
    // picture, so when both exist the live one is only the rescue path, never a second
    // "image" (which showed up as a bogus 1/2 gallery strip in the Details popup).
    push(cached, "cache");
    push(live, "live", { fallback: candidates.length > 0 });
    return candidates;
  }
  const stored = httpImages(post.mediaUrls);
  if (stored.length) {
    // The cache replaces the FIRST carousel image (it is that same image), not the order.
    const ordered = isImageUrl(cached) ? [cached, ...stored.slice(1)] : stored;
    for (const url of ordered) push(url, url === cached ? "cache" : "media");
    // A dead cache object must not hide the live first image.
    if (isImageUrl(live) && live !== candidates[0]?.url) {
      push(live, "live", { fallback: true });
    }
    return candidates;
  }
  push(cached, "cache");
  push(live, "live", { fallback: candidates.length > 0 });
  return candidates;
}

/** "3 photos" for a carousel; null for one image/video. */
export function photoCountLabel(post = {}) {
  const count = postImages(post).length;
  if (isVideoMedia(post.mediaType) || count <= 1) return null;
  return `${count} photos`;
}

/** The stat tiles for the popup: only known values, with the exact number in the title. */
export function postStatTiles(post = {}) {
  const definitions = [
    ["views", "Views"],
    ["likes", "Likes"],
    ["comments", "Comments"],
    ["shares", "Shares"],
    ["saves", "Saves"],
  ];
  const tiles = [];
  for (const [key, label] of definitions) {
    const value = formatCount(post[key]);
    if (value === null) continue;
    const raw = Number(post[key]);
    tiles.push({
      key,
      label,
      value,
      title: Number.isFinite(raw) ? raw.toLocaleString("en-US") : undefined,
    });
  }
  return tiles;
}

/**
 * P9 STEP 4 — "Engagement rate 3.4%".
 *
 * (likes + comments + shares) / views, only counting the parts that exist, one decimal.
 * Hidden when views are missing or zero (unknown counts never become a 0 or a -1).
 */
export function engagementRate(post = {}) {
  const views = Number(post.views);
  if (!Number.isFinite(views) || views <= 0) return null;
  let interactions = 0;
  let known = 0;
  for (const key of ["likes", "comments", "shares"]) {
    const value = Number(post[key]);
    if (Number.isFinite(value) && value >= 0 && post[key] !== null && post[key] !== "") {
      interactions += value;
      known += 1;
    }
  }
  if (!known) return null;
  return (interactions / views) * 100;
}

export function engagementRateLabel(post = {}) {
  const rate = engagementRate(post);
  return rate === null ? null : `Engagement rate ${rate.toFixed(1)}%`;
}
export function postDurationLabel(post = {}) {
  return formatDuration(post.durationSeconds);
}

export function postOpenLabel(post = {}) {
  return `Open on ${platformLabel(post.platform)}`;
}

export function postCategory(post = {}) {
  return categoryLabel(post.contentType, post.productCategory);
}

/** P19/P21: a post saved before classification has content_type NULL, never "other". */
export const UNCLASSIFIED_LABEL = "Unclassified";

export function isUnclassified(post = {}) {
  return String(post?.contentType ?? "").trim() === "";
}

/**
 * The content-type chip text. A NULL content_type is "Unclassified" (the honest state
 * since P18 saves a post before classifying it); "other"/media words stay hidden, so the
 * chip never pretends to know more than the classifier returned.
 */
export function contentTypeLabel(post = {}) {
  const raw = String(post?.contentType ?? "").trim().toLowerCase();
  if (!raw) return UNCLASSIFIED_LABEL;
  return categoryLabel(raw, post.productCategory);
}

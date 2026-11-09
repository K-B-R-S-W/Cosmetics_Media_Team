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
  const mediaType = String(post.mediaType || "").toLowerCase();
  const thumbnail = String(post.previewCacheUrl || post.thumbnailUrl || "").trim();
  if (isVideoMedia(mediaType)) {
    return isImageUrl(thumbnail) ? [thumbnail] : [];
  }
  const stored = httpImages(post.mediaUrls);
  if (!stored.length && isImageUrl(thumbnail)) stored.push(thumbnail);
  if (stored.length && post.previewCacheUrl && isImageUrl(post.previewCacheUrl)) {
    stored[0] = post.previewCacheUrl;
  }
  return [...new Set(stored)];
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

export function postDurationLabel(post = {}) {
  return formatDuration(post.durationSeconds);
}

export function postOpenLabel(post = {}) {
  return `Open on ${platformLabel(post.platform)}`;
}

export function postCategory(post = {}) {
  return categoryLabel(post.contentType, post.productCategory);
}

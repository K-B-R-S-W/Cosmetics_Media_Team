// RUN 2 / W7: the metric a post contributes to growth and leaderboards.
//
// A photo, carousel or generic post has no view metric, so treating its missing
// views as "unknown, skip" silently removed it from the medians and growth curve
// and made image-heavy accounts look worse than they are. Video keeps views; a
// non-video post counts likes + comments.
//
// This mirrors backend/competitors/post_identity.py:counts_for_growth.

export const NON_VIDEO_MEDIA_TYPES = new Set(["photo", "carousel", "post"]);

export function isNonVideo(mediaType) {
  return NON_VIDEO_MEDIA_TYPES.has(String(mediaType ?? "").trim().toLowerCase());
}

function known(value) {
  if (value === null || value === undefined || value === "" || typeof value === "boolean") return null;
  const number = Number(value);
  if (!Number.isFinite(number) || number < 0) return null;
  return number;
}

/**
 * The engagement number a post contributes to growth/leaderboards.
 * Returns null when there is nothing known, so callers can skip it.
 */
export function growthMetric(post) {
  const mediaType = post?.media_type ?? post?.mediaType;
  if (isNonVideo(mediaType)) {
    const likes = known(post?.likes);
    const comments = known(post?.comments);
    if (likes === null && comments === null) return null;
    return (likes ?? 0) + (comments ?? 0);
  }
  return known(post?.views);
}

/** The series a growth curve should use, for one post, without inventing zeros. */
export function growthSeriesValue(post) {
  const metric = growthMetric(post);
  return metric === null ? null : metric;
}

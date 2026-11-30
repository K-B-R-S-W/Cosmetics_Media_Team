/**
 * Cover URLs for the cards.
 *
 * `trend_items` stores only `cover_key`; nothing on the server ever produced the
 * `cover_url` the page reads, so every real card rendered an empty box while the
 * mock harness supplied a URL. This module is the single place that turns a stored
 * key into a short-lived presigned link.
 *
 * Rules it keeps:
 *   - one presign per item with a key, in one pass (never a call per card);
 *   - a tier that is not configured, or a presign that throws, yields
 *     `cover_url: null` and ONE server-side warning — never a failed request;
 *   - the raw key and the bucket never reach the client.
 */

export const COVER_URL_TTL_SECONDS = 3600;

/**
 * Fields the client never needs. `cover_key` and `video_key` are storage paths and
 * the bucket must not be inferable from a response; `video_url` is an authenticated
 * Apify link that only the worker may use.
 */
const HIDDEN_FIELDS = ["cover_key", "video_key", "video_url", "s3_bucket", "bucket"];

function stripPrivateFields(item) {
  const copy = { ...item };
  for (const field of HIDDEN_FIELDS) delete copy[field];
  return copy;
}

/**
 * Add `cover_url` to every item that has a `cover_key`.
 *
 * `presign(key, ttl)` is injected so a unit test needs no storage and no network.
 * Returns the items with private fields removed.
 */
export async function withCoverUrls(items, { presign, ttl = COVER_URL_TTL_SECONDS } = {}) {
  const rows = Array.isArray(items) ? items : [];
  const needsCover = rows.filter((item) => Boolean(item?.cover_key));

  let failed = false;
  let urls = new Map();
  if (needsCover.length && typeof presign === "function") {
    const signed = await Promise.all(
      needsCover.map(async (item) => {
        try {
          const url = await presign(item.cover_key, ttl);
          return [item.cover_key, typeof url === "string" ? url : null];
        } catch {
          failed = true;
          return [item.cover_key, null];
        }
      }),
    );
    urls = new Map(signed);
  }

  if (failed) {
    // One line per request, not one per card: an outage must not flood the log.
    console.warn(
      "[trends/covers] One or more covers could not be presigned; those cards show the placeholder.",
    );
  }

  return rows.map((item) => stripPrivateFields({
    ...item,
    cover_url: item?.cover_key ? urls.get(item.cover_key) || null : null,
  }));
}

/** One item, for the routes that return a single updated row. */
export async function withCoverUrl(item, options) {
  if (!item) return null;
  const [decorated] = await withCoverUrls([item], options);
  return decorated || null;
}

export { stripPrivateFields };

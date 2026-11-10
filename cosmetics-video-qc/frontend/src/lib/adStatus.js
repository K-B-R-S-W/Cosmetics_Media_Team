/**
 * P11 — the effective ad status: is this ad still running?
 *
 * The stored `is_active` column cannot answer that: `competitors/google_ads.py` and
 * `tiktok_ads.py` write `"is_active": True` for every row, so it never goes false and the
 * "Active Only" tab listed ads whose last shown date was weeks old. The status is therefore
 * derived here, at read time, from the dates the platform itself reports. Nothing is
 * written back and the stored row is never mutated.
 *
 * Reference date = the capture date of the NEWEST capture of the ad's own source for that
 * competitor (so "still running" is judged against when we looked, not against today), and
 * it falls back to the row's `last_seen_at`, then to now.
 */

/** One day of slack: a Sri Lanka capture date can be a day ahead of a UTC date. */
export const ACTIVE_GRACE_DAYS = 1;
export const SRI_LANKA_TIME_ZONE = "Asia/Colombo";

/** "2026-09-22" / "2026-09-22T10:00:00Z" / Date -> "2026-09-22", or null. */
export function toDateKey(value) {
  if (value === null || value === undefined || value === "") return null;
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : sriLankaDateKey(value);
  }
  const text = String(value).trim();
  // A date-only value is already a calendar date; a full timestamp is an instant, so its
  // Colombo calendar date is what counts (20:00Z is already the next day in Colombo).
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) return text;
  const parsed = new Date(text);
  return Number.isNaN(parsed.getTime()) ? null : sriLankaDateKey(parsed);
}

/** The calendar date in Asia/Colombo (UTC+05:30, no DST) for an instant. */
export function sriLankaDateKey(value) {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  // Build YYYY-MM-DD from numeric parts, so no locale month name can leak in.
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: SRI_LANKA_TIME_ZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(date);
  const get = (type) => (parts.find((part) => part.type === type) || {}).value || "";
  return `${get("year")}-${get("month")}-${get("day")}`;
}

/** Shift a YYYY-MM-DD key by whole days (calendar arithmetic, no DST in Colombo). */
export function addDays(dateKey, days) {
  const key = toDateKey(dateKey);
  if (!key) return null;
  const date = new Date(`${key}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

/** The reference date for an ad: newest capture of its source, else last seen, else now. */
export function referenceDateFor(row = {}, capture = null) {
  return toDateKey(capture?.capturedAt)
    || toDateKey(row?.last_seen_at)
    || toDateKey(row?.captured_at)
    || sriLankaDateKey(new Date());
}

function result(isActive, basis, lastShownDate) {
  return { isActive, basis, lastShownDate: lastShownDate || null };
}

/**
 * @param {object} row            a `competitor_ads` row (read only)
 * @param {string|Date} referenceDate  newest capture date of its source
 * @returns {{ isActive: boolean, basis: string, lastShownDate: string|null }}
 */
export function effectiveAdStatus(row = {}, referenceDate = null) {
  const reference = toDateKey(referenceDate) || sriLankaDateKey(new Date());
  const platform = String(row.platform || "").toLowerCase();
  const cutoff = addDays(reference, -ACTIVE_GRACE_DAYS);
  const isFresh = (dateKey) => Boolean(dateKey) && dateKey >= cutoff;

  if (platform === "google") {
    // The Ads Transparency Center publishes when an ad was last shown; that is the only
    // end signal Google gives us.
    const lastShown = toDateKey(row.last_shown) || toDateKey(row.end_date);
    if (!lastShown) return result(false, "no last-shown date", null);
    if (isFresh(lastShown)) return result(true, `last shown ${lastShown} (within ${ACTIVE_GRACE_DAYS} day of the capture)`, lastShown);
    return result(false, `last shown ${lastShown}, before the capture on ${reference}`, lastShown);
  }

  if (platform === "tiktok") {
    // TikTok reports no end date, so an invented one would be a lie: keep what is stored.
    const stored = row.is_active === false ? false : true;
    return result(stored, "TikTok does not report an end date", null);
  }

  // Meta (and anything else with a real end date).
  if (row.is_active === false) return result(false, "marked inactive when captured", toDateKey(row.end_date));
  const endDate = toDateKey(row.end_date);
  if (endDate && !isFresh(endDate)) {
    return result(false, `ended ${endDate}, before the capture on ${reference}`, endDate);
  }
  if (endDate) return result(true, `end date ${endDate} not reached`, endDate);
  return result(true, row.is_active === true ? "marked active when captured" : "no end date reported", null);
}

/** The date an ad is sorted by in the Historical tab: last shown, else end, else first shown. */
export function statusSortDate(row = {}) {
  return toDateKey(row.last_shown)
    || toDateKey(row.end_date)
    || toDateKey(row.first_shown)
    || toDateKey(row.last_seen_at)
    || "";
}

const SHORT_MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "Last shown today" / "Last shown 22 Sep 2026" for the Google badge. */
export function googleLastShownLabel(lastShownDate, referenceDate) {
  const dateKey = toDateKey(lastShownDate);
  if (!dateKey) return "Last shown date unknown";
  if (dateKey === toDateKey(referenceDate)) return "Shown today";
  const [, month, day] = dateKey.split("-");
  const monthLabel = SHORT_MONTHS[Number(month) - 1];
  if (!monthLabel) return `Last shown ${dateKey}`;
  return `Last shown ${Number(day)} ${monthLabel} ${dateKey.slice(0, 4)}`;
}

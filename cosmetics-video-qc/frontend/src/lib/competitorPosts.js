/**
 * P6 — display rules for the Organic Feed.
 *
 * The API returns raw database values (ISO timestamps, JSONB hashtag arrays, -1 for a
 * hidden Instagram count). This module turns them into what the card prints, and it is
 * pure so the rules are unit-tested without React:
 *   * an unknown or negative count is null (never -1, never 0);
 *   * dates are en-GB in Asia/Colombo, with the full timestamp kept for the tooltip;
 *   * hashtags always read "#skincare #microneedling #prp";
 *   * the schedule text comes from the same weekday/hour the scheduler reads.
 */

import { effectivePostTime, postComparator } from "./postOrdering.js";

export const SRI_LANKA_TIME_ZONE = "Asia/Colombo";
export const STALE_SYNC_DAYS = 8;

const WEEKDAYS = {
  0: "Sunday",
  1: "Monday",
  2: "Tuesday",
  3: "Wednesday",
  4: "Thursday",
  5: "Friday",
  6: "Saturday",
  sunday: "Sunday",
  monday: "Monday",
  tuesday: "Tuesday",
  wednesday: "Wednesday",
  thursday: "Thursday",
  friday: "Friday",
  saturday: "Saturday",
  sun: "Sunday",
  mon: "Monday",
  tue: "Tuesday",
  tues: "Tuesday",
  wed: "Wednesday",
  thu: "Thursday",
  thur: "Thursday",
  thurs: "Thursday",
  fri: "Friday",
  sat: "Saturday",
};

/** The known numeric value, or null when it is missing, non-numeric or negative. */
export function knownCount(value) {
  if (value === null || value === undefined || value === "" || typeof value === "boolean") {
    return null;
  }
  const number = Number(value);
  if (!Number.isFinite(number) || number < 0) return null;
  return number;
}

/** The card value: "0" for a real zero, compact K/M, or null when unknown. */
export function formatCount(value) {
  const number = knownCount(value);
  if (number === null) return null;
  if (number >= 1000000) return `${(number / 1000000).toFixed(1)}M`;
  if (number >= 1000) return `${(number / 1000).toFixed(1)}K`;
  return String(number);
}

function toDate(value) {
  if (value === null || value === undefined || value === "") return null;
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

/** "4 Oct 2026" (en-GB) for the platform timestamp, or "Date unknown" when there is none. */
export function formatPostDate(value) {
  const date = toDate(value);
  if (!date) return "Date unknown";
  return new Intl.DateTimeFormat("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  }).format(date);
}

/** The full timestamp for the tooltip (never shown as the card's only text). */
export function formatFullTimestamp(value) {
  const date = toDate(value);
  if (!date) return "Timestamp not available";
  return new Intl.DateTimeFormat("en-GB", {
    dateStyle: "full",
    timeStyle: "long",
    timeZone: "UTC",
  }).format(date);
}

/** "5 Nov 2026, 19:49 (Sri Lanka time)" or "Not run yet". */
export function formatLastSync(value) {
  const date = toDate(value);
  if (!date) return "Not run yet";
  const formatted = new Intl.DateTimeFormat("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
    timeZone: SRI_LANKA_TIME_ZONE,
  }).format(date);
  return `${formatted} (Sri Lanka time)`;
}

/** Whole days since a timestamp, or null when it cannot be parsed. */
export function daysSince(value, now = new Date()) {
  const date = toDate(value);
  const current = toDate(now);
  if (!date || !current) return null;
  return Math.floor((current.getTime() - date.getTime()) / (1000 * 60 * 60 * 24));
}

export function isStaleSync(value, now = new Date(), days = STALE_SYNC_DAYS) {
  const age = daysSince(value, now);
  return age !== null && age > days;
}

function hashtagList(value) {
  if (Array.isArray(value)) return value;
  if (typeof value !== "string") return [];
  const text = value.trim();
  if (!text) return [];
  if (text.startsWith("[")) {
    try {
      const parsed = JSON.parse(text);
      if (Array.isArray(parsed)) return parsed;
    } catch (_) {
      // Fall through to the plain-text split.
    }
  }
  return text.split(/[\s,]+/);
}

/** "#skincare #microneedling #prp" from a list, a JSONB string or plain text. */
export function formatHashtags(value) {
  const seen = new Set();
  const tags = [];
  for (const raw of hashtagList(value)) {
    const tag = String(raw ?? "").trim().replace(/^#+/, "").trim();
    if (!tag) continue;
    const key = tag.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    tags.push(`#${tag}`);
  }
  return tags.join(" ");
}

/** The weekday name the scheduler understands ("sunday", "0", "Sun"). */
export function weekdayName(value) {
  const key = String(value ?? "").trim().toLowerCase();
  if (key in WEEKDAYS) return WEEKDAYS[key];
  const asNumber = Number(key);
  if (Number.isInteger(asNumber) && asNumber in WEEKDAYS) return WEEKDAYS[asNumber];
  return "Sunday";
}

function aliasKey(value) {
  return String(value ?? "")
    .trim()
    .toLowerCase()
    .replace(/\/+$/, "")
    .replace(/^@/, "");
}

function linkTail(value) {
  const text = String(value ?? "").trim();
  if (!text) return "";
  const withoutQuery = text.split("#")[0].split("?")[0].replace(/\/+$/, "");
  const segment = withoutQuery.split("/").filter(Boolean).pop() || "";
  return segment.replace(/^@/, "");
}

/**
 * Every stored handle, profile URL and name -> the brand name (P6 STEP 1a).
 *
 * The map is used at read time so an old row stored under a handle still groups under
 * the brand. It never rewrites a row.
 */
export function buildBrandAlias(competitors = []) {
  const alias = new Map();
  const add = (value, name) => {
    const key = aliasKey(value);
    if (key) alias.set(key, name);
  };
  for (const row of Array.isArray(competitors) ? competitors : []) {
    const name = String(row?.name ?? "").trim();
    if (!name) continue;
    add(name, name);
    for (const value of [row?.handle, row?.profile_url]) {
      add(value, name);
      add(linkTail(value), name);
    }
  }
  return alias;
}

/** The brand for a stored competitor_name, falling back to the stored value. */
export function brandForName(raw, alias) {
  const text = String(raw ?? "").trim();
  if (!text) return "Unknown competitor";
  if (alias instanceof Map) {
    const direct = alias.get(aliasKey(text));
    if (direct) return direct;
    const tail = alias.get(aliasKey(linkTail(text)));
    if (tail) return tail;
  }
  return text;
}

/** A post ready for the card: brand mapped, counts known, date and hashtags labelled. */
export function mapPostForDisplay(post, alias) {
  const source = post && typeof post === "object" ? post : {};
  return {
    ...source,
    competitor: brandForName(source.competitor, alias),
    views: knownCount(source.views),
    likes: knownCount(source.likes),
    comments: knownCount(source.comments),
    shares: knownCount(source.shares),
    dateLabel: formatPostDate(source.date),
    dateTitle: formatFullTimestamp(source.date),
    hashtagsLabel: formatHashtags(source.hashtags),
  };
}

/** The per-platform scan totals, from the API's per-target results. */
export function summariseScanResults(results = []) {
  const platforms = ["instagram", "tiktok", "youtube", "facebook"];
  const summary = {};
  for (const platform of platforms) {
    summary[platform] = { added: 0, skipped: 0, errors: [] };
  }
  for (const row of Array.isArray(results) ? results : []) {
    const platform = String(row?.platform ?? "").toLowerCase();
    if (!summary[platform]) continue;
    summary[platform].added += Number(row?.posts_added) || 0;
    summary[platform].skipped += Number(row?.posts_skipped) || 0;
    if (row?.error) summary[platform].errors.push(String(row.error));
  }
  return summary;
}

/** Never render a billing URL as clickable text. */
export function redactLinks(text) {
  return String(text || "").replace(/https?:\/\/\S+/gi, "[link]");
}

/** Readable, non-clickable summary for the scan result banner. */
function isProfileScan(scan, results) {
  return scan?.runType === "competitor_profiles"
    || (results || []).some((row) => row?.kind === "profile");
}

function profileCounts(results) {
  return {
    updated: results.filter((row) => row?.status === "ok" && Number.isFinite(Number(row?.followers))).length,
    hidden: results.filter((row) => row?.status === "empty").length,
    failed: results.filter((row) => row?.status === "error" || row?.error).length,
    skipped: results.filter((row) => row?.status === "skipped" || row?.skipped).length,
  };
}

function profileSuffix(counts) {
  const parts = [];
  if (counts.hidden) parts.push(`${counts.hidden} hidden count${counts.hidden === 1 ? "" : "s"}`);
  if (counts.failed) parts.push(`${counts.failed} failed`);
  if (counts.skipped) parts.push(`${counts.skipped} skipped`);
  return parts.length ? ` (${parts.join(", ")})` : "";
}

function profileSummary(scan, results) {
  const counts = profileCounts(results);
  if (scan.stoppedReason === "apify_credit_exhausted") {
    return {
      tone: "amber",
      text: `Apify credit is used up. ${counts.updated} profiles refreshed; ${counts.skipped} skipped. Add credit or wait for the monthly reset.`,
    };
  }
  if (scan.cancelled) {
    return { tone: "neutral", text: `Refresh stopped. ${counts.updated} profiles refreshed, ${counts.skipped} skipped.` };
  }
  if (counts.failed || counts.skipped) {
    return {
      tone: "amber",
      text: `Followers refreshed: ${counts.updated} updated${profileSuffix(counts)}.`,
    };
  }
  if (!counts.updated && counts.hidden) {
    return { tone: "neutral", text: `Followers refreshed: no public counts (${counts.hidden} hidden).` };
  }
  return { tone: "green", text: `Followers refreshed: ${counts.updated} updated${profileSuffix(counts)}.` };
}

export function scanResultSummary(scan = {}) {
  const results = Array.isArray(scan.results) ? scan.results : [];
  if (isProfileScan(scan, results)) return profileSummary(scan, results);
  const posts = results.reduce((sum, row) => sum + (Number(row?.posts_added) || 0), 0);
  const failed = results.filter((row) => row?.error).length;
  if (scan.stoppedReason === "apify_credit_exhausted") {
    return {
      tone: "amber",
      text: "Apify credit is used up. The remaining accounts were skipped. Add credit or wait for the monthly reset.",
    };
  }
  if (scan.cancelled) {
    return { tone: "neutral", text: `Scan stopped. ${posts} new posts kept.` };
  }
  return {
    tone: failed ? "amber" : "green",
    text: `Scan finished: ${posts} new posts, ${failed} ${failed === 1 ? "target" : "targets"} failed.`,
  };
}

export function scanDetailLines(scan = {}) {
  const results = Array.isArray(scan.results) ? scan.results : [];
  if (isProfileScan(scan, results)) {
    const lines = results.map((row) => {
      const parts = [`${row?.competitor || row?.account || "Target"} (${row?.platform || "unknown"})`];
      if (row?.status === "ok" && Number.isFinite(Number(row?.followers))) {
        parts.push(`${Number(row.followers).toLocaleString("en-GB")} followers`);
      } else if (row?.status === "empty") {
        parts.push(`no public count${row?.reason ? `: ${redactLinks(row.reason)}` : ""}`);
      } else if (row?.status === "skipped" || row?.skipped) {
        parts.push(redactLinks(row?.reason || "skipped"));
      } else if (row?.status === "error" || row?.error) {
        parts.push(`failed: ${redactLinks(row?.error || row?.reason || "unknown")}`);
      }
      return parts.join(" · ");
    });
    if (Number.isFinite(Number(scan.costUsd))) {
      lines.push(`Apify cost: $${Number(scan.costUsd).toFixed(4)}`);
    }
    return lines;
  }
  return results.map((row) => {
    const parts = [`${row?.competitor || row?.account || "Target"} (${row?.platform || "unknown"})`];
    parts.push(`${Number(row?.posts_added) || 0} new posts`);
    if (Number(row?.ads_added) > 0) parts.push(`${Number(row.ads_added)} new ads`);
    if (row?.skipped) parts.push("already snapshotted today");
    if (row?.error) parts.push(redactLinks(row.error));
    return parts.join(" · ");
  });
}

/** One line for the Scan Trends Now result banner (legacy helper). */
export function scanSummaryLine(results = []) {
  const summary = summariseScanResults(results);
  const parts = ["instagram", "tiktok", "youtube", "facebook"].map((platform) => {
    const label = platform === "instagram" ? "Instagram" : platform === "tiktok" ? "TikTok"
      : platform === "youtube" ? "YouTube" : "Facebook";
    const row = summary[platform];
    return `${label} +${row.added}${row.errors.length ? ` (${row.errors.length} error${row.errors.length === 1 ? "" : "s"})` : ""}`;
  });
  return `Scan finished: ${parts.join(", ")}`;
}
/**
 * P10 — group the organic feed by competitor, like the Ad Intelligence view.
 *
 * The feed was one flat grid of mixed brands; this returns one section per competitor:
 *   * names merge when they differ only by case or extra whitespace
 *     ("Kiki  beauty" and "kiki beauty" are the same brand);
 *   * sections are ordered A-Z, case-insensitive;
 *   * inside a section the incoming order is kept (the feed already sorts newest first);
 *   * `count` is the post total and `platforms` the header breakdown
 *     ("Instagram 3 · TikTok 2 · Facebook 1").
 * Pure, so the rule is unit-tested without React: it never re-sorts or drops a post.
 */
export function groupPostsByCompetitor(posts = []) {
  const PLATFORM_ORDER = ["instagram", "tiktok", "facebook", "youtube"];
  const PLATFORM_NAMES = { instagram: "Instagram", tiktok: "TikTok", facebook: "Facebook", youtube: "YouTube" };
  const groups = new Map();
  for (const post of posts) {
    // Collapse inner whitespace too, so the header never prints a double space.
    const raw = String(post?.competitor || "").trim().replace(/\s+/g, " ");
    const key = raw.toLowerCase();
    if (!groups.has(key)) {
      groups.set(key, { key, competitor: raw, ads: [], platforms: [] });
    }
    const group = groups.get(key);
    // The first spelling wins, unless a longer (more complete) one shows up later.
    if (raw.length > group.competitor.length) group.competitor = raw;
    group.ads.push(post);
  }
  for (const group of groups.values()) {
    // P19: a rail always reads newest -> oldest, whatever sort the feed used.
    group.ads.sort(postComparator("newest"));
    group.latest = group.ads.reduce((latest, post) => {
      const time = effectivePostTime(post);
      return time !== null && (latest === null || time > latest) ? time : latest;
    }, null);
    const counts = new Map();
    for (const post of group.ads) {
      const platform = String(post?.platform || "").toLowerCase();
      if (!platform) continue;
      counts.set(platform, (counts.get(platform) || 0) + 1);
    }
    group.platforms = [...counts.entries()]
      .sort((a, b) => {
        const left = PLATFORM_ORDER.indexOf(a[0]);
        const right = PLATFORM_ORDER.indexOf(b[0]);
        return (left === -1 ? PLATFORM_ORDER.length : left) - (right === -1 ? PLATFORM_ORDER.length : right)
          || a[0].localeCompare(b[0]);
      })
      .map(([platform, count]) => ({ platform, count, label: PLATFORM_NAMES[platform] || platform }));
    group.count = group.ads.length;
  }
  return [...groups.values()].sort((a, b) => {
    if (a.latest !== null && b.latest !== null && a.latest !== b.latest) return b.latest - a.latest;
    if (a.latest === null && b.latest !== null) return 1;
    if (a.latest !== null && b.latest === null) return -1;
    return a.key.localeCompare(b.key);
  });
}
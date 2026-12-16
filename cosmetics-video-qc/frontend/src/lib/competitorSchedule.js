/**
 * V5 H1 — competitor schedule rules shared by the API, the cron route and the UI.
 *
 * The settings row is the only source. The weekday is evaluated in Sri Lanka time
 * (fixed UTC+05:30). There is no hour setting and no environment fallback: the time
 * of day is fixed by the single daily cron entry.
 */

import { constantTimeEqual } from "./constantTime.js";

export const COMPETITOR_SCHEDULE_KEY = "competitor_schedule";
export const SCHEDULE_DAYS = 7;
// RUN 11 / F-18: the ONE documented firing time. frontend/vercel.json has a single
// cron entry, "0 20 * * *" UTC; Sri Lanka is a fixed UTC+05:30, so that is 01:30.
// Changing the cron expression means changing this label (and the runbook).
export const CRON_UTC_EXPRESSION = "0 20 * * *";
export const CRON_LOCAL_TIME_LABEL = "01:30";
export const SRI_LANKA_OFFSET_MS = (5 * 60 + 30) * 60 * 1000;
export const SCHEDULE_RUN_TYPES = {
  organic: "competitor_posts",
  ads: "competitor_ads",
  profiles: "competitor_profiles",
};
export const SCHEDULE_WEEKDAYS = [
  { value: 0, label: "Sunday" },
  { value: 1, label: "Monday" },
  { value: 2, label: "Tuesday" },
  { value: 3, label: "Wednesday" },
  { value: 4, label: "Thursday" },
  { value: 5, label: "Friday" },
  { value: 6, label: "Saturday" },
];

const WEEKDAY_ALIASES = {
  sun: 0, sunday: 0,
  mon: 1, monday: 1,
  tue: 2, tues: 2, tuesday: 2,
  wed: 3, wednesday: 3,
  thu: 4, thur: 4, thurs: 4, thursday: 4,
  fri: 5, friday: 5,
  sat: 6, saturday: 6,
};

export const DEFAULT_SCHEDULE_VALUE = {
  enabled: false,
  weekday: 0,
  scan_organic: true,
  scan_ads: false,
  scan_profiles: false,
  scan_product_intel: false,
  days: SCHEDULE_DAYS,
  last_enqueued_at: null,
  last_ads_enqueued_at: null,
  last_profiles_enqueued_at: null,
  last_product_intel_enqueued_at: null,
};

export function normalizeWeekday(value) {
  if (typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 6) {
    return value;
  }
  const text = String(value ?? "").trim().toLowerCase();
  if (!text) return null;
  if (/^\d+$/.test(text)) {
    const number = Number(text);
    return number >= 0 && number <= 6 ? number : null;
  }
  return WEEKDAY_ALIASES[text] ?? null;
}

export function weekdayName(value) {
  return SCHEDULE_WEEKDAYS[normalizeWeekday(value) ?? 0].label;
}

export function sriLankaParts(now = Date.now()) {
  const shifted = new Date(Number(now) + SRI_LANKA_OFFSET_MS);
  return {
    dateKey: shifted.toISOString().slice(0, 10),
    weekday: shifted.getUTCDay(),
    hour: shifted.getUTCHours(),
    minute: shifted.getUTCMinutes(),
  };
}

export function sriLankaDateKey(value) {
  if (value === null || value === undefined || value === "") return null;
  const parsed = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(parsed.getTime())) return null;
  return sriLankaParts(parsed.getTime()).dateKey;
}

export function formatScheduleTimestamp(value) {
  if (!value) return null;
  const parsed = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(parsed.getTime())) return null;
  return new Intl.DateTimeFormat("en-GB", {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: "Asia/Colombo",
  }).format(parsed);
}

function positiveDays(value) {
  const number = Number(value);
  return Number.isInteger(number) && number > 0 ? number : SCHEDULE_DAYS;
}

export function normalizeScheduleValue(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return { ...DEFAULT_SCHEDULE_VALUE };
  }
  const weekday = normalizeWeekday(value.weekday);
  return {
    enabled: value.enabled === true,
    weekday: weekday ?? 0,
    scan_organic: typeof value.scan_organic === "boolean" ? value.scan_organic : true,
    scan_ads: typeof value.scan_ads === "boolean" ? value.scan_ads : false,
    scan_profiles: typeof value.scan_profiles === "boolean" ? value.scan_profiles : false,
    scan_product_intel: value.scan_product_intel === true,
    days: positiveDays(value.days),
    last_enqueued_at: value.last_enqueued_at || null,
    last_ads_enqueued_at: value.last_ads_enqueued_at || null,
    last_profiles_enqueued_at: value.last_profiles_enqueued_at || null,
    last_product_intel_enqueued_at: value.last_product_intel_enqueued_at || null,
  };
}

export function scheduleStatus(value) {
  const schedule = normalizeScheduleValue(value);
  const lastOrganic = formatScheduleTimestamp(schedule.last_enqueued_at);
  const lastAds = formatScheduleTimestamp(schedule.last_ads_enqueued_at);
  const lastProfiles = formatScheduleTimestamp(schedule.last_profiles_enqueued_at);
  const lastCandidates = [
    schedule.last_enqueued_at,
    schedule.last_ads_enqueued_at,
    schedule.last_profiles_enqueued_at,
    schedule.last_product_intel_enqueued_at,
  ]
    .map((raw) => (raw ? new Date(raw).getTime() : NaN))
    .filter((time) => Number.isFinite(time));
  const lastAt = lastCandidates.length ? formatScheduleTimestamp(new Date(Math.max(...lastCandidates))) : null;
  const enabled = schedule.enabled;
  return {
    ...schedule,
    weekdayLabel: weekdayName(schedule.weekday),
    scanOrganic: schedule.scan_organic,
    scanAds: schedule.scan_ads,
    scanProfiles: schedule.scan_profiles,
    scanProductIntel: schedule.scan_product_intel,
    lastProductIntelEnqueuedAt: schedule.last_product_intel_enqueued_at,
    lastEnqueuedAt: schedule.last_enqueued_at,
    lastAdsEnqueuedAt: schedule.last_ads_enqueued_at,
    lastProfilesEnqueuedAt: schedule.last_profiles_enqueued_at,
    lastOrganicText: lastOrganic,
    lastAdsText: lastAds,
    lastProfilesText: lastProfiles,
    text: enabled
      // RUN 11 / F-18: name the real local time. The single Vercel cron entry runs
      // "0 20 * * *" UTC, which is 01:30 Sri Lanka time; the worker's own
      // COMPETITOR_SCHEDULE_HOUR is not what fires in the hosted app.
      ? `Next scan: ${weekdayName(schedule.weekday)} at ${CRON_LOCAL_TIME_LABEL} (Sri Lanka time)`
      : "Manual only",
    lastQueuedText: enabled
      ? (lastAt ? `Last queued: ${lastAt} (Sri Lanka time)` : "Last queued: not yet")
      : null,
  };
}

function slotIsDue(lastValue, todayKey) {
  const lastKey = sriLankaDateKey(lastValue);
  return lastKey === null || lastKey < todayKey;
}

/**
 * The one run the daily check should enqueue, or null.
 * If both types are due, one ads run does both and stamps both slots. If only ads
 * are due, the ads run skips organic posts.
 */
export function buildDueRun(value, now = Date.now()) {
  const schedule = normalizeScheduleValue(value);
  if (!schedule.enabled) return null;
  const { dateKey, weekday } = sriLankaParts(now);
  if (weekday !== schedule.weekday) return null;

  const organicDue = schedule.scan_organic && slotIsDue(schedule.last_enqueued_at, dateKey);
  const adsDue = schedule.scan_ads && slotIsDue(schedule.last_ads_enqueued_at, dateKey);
  if (!organicDue && !adsDue) return null;

  if (adsDue) {
    return {
      runType: SCHEDULE_RUN_TYPES.ads,
      includePosts: organicDue,
      markOrganic: organicDue,
      markAds: true,
      markProfiles: false,
      days: schedule.days,
    };
  }
  return {
    runType: SCHEDULE_RUN_TYPES.organic,
    includePosts: true,
    markOrganic: true,
    markAds: false,
    markProfiles: false,
    days: schedule.days,
  };
}

/**
 * The profiles-only run the daily check should enqueue, or null. It is independent of
 * the organic/ads decision, so one tick can enqueue both when both slots are due.
 */
export function buildDueProfileRun(value, now = Date.now()) {
  const schedule = normalizeScheduleValue(value);
  if (!schedule.enabled || !schedule.scan_profiles) return null;
  const { dateKey, weekday } = sriLankaParts(now);
  if (weekday !== schedule.weekday) return null;
  if (!slotIsDue(schedule.last_profiles_enqueued_at, dateKey)) return null;
  return {
    runType: SCHEDULE_RUN_TYPES.profiles,
    includePosts: false,
    markOrganic: false,
    markAds: false,
    markProfiles: true,
    days: schedule.days,
  };
}

/**
 * The Product Intel scan the daily check should enqueue, or null. Independent of the
 * competitor-run decisions: it is a Product Intel scan, not a scraper run. Off by default.
 * On the chosen weekday it covers every store; on any other day it is due only for the
 * company's daily stores (`hasDailyStores`), and the decision says so with `dailyOnly`.
 */
export function buildDueProductIntelRun(value, now = Date.now(), { hasDailyStores = false } = {}) {
  const schedule = normalizeScheduleValue(value);
  if (!schedule.enabled || !schedule.scan_product_intel) return null;
  const { dateKey, weekday } = sriLankaParts(now);
  if (weekday !== schedule.weekday && !hasDailyStores) return null;
  if (!slotIsDue(schedule.last_product_intel_enqueued_at, dateKey)) return null;
  return weekday === schedule.weekday ? { markProductIntel: true } : { markProductIntel: true, dailyOnly: true };
}

/** Saving with enabled=true stamps both slots so the same day cannot fire. */
export function scheduleValueAfterSave({
  current = {},
  enabled = false,
  weekday = 0,
  scanOrganic = true,
  scanAds = false,
  scanProfiles = false,
  scanProductIntel = false,
  days = SCHEDULE_DAYS,
  now = Date.now(),
} = {}) {
  const normalizedWeekday = normalizeWeekday(weekday);
  if (normalizedWeekday === null) throw new Error("A valid weekday is required");
  const previous = normalizeScheduleValue(current);
  const timestamp = new Date(Number(now)).toISOString();
  return {
    enabled: enabled === true,
    weekday: normalizedWeekday,
    scan_organic: scanOrganic !== false,
    scan_ads: scanAds === true,
    scan_profiles: scanProfiles === true,
    scan_product_intel: scanProductIntel === true,
    days: positiveDays(days),
    last_enqueued_at: enabled === true ? timestamp : previous.last_enqueued_at,
    last_ads_enqueued_at: enabled === true ? timestamp : previous.last_ads_enqueued_at,
    last_profiles_enqueued_at: enabled === true ? timestamp : previous.last_profiles_enqueued_at,
    last_product_intel_enqueued_at: enabled === true ? timestamp : previous.last_product_intel_enqueued_at,
  };
}

export function scheduleValueAfterRun(value, decision, now = Date.now()) {
  const schedule = normalizeScheduleValue(value);
  const timestamp = new Date(Number(now)).toISOString();
  return {
    ...schedule,
    last_enqueued_at: decision.markOrganic ? timestamp : schedule.last_enqueued_at,
    last_ads_enqueued_at: decision.markAds ? timestamp : schedule.last_ads_enqueued_at,
    last_profiles_enqueued_at: decision.markProfiles ? timestamp : schedule.last_profiles_enqueued_at,
    last_product_intel_enqueued_at: decision.markProductIntel ? timestamp : schedule.last_product_intel_enqueued_at,
  };
}

/**
 * Vercel sends `Authorization: Bearer $CRON_SECRET`.
 *
 * RUN 11 / F-10: the comparison used `===`, which short-circuits on the first
 * differing byte and therefore leaks the secret's length and prefix through timing.
 * This module is imported by client components too, so it uses the runtime-neutral
 * constantTimeEqual() in ./constantTime.js rather than the node:crypto helper in
 * adminAuth.js (which stays the one used by the admin override).
 */
export function isCronAuthorized(header, secret) {
  if (!secret) return false;
  return constantTimeEqual(header, `Bearer ${secret}`);
}

/** "Next scan: Monday, early morning (Sri Lanka time)" / "Manual only". */
export function scheduleText(value) {
  return scheduleStatus(value).text;
}

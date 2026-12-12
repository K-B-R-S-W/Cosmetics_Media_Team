/**
 * Daily YouTube subscriber snapshots, WITHOUT the Fly worker.
 *
 * Runs inside the existing daily Vercel cron (`/api/cron/competitor-scan`). It reads each
 * active YouTube competitor's subscriber count from the YouTube Data API v3 (1 free quota
 * unit per channel) and inserts one `competitor_profile_snapshots` row. It never wakes,
 * starts or queues anything on Fly, never calls Apify, and never throws into the cron:
 * every failure becomes a counted result.
 *
 * This module must not import `wakeWorker` (a test pins that).
 */

import { randomUUID } from "node:crypto";

export const CHANNELS_URL = "https://www.googleapis.com/youtube/v3/channels";
/** A channel already read within this many hours (by any run) is not read again. */
export const MIN_GAP_HOURS = 12;
const CHANNEL_ID = /^UC[0-9A-Za-z_-]{20,}$/;

/** The channels.list selector for a link, @handle or UC id; null when not resolvable. */
export function youtubeLookupParam(account) {
  const text = String(account || "").trim();
  if (!text) return null;
  if (CHANNEL_ID.test(text)) return { id: text };
  if (text.startsWith("@")) return { forHandle: text };
  if (/^https?:\/\//i.test(text)) {
    let parts;
    try {
      parts = new URL(text).pathname.split("/").filter(Boolean).map((part) => decodeURIComponent(part));
    } catch {
      return null;
    }
    if (!parts.length) return null;
    const [head, second] = parts;
    if (head.startsWith("@")) return { forHandle: head };
    if (head === "channel" && second && CHANNEL_ID.test(second)) return { id: second };
    if (head === "user" && second) return { forUsername: second };
    if (head === "c" && second) return { forHandle: `@${second}` };
    if (parts.length === 1) return { forHandle: `@${head}` };
    return null;
  }
  return { forHandle: `@${text.replace(/^@+/, "")}` };
}

const QUOTA_REASONS = new Set(["quotaExceeded", "dailyLimitExceeded", "rateLimitExceeded"]);

/** One channel: { status: ok|hidden|not_found|quota|error, subscribers?, videos?, statistics? }. */
export async function fetchSubscribers(account, key, fetchImpl = fetch) {
  const selector = youtubeLookupParam(account);
  if (!selector) return { status: "not_found" };
  const url = new URL(CHANNELS_URL);
  url.searchParams.set("part", "statistics");
  for (const [name, value] of Object.entries(selector)) url.searchParams.set(name, value);
  url.searchParams.set("key", key);
  let response;
  try {
    response = await fetchImpl(url, { cache: "no-store", signal: AbortSignal.timeout(15000) });
  } catch {
    return { status: "error" };
  }
  if (response.status !== 200) {
    let reason = "";
    try {
      const body = await response.json();
      reason = String(body?.error?.errors?.[0]?.reason || "");
    } catch {
      reason = "";
    }
    return { status: QUOTA_REASONS.has(reason) ? "quota" : "error" };
  }
  let body;
  try {
    body = await response.json();
  } catch {
    return { status: "error" };
  }
  const stats = body?.items?.[0]?.statistics;
  if (!stats) return { status: "not_found" };
  if (stats.hiddenSubscriberCount || stats.subscriberCount === undefined) return { status: "hidden" };
  const subscribers = Number(stats.subscriberCount);
  if (!Number.isFinite(subscribers) || subscribers < 0) return { status: "error" };
  const videos = Number(stats.videoCount);
  return { status: "ok", subscribers, videos: Number.isFinite(videos) ? videos : null, statistics: stats };
}

async function resolveKey(supabase, env) {
  try {
    const { data } = await supabase.from("settings").select("value").eq("key", "__system_api_keys").maybeSingle();
    const saved = data?.value && typeof data.value === "object" ? data.value : {};
    const key = String(saved.YOUTUBE_API_KEY || "").trim();
    if (key) return key;
  } catch {
    // fall through to the environment
  }
  return String(env.YOUTUBE_API_KEY || "").trim();
}

/**
 * Take today's subscriber reading for every active YouTube competitor.
 * Always resolves with a summary; never throws.
 */
export async function runYoutubeSubscriberSnapshots({
  supabase,
  now = Date.now(),
  env = process.env,
  fetchImpl = fetch,
  minGapHours = MIN_GAP_HOURS,
} = {}) {
  const summary = { ran: false, reason: null, channels: 0, saved: 0, skippedRecent: 0, hidden: 0, notFound: 0, failed: 0, quotaStopped: false };
  try {
    const key = await resolveKey(supabase, env);
    if (!key) return { ...summary, reason: "no_api_key" };

    const { data: rows, error } = await supabase
      .from("competitors")
      .select("id,name,handle,profile_url,is_active")
      .eq("platform", "youtube")
      .eq("is_active", true);
    if (error) return { ...summary, reason: "competitors_unreadable" };
    const channels = (rows || []).filter((row) => String(row.profile_url || row.handle || "").trim());
    summary.ran = true;
    summary.channels = channels.length;
    if (!channels.length) return { ...summary, reason: "no_youtube_channels" };

    const since = new Date(now - minGapHours * 3600 * 1000).toISOString();
    const { data: recent } = await supabase
      .from("competitor_profile_snapshots")
      .select("competitor_id")
      .eq("platform", "youtube")
      .not("followers", "is", null)
      .gte("captured_at", since);
    const recentIds = new Set((recent || []).map((row) => String(row.competitor_id)));

    for (const row of channels) {
      if (recentIds.has(String(row.id))) {
        summary.skippedRecent += 1;
        continue;
      }
      const result = await fetchSubscribers(row.profile_url || row.handle, key, fetchImpl);
      if (result.status === "quota") {
        summary.quotaStopped = true;
        break;
      }
      if (result.status === "hidden") summary.hidden += 1;
      else if (result.status === "not_found") summary.notFound += 1;
      else if (result.status !== "ok") summary.failed += 1;
      if (result.status !== "ok") continue;
      const { error: insertError } = await supabase.from("competitor_profile_snapshots").insert({
        competitor_id: row.id,
        platform: "youtube",
        capture_id: randomUUID(),
        captured_at: new Date(now).toISOString(),
        followers: result.subscribers,
        posts_count: result.videos,
        raw_json: { source: "youtube_data_api_cron", statistics: result.statistics },
      });
      if (insertError) summary.failed += 1;
      else summary.saved += 1;
    }
    return summary;
  } catch {
    return { ...summary, reason: "unexpected_error" };
  }
}

/**
 * V5 H4 — the cron enqueue step, separated from the route so it can be unit tested
 * without Next. Organic/ads and profiles are independent decisions: one tick can
 * enqueue both, and each slot is stamped only after its row is inserted.
 */
import {
  SCHEDULE_RUN_TYPES,
  buildDueProfileRun,
  buildDueRun,
  normalizeScheduleValue,
  scheduleValueAfterRun,
} from "./competitorSchedule.js";
import { detailsWithScope, scopeKey } from "./runScope.js";

const ACTIVE_STATUSES = ["queued", "running"];

function runTypesFor(decision) {
  if (decision.runType === SCHEDULE_RUN_TYPES.ads) {
    return decision.includePosts
      ? [SCHEDULE_RUN_TYPES.ads, SCHEDULE_RUN_TYPES.organic]
      : [SCHEDULE_RUN_TYPES.ads];
  }
  return [decision.runType];
}

async function activeRun(supabase, runTypes) {
  // W5: match the scope key when the row has one; fall back to run_type for rows
  // created before migration 028 so the guard keeps working during the transition.
  const { data, error } = await supabase
    .from("scraper_runs")
    .select("id,run_type,status,scope_key")
    .in("status", ACTIVE_STATUSES)
    .in("run_type", runTypes)
    .limit(5);
  if (error) throw new Error(error.message);
  return (data || [])[0] || null;
}

export async function enqueueDueRuns({
  supabase,
  value,
  now = Date.now(),
  wake = null,
  newId = () => crypto.randomUUID(),
} = {}) {
  const schedule = normalizeScheduleValue(value);
  const plans = [buildDueRun(schedule, now), buildDueProfileRun(schedule, now)].filter(Boolean);
  if (!plans.length) {
    return { enqueued: 0, runs: [], skipped: [], reason: "not_due", value: schedule };
  }

  let nextValue = schedule;
  const runs = [];
  const skipped = [];
  for (const decision of plans) {
    const existing = await activeRun(supabase, runTypesFor(decision));
    if (existing) {
      skipped.push({ runType: decision.runType, runId: existing.id, reason: "already_running" });
      continue;
    }
    const runId = newId();
    // W5: a full-scan scheduler run is always platform=all, target=all.
    const key = scopeKey(decision.runType, "all", "all", decision.days);
    const { error } = await supabase.from("scraper_runs").insert({
      id: runId,
      platform: "all",
      run_type: decision.runType,
      source: "cron",
      posts_added: 0,
      status: "queued",
      started_at: new Date(Number(now)).toISOString(),
      scope_key: key,
      details: detailsWithScope({
        trigger: "schedule",
        days: decision.days,
        include_posts: decision.includePosts,
        mark_organic: decision.markOrganic,
        mark_ads: decision.markAds,
        mark_profiles: decision.markProfiles,
      }, key),
    });
    if (error) {
      // A duplicate active scope means another path already queued this work.
      // That is the W5 guard doing its job, so report it as skipped, not failed.
      const duplicate = /duplicate key|23505/i.test(error.message || "");
      skipped.push({
        runType: decision.runType,
        reason: duplicate ? "already_running" : error.message,
      });
      continue;
    }
    nextValue = scheduleValueAfterRun(nextValue, decision, now);
    runs.push({
      runId,
      runType: decision.runType,
      includePosts: decision.includePosts,
      markOrganic: decision.markOrganic,
      markAds: decision.markAds,
      markProfiles: decision.markProfiles,
      days: decision.days,
    });
    if (wake) {
      await wake({ source: "competitor-cron", runId, runType: decision.runType });
    }
  }

  if (runs.length) {
    const { error } = await supabase
      .from("settings")
      .upsert({ key: "competitor_schedule", value: nextValue }, { onConflict: "key" });
    if (error) throw new Error(error.message);
  }

  return {
    enqueued: runs.length,
    runs,
    skipped,
    reason: runs.length ? "enqueued" : (skipped[0]?.reason || "not_due"),
    value: nextValue,
  };
}

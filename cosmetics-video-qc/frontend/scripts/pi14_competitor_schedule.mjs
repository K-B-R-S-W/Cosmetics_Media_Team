/**
 * CHECKPOINT 14 D14.2 â€” Competitor Intel schedule facts, READ-ONLY.
 *
 *   node --env-file=.env.local scripts/pi14_competitor_schedule.mjs
 *
 * It reads the settings row that drives the Competitor Intel schedule and the last
 * sync time, so the report can state the configuration instead of guessing.
 * It runs no sync and calls no mutating endpoint.
 */
import { createClient } from "@supabase/supabase-js";

const supabase = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL,
  process.env.SUPABASE_SERVICE_ROLE_KEY,
  { auth: { persistSession: false } },
);
const schedule = await import("../src/lib/competitorSchedule.js");
const serverSchedule = await import("../src/lib/competitorScheduleServer.js");

const loaded = await serverSchedule.readCompetitorSchedule(supabase);
const status = schedule.scheduleStatus(loaded.value);

const runs = await supabase
  .from("scraper_runs")
  .select("id,run_type,status,created_at,started_at,finished_at")
  .order("created_at", { ascending: false })
  .limit(5);

const posts = await supabase
  .from("competitor_posts")
  .select("captured_at", { count: "exact" })
  .order("captured_at", { ascending: false })
  .limit(1);

console.log(
  JSON.stringify(
    {
      schedule_setting_present: loaded.value !== null && loaded.value !== undefined,
      schedule_error: loaded.error || null,
      enabled: status.enabled,
      text: status.text || "Manual only",
      weekday: schedule.weekdayName(status.weekday),
      cron_expression_utc: schedule.CRON_UTC_EXPRESSION,
      cron_local_time_sri_lanka: schedule.CRON_LOCAL_TIME_LABEL,
      last_enqueued_at: status.last_enqueued_at || null,
      recent_runs: runs.data || [],
      runs_error: runs.error?.message || null,
      newest_post_captured_at: posts.data?.[0]?.captured_at || null,
      posts_total: posts.count ?? null,
    },
    null,
    2,
  ),
);

import { NextResponse } from "next/server";
import { getServerSupabase } from "@/lib/supabaseServer";
import {
  buildDueRun,
  isCronAuthorized,
  SCHEDULE_RUN_TYPES,
  scheduleValueAfterRun,
} from "@/lib/competitorSchedule";
import { readCompetitorSchedule, writeCompetitorSchedule } from "@/lib/competitorScheduleServer";
import { wakeWorkerSafely } from "@/lib/wakeWorker";

export const dynamic = "force-dynamic";
export const revalidate = 0;

/**
 * V5 H1 — the single daily Vercel cron entry.
 *
 * Authentication is only `Authorization: Bearer $CRON_SECRET`; Vercel adds that
 * header automatically. No session, no query token and no environment fallback.
 */
export async function GET(request) {
  const secret = process.env.CRON_SECRET;
  if (!isCronAuthorized(request.headers.get("authorization"), secret)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    const supabase = getServerSupabase();
    const loaded = await readCompetitorSchedule(supabase);
    if (loaded.error) {
      return NextResponse.json({ error: `Could not read the schedule: ${loaded.error}` }, { status: 500 });
    }

    const now = Date.now();
    const decision = buildDueRun(loaded.value, now);
    if (!decision) {
      return NextResponse.json({ success: true, enqueued: 0, reason: "not_due" });
    }

    const runTypes = [decision.runType];
    if (decision.includePosts) runTypes.push(SCHEDULE_RUN_TYPES.organic);
    const { data: activeRuns, error: activeError } = await supabase
      .from("scraper_runs")
      .select("id,run_type,status")
      .in("status", ["queued", "running"])
      .in("run_type", runTypes);
    if (activeError) {
      return NextResponse.json({ error: activeError.message }, { status: 500 });
    }
    if ((activeRuns || []).length > 0) {
      return NextResponse.json({
        success: true,
        enqueued: 0,
        reason: "already_running",
        activeRunId: activeRuns[0].id,
        activeRunType: activeRuns[0].run_type,
      });
    }

    const runId = crypto.randomUUID();
    const nowIso = new Date(now).toISOString();
    const { error: insertError } = await supabase.from("scraper_runs").insert({
      id: runId,
      platform: "all",
      run_type: decision.runType,
      source: "schedule_cron",
      posts_added: 0,
      status: "queued",
      started_at: nowIso,
      details: {
        days: decision.days,
        trigger: "schedule_cron",
        include_posts: decision.includePosts,
      },
    });
    if (insertError) {
      return NextResponse.json({ error: insertError.message }, { status: 500 });
    }

    const updated = scheduleValueAfterRun(loaded.value, decision, now);
    try {
      await writeCompetitorSchedule(supabase, updated, now);
    } catch (scheduleError) {
      // The queued row is the important side-effect; a failed timestamp write must
      // not hide it. The next check will try again (and may be skipped as active).
      console.warn(`competitor schedule timestamp write failed: ${scheduleError.message}`);
    }

    const wake = await wakeWorkerSafely({ source: "competitor-schedule", runId });
    return NextResponse.json({
      success: true,
      enqueued: 1,
      runId,
      runType: decision.runType,
      includePosts: decision.includePosts,
      wake: {
        started: Boolean(wake.started),
        provider: wake.provider || null,
        reason: wake.reason || null,
      },
    });
  } catch (err) {
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}

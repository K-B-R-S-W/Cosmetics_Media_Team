import { NextResponse } from "next/server";
import { getServerSupabase } from "@/lib/supabaseServer";
import { wakeWorkerSafely } from "@/lib/wakeWorker";
import { PROFILE_REFRESH_CALL_EST_USD, PROFILE_REFRESH_CAP_USD } from "@/lib/profileRefresh";

export const dynamic = "force-dynamic";
export const revalidate = 0;

/**
 * V5 H4 — manually queue one profiles-only capture. The worker owns the actual
 * capture; this route only inserts the queue row and wakes the worker.
 */
export async function POST() {
  try {
    const supabase = getServerSupabase();
    const { data: activeRuns, error: activeError } = await supabase
      .from("scraper_runs")
      .select("id,run_type,status")
      .in("status", ["queued", "running"])
      .in("run_type", ["competitor_profiles"])
      .limit(1);
    if (activeError) {
      return NextResponse.json({ error: activeError.message }, { status: 500 });
    }
    if ((activeRuns || []).length > 0) {
      return NextResponse.json({
        success: true,
        enqueued: 0,
        queued: false,
        reason: "already_running",
        runId: activeRuns[0].id,
      });
    }

    const runId = crypto.randomUUID();
    const nowIso = new Date().toISOString();
    const { error: insertError } = await supabase.from("scraper_runs").insert({
      id: runId,
      platform: "all",
      run_type: "competitor_profiles",
      source: "frontend_manual_trigger",
      posts_added: 0,
      status: "queued",
      started_at: nowIso,
      details: {
        trigger: "manual",
        cost_cap_usd: PROFILE_REFRESH_CAP_USD,
        call_est_usd: PROFILE_REFRESH_CALL_EST_USD,
      },
    });
    if (insertError) {
      return NextResponse.json({ error: `Failed to queue the refresh: ${insertError.message}` }, { status: 500 });
    }

    const wake = await wakeWorkerSafely({ source: "competitors-profiles", runId });
    return NextResponse.json({
      success: true,
      enqueued: 1,
      queued: true,
      runId,
      status: "QUEUED",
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

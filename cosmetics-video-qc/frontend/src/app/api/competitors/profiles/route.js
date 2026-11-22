import { NextResponse } from "next/server";
import { internalError } from "@/lib/apiError";
import { getServerSupabase } from "@/lib/supabaseServer";
import { wakeWorkerSafely } from "@/lib/wakeWorker";
import { PROFILE_REFRESH_CALL_EST_USD, PROFILE_REFRESH_CAP_USD } from "@/lib/profileRefresh";
import { detailsWithScope, scopeKey } from "@/lib/runScope";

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
      return internalError(activeError, { route: "competitors/profiles" });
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
    // W5: one active profile run at a time, enforced by the scope index.
    const key = scopeKey("competitor_profiles", "all", "all");
    const { error: insertError } = await supabase.from("scraper_runs").insert({
      id: runId,
      platform: "all",
      run_type: "competitor_profiles",
      source: "frontend_manual_trigger",
      posts_added: 0,
      status: "queued",
      started_at: nowIso,
      scope_key: key,
      details: detailsWithScope({
        trigger: "manual",
        cost_cap_usd: PROFILE_REFRESH_CAP_USD,
        call_est_usd: PROFILE_REFRESH_CALL_EST_USD,
      }, key),
    });
    if (insertError) {
      if (/duplicate key|23505/i.test(insertError.message || "")) {
        return NextResponse.json({
          success: true,
          enqueued: 0,
          queued: false,
          reason: "already_running",
        });
      }
      return internalError(insertError, { route: "competitors/profiles" });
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
    return internalError(err, { route: "competitors/profiles" });
  }
}

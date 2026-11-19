import { NextResponse } from "next/server";
import { internalError } from "@/lib/apiError";
import { getServerSupabase } from "@/lib/supabaseServer";
import { isUuid } from "@/lib/ids";
import { onDemandWorkerActive } from "@/lib/onDemandWorker";
import { wakeIfStaleQueue } from "@/lib/staleQueueWake";
import { createSupabaseWakeAttemptStore } from "@/lib/wakeAttemptStore";
import { hasFreshWorkerHeartbeat } from "@/lib/workerHeartbeat";

export const dynamic = "force-dynamic";
export const revalidate = 0;

export async function GET(_request, { params }) {
  try {
    const { runId } = await params;
    if (!isUuid(runId)) {
      return NextResponse.json({ error: "Invalid check run id" }, { status: 400 });
    }
    const supabase = getServerSupabase();
    const { data, error } = await supabase
      .from("competitor_check_runs")
      .select("id,started_at,finished_at,status,competitor_ids,per_competitor_results,cost_usd,error_message")
      .eq("id", runId)
      .maybeSingle();
    if (error) throw new Error(`Failed to load the check run: ${error.message}`);
    if (!data) return NextResponse.json({ error: "Check run not found" }, { status: 404 });

    await wakeIfStaleQueue({
      enabled: onDemandWorkerActive(process.env),
      status: data.status,
      queuedAt: data.started_at,
      source: "competitors-check-stale",
      id: data.id,
      attemptStore: createSupabaseWakeAttemptStore(supabase),
      isHeartbeatFresh: () => hasFreshWorkerHeartbeat(supabase),
    });

    const { data: report } = await supabase
      .from("competitor_reports")
      .select("id,status,created_at")
      .eq("check_run_id", runId)
      .order("created_at", { ascending: false })
      .limit(1);

    const reportRow = (report || [])[0] || null;
    return NextResponse.json({
      run: data,
      reportId: reportRow?.id ?? null,
      reportStatus: reportRow?.status ?? null,
    });
  } catch (error) {
    return internalError(error, { route: "competitors/check/runId" });
  }
}

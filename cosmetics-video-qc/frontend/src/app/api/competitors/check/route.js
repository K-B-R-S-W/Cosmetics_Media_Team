import { NextResponse } from "next/server";
import { internalError } from "@/lib/apiError";
import { getServerSupabase } from "@/lib/supabaseServer";
import { launchBackend } from "@/lib/backendLauncher";
import { onDemandWakeProvider } from "@/lib/onDemandWorker";
import { wakeWorkerSafely } from "@/lib/wakeWorker";
import {
  CHECK_COOLDOWN_MINUTES,
  CHECK_RUN_KIND,
  MAX_ITEMS_BEFORE_CONFIRMATION,
  checkRunBlocksCooldown,
} from "@/lib/competitorCheck";
import {
  DEFAULT_ADS_PER_COMPETITOR,
  MAX_ADS_PER_COMPETITOR,
  MIN_ADS_PER_COMPETITOR,
  isAdsPerCompetitorValid,
} from "@/lib/adsPerCompetitor";
import { attachReportsToCheckRuns } from "@/lib/checkRunProgress";

export const dynamic = "force-dynamic";
export const revalidate = 0;

export async function GET() {
  try {
    const supabase = getServerSupabase();
    const [{ data, error }, { data: competitors }] = await Promise.all([
      supabase
        .from("competitor_check_runs")
        .select("id,started_at,finished_at,status,competitor_ids,per_competitor_results,cost_usd,error_message,ads_per_competitor")
        .order("started_at", { ascending: false })
        .limit(20),
      supabase.from("competitors").select("id,name,platform,is_active").eq("is_active", true),
    ]);
    if (error) throw new Error(`Failed to load check runs: ${error.message}`);
    const rawRuns = data || [];
    const runIds = rawRuns.map((row) => row.id).filter(Boolean);
    let reportRows = [];
    if (runIds.length) {
      const { data: reports } = await supabase
        .from("competitor_reports")
        .select("id,status,created_at,check_run_id")
        .in("check_run_id", runIds)
        .order("created_at", { ascending: false });
      reportRows = reports || [];
    }
    const { runs, latestReport } = attachReportsToCheckRuns(rawRuns, reportRows);
    const options = [...new Map((competitors || []).map((row) => [row.name, row])).values()]
      .map((row) => ({ id: row.id, name: row.name }));
    return NextResponse.json({
      runs,
      reportId: runs[0]?.reportId ?? null,
      latestReport,
      competitors: options,
      cooldownMinutes: CHECK_COOLDOWN_MINUTES,
      defaultAdsPerCompetitor: DEFAULT_ADS_PER_COMPETITOR,
      maxAdsPerCompetitor: MAX_ADS_PER_COMPETITOR,
    });
  } catch (error) {
    return internalError(error, { route: "competitors/check", extra: { runs: [], competitors: [] } });
  }
}

export async function POST(request) {
  try {
    const body = await request.json().catch(() => ({}));
    const requested = Array.isArray(body.competitorIds) ? body.competitorIds.filter(Boolean) : [];
    const force = body.force === true;
    // P4.1 A2 follow-up: the limit is chosen at click time, validated here as well as
    // in the UI, and stored on the run so history shows what was used.
    const adsPerCompetitor = body.adsPerCompetitor === undefined || body.adsPerCompetitor === null
      ? DEFAULT_ADS_PER_COMPETITOR
      : body.adsPerCompetitor;
    if (!isAdsPerCompetitorValid(adsPerCompetitor)) {
      return NextResponse.json(
        {
          error: `Ads per competitor must be a whole number from ${MIN_ADS_PER_COMPETITOR} to ${MAX_ADS_PER_COMPETITOR}`,
          adsPerCompetitor: null,
        },
        { status: 400 },
      );
    }
    const supabase = getServerSupabase();

    const { data: rows, error: rowsError } = await supabase
      .from("competitors")
      .select("id,name,platform,is_active")
      .eq("is_active", true);
    if (rowsError) throw new Error(`Failed to load competitors: ${rowsError.message}`);

    const ids = requested.length
      ? requested
      : [...new Map((rows || []).map((row) => [row.name, row.id])).values()];
    if (!ids.length) {
      return NextResponse.json({ error: "No active competitor to check" }, { status: 400 });
    }
    if (ids.length * MAX_ITEMS_BEFORE_CONFIRMATION > 100 && body.confirmLargeRun !== true) {
      return NextResponse.json(
        { error: "This run is large; confirm it first", requiresConfirmation: true },
        { status: 409 },
      );
    }

    const since = new Date(Date.now() - CHECK_COOLDOWN_MINUTES * 60 * 1000).toISOString();
    if (!force) {
      const { data: recent } = await supabase
        .from("competitor_check_runs")
        .select("id,started_at,competitor_ids,status")
        .gte("started_at", since)
        .in("status", ["queued", "running", "completed"])
        .limit(20);
      const blocked = (recent || []).find((run) =>
        checkRunBlocksCooldown(run)
        && (run.competitor_ids || []).some((id) => ids.includes(id)),
      );
      if (blocked) {
        return NextResponse.json(
          {
            error: `These competitors were checked within the last ${CHECK_COOLDOWN_MINUTES} minutes`,
            cooldownMinutes: CHECK_COOLDOWN_MINUTES,
            lastRunId: blocked.id,
          },
          { status: 429 },
        );
      }
    }

    const runId = crypto.randomUUID();
    const { error: insertError } = await supabase.from("competitor_check_runs").insert({
      id: runId,
      status: "queued",
      kind: CHECK_RUN_KIND,
      requested_by: "ui",
      started_at: new Date().toISOString(),
      competitor_ids: ids,
      per_competitor_results: [],
      ads_per_competitor: adsPerCompetitor,
    });
    if (insertError) throw new Error(`Failed to queue the check: ${insertError.message}`);

    const onVercel = Boolean(process.env.VERCEL);
    const provider = onDemandWakeProvider(process.env);
    const launched = !onVercel && provider !== "fly"
      ? launchBackend("competitors.check_run", ["--run-id", runId])
      : { launched: false };
    // W3: start unconditionally; the heartbeat short-circuit is gone. Synchronous
    // here because the wake result decides the 503 and the run's final status.
    const wake = await wakeWorkerSafely({
      source: "competitors-check",
      runId,
      wakeErrorWriter: async ({ message }) => {
        await supabase
          .from("competitor_check_runs")
          .update({ error_message: `wake failed: ${message}` })
          .eq("id", runId)
          .eq("status", "queued");
      },
    });
    const wakeHealthy = Boolean(launched.launched)
      || Boolean(wake.started)
      || wake.reason === "a worker wake is already in progress";

    if (!wakeHealthy) {
      await supabase
        .from("competitor_check_runs")
        .update({
          status: "failed",
          finished_at: new Date().toISOString(),
          error_message: "worker unavailable",
        })
        .eq("id", runId)
        .eq("status", "queued");
      return NextResponse.json({
        error: "The check could not start because the worker is unavailable. Please try again in a minute.",
        runId,
        status: "failed",
        wakeFailed: true,
      }, { status: 503 });
    }

    return NextResponse.json({
      runId,
      status: "queued",
      competitorCount: ids.length,
      adsPerCompetitor,
      wake: {
        started: Boolean(wake.started),
        provider: wake.provider || null,
        reason: wake.reason || null,
      },
      ...launched,
    });
  } catch (error) {
    return internalError(error, { route: "competitors/check" });
  }
}

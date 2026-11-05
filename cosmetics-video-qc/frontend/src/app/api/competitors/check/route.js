import { NextResponse } from "next/server";
import { spawn } from "child_process";
import path from "path";
import fs from "fs";
import { getServerSupabase } from "@/lib/supabaseServer";
import { CHECK_COOLDOWN_MINUTES, MAX_ITEMS_BEFORE_CONFIRMATION } from "@/lib/competitorCheck";
import {
  DEFAULT_ADS_PER_COMPETITOR,
  MAX_ADS_PER_COMPETITOR,
  MIN_ADS_PER_COMPETITOR,
  isAdsPerCompetitorValid,
} from "@/lib/adsPerCompetitor";

export const dynamic = "force-dynamic";
export const revalidate = 0;

function backendDir() {
  const candidates = [
    path.resolve(process.cwd(), "../backend"),
    path.resolve(process.cwd(), "backend"),
  ];
  return candidates.find((candidate) => fs.existsSync(candidate)) || candidates[0];
}

/** Start the queued run in a detached backend process (never on Vercel). */
function launchBackend(runId) {
  if (process.env.VERCEL) {
    return { launched: false, reason: "The local backend is required to run a check" };
  }
  try {
    const python = process.env.BACKEND_PYTHON || "python";
    const child = spawn(python, ["-m", "competitors.check_run", "--run-id", runId], {
      cwd: backendDir(),
      detached: true,
      stdio: "ignore",
    });
    child.unref();
    return { launched: true, pid: child.pid ?? null };
  } catch (error) {
    return { launched: false, reason: error.message };
  }
}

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
    const options = [...new Map((competitors || []).map((row) => [row.name, row])).values()]
      .map((row) => ({ id: row.id, name: row.name }));
    return NextResponse.json({
      runs: data || [],
      competitors: options,
      cooldownMinutes: CHECK_COOLDOWN_MINUTES,
      defaultAdsPerCompetitor: DEFAULT_ADS_PER_COMPETITOR,
      maxAdsPerCompetitor: MAX_ADS_PER_COMPETITOR,
    });
  } catch (error) {
    return NextResponse.json({ runs: [], competitors: [], error: error.message }, { status: 500 });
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
        (run.competitor_ids || []).some((id) => ids.includes(id)),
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
      requested_by: "ui",
      competitor_ids: ids,
      per_competitor_results: [],
      ads_per_competitor: adsPerCompetitor,
    });
    if (insertError) throw new Error(`Failed to queue the check: ${insertError.message}`);

    const launched = launchBackend(runId);
    return NextResponse.json({
      runId,
      status: "queued",
      competitorCount: ids.length,
      adsPerCompetitor,
      ...launched,
    });
  } catch (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
}

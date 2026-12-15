import { NextResponse } from "next/server";
import { internalError } from "@/lib/apiError";
import { getServerSupabase } from "@/lib/supabaseServer";
import { isCronAuthorized } from "@/lib/competitorSchedule";
import { checkCompany } from "@/lib/companyGuard";
import { buildCheckpointJobSpecs, MAX_ATTEMPTS } from "@/lib/checkpointPolicy";
import { HEARTBEAT_STALE_MS, heartbeatTimestampMs } from "@/lib/healthContract";
import { wakeWorkerSafely } from "@/lib/wakeWorker";

export const dynamic = "force-dynamic";
export const revalidate = 0;

export const CHECKPOINT_CRON_SETTINGS_KEY = "__system_prediction_checkpoint_cron";

function isJobClaimableAt(job, nowMs) {
  if (!job) return false;
  const attempts = Number(job.attempts || 0);
  const graceMs = Date.parse(job.grace_ends_at || "");

  if (job.status === "running") {
    const lockedMs = job.locked_until ? Date.parse(job.locked_until) : NaN;
    return (
      Number.isFinite(lockedMs)
      && lockedMs <= nowMs
      && !job.catch_up
      && attempts < MAX_ATTEMPTS
      && Number.isFinite(graceMs)
      && nowMs <= graceMs
    );
  }

  if (job.status !== "pending" && job.status !== "retry") return false;
  const dueMs = Date.parse(job.due_at || "");
  const lateMs = Date.parse(job.late_ends_at || "");
  const nextMs = job.next_attempt_at ? Date.parse(job.next_attempt_at) : NaN;

  if (!Number.isFinite(dueMs) || nowMs < dueMs) return false;
  if (Number.isFinite(nextMs) && nowMs < nextMs) return false;
  if (Number.isFinite(graceMs) && nowMs <= graceMs) {
    return attempts < MAX_ATTEMPTS;
  }
  if (job.status === "pending" && attempts === 0 && Number.isFinite(lateMs) && nowMs < lateMs) {
    return true;
  }
  return false;
}

async function handleCronTick(request) {
  const secret = process.env.PREDICTION_CHECKPOINT_CRON_SECRET;
  if (!isCronAuthorized(request.headers.get("authorization"), secret)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    const supabase = getServerSupabase();
    const company = await checkCompany(supabase);
    if (!company.ok) {
      return NextResponse.json({ error: "Company mismatch" }, { status: 503 });
    }
    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();

    const { data: sweepRows, error: sweepErr } = await supabase.rpc(
      "sweep_prediction_checkpoint_jobs",
      { p_now: nowIso }
    );
    if (sweepErr) {
      return internalError(sweepErr, { route: "cron/prediction-checkpoints" });
    }
    const sweep = Array.isArray(sweepRows) ? sweepRows[0] : sweepRows || {};

    let seededRuns = 0;
    const { data: linkedRuns } = await supabase
      .from("prediction_runs")
      .select("id, platform, published_at, link_generation")
      .eq("run_type", "automated_post_qc")
      .eq("is_test", false)
      .not("published_post_url", "is", null)
      .not("published_at", "is", null)
      .gt("link_generation", 0)
      .limit(100);

    if (linkedRuns && linkedRuns.length > 0) {
      const runIds = linkedRuns.map((r) => r.id);
      const { data: existingJobs } = await supabase
        .from("prediction_checkpoint_jobs")
        .select("prediction_run_id, link_generation")
        .in("prediction_run_id", runIds);
      const seededKeys = new Set(
        (existingJobs || []).map((j) => `${j.prediction_run_id}:${Number(j.link_generation || 0)}`)
      );

      for (const run of linkedRuns) {
        const key = `${run.id}:${Number(run.link_generation || 0)}`;
        if (seededKeys.has(key)) continue;
        try {
          const specs = buildCheckpointJobSpecs(run.published_at, run.platform);
          const { error: seedErr } = await supabase.rpc("seed_prediction_checkpoint_jobs", {
            p_prediction_run_id: run.id,
            p_jobs: specs,
          });
          if (!seedErr) seededRuns += 1;
        } catch (_) {}
      }
    }

    const { data: dueJobs, error: dueErr } = await supabase
      .from("prediction_checkpoint_jobs")
      .select("id, status, attempts, catch_up, locked_until, due_at, grace_ends_at, late_ends_at, next_attempt_at")
      .in("status", ["pending", "retry", "running"])
      .lte("due_at", nowIso)
      .limit(50);

    if (dueErr) {
      return internalError(dueErr, { route: "cron/prediction-checkpoints" });
    }

    const claimableJobs = (dueJobs || []).filter((j) => isJobClaimableAt(j, nowMs));
    const claimableCount = claimableJobs.length;

    let heartbeatFresh = false;
    let wakeAttempted = false;
    let wakeResult = null;

    if (claimableCount > 0) {
      const { data: hbRow } = await supabase
        .from("settings")
        .select("key, value, updated_at")
        .eq("key", "__system_worker_heartbeat")
        .maybeSingle();

      const hbMs = heartbeatTimestampMs(hbRow);
      heartbeatFresh = Number.isFinite(hbMs) && nowMs - hbMs >= 0 && nowMs - hbMs <= HEARTBEAT_STALE_MS;

      if (!heartbeatFresh) {
        wakeAttempted = true;
        wakeResult = await wakeWorkerSafely({
          source: "prediction-checkpoints",
          runId: claimableJobs[0]?.id || null,
        });
      }
    }

    try {
      let existingValue = {};
      try {
        const { data: existingRow, error: readErr } = await supabase
          .from("settings")
          .select("value")
          .eq("key", CHECKPOINT_CRON_SETTINGS_KEY)
          .maybeSingle();
        if (
          !readErr
          && existingRow?.value
          && typeof existingRow.value === "object"
          && !Array.isArray(existingRow.value)
        ) {
          existingValue = existingRow.value;
        }
      } catch {
        existingValue = {};
      }

      const { error: writeErr } = await supabase.from("settings").upsert(
        {
          key: CHECKPOINT_CRON_SETTINGS_KEY,
          value: {
            ...existingValue,
            last_tick_at: nowIso,
            last_claimable_count: claimableCount,
            seeded_runs: seededRuns,
            last_wake_attempted: wakeAttempted,
            last_wake_ok: wakeAttempted ? Boolean(wakeResult?.started) : null,
            last_wake_reason: wakeAttempted ? (wakeResult?.reason || null) : null,
          },
          updated_at: nowIso,
        },
        { onConflict: "key" }
      );
      if (writeErr) {
        console.error("prediction-checkpoints settings write failed", writeErr.message);
      }
    } catch (err) {
      console.error("prediction-checkpoints settings write failed", err.message);
    }

    return NextResponse.json({
      success: true,
      swept: sweep,
      seededRuns,
      claimableCount,
      heartbeatFresh,
      wakeAttempted,
      wake: wakeAttempted
        ? {
            started: Boolean(wakeResult?.started),
            provider: wakeResult?.provider || null,
            reason: wakeResult?.reason || null,
          }
        : null,
    });
  } catch (err) {
    return internalError(err, { route: "cron/prediction-checkpoints" });
  }
}

export async function GET(request) {
  return handleCronTick(request);
}

export async function POST(request) {
  return handleCronTick(request);
}

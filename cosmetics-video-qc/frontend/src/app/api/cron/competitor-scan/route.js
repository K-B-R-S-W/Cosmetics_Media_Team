import { NextResponse } from "next/server";
import { internalError } from "@/lib/apiError";
import { getServerSupabase } from "@/lib/supabaseServer";
import { isCronAuthorized } from "@/lib/competitorSchedule";
import { checkCompany } from "@/lib/companyGuard";
import { readCompetitorSchedule } from "@/lib/competitorScheduleServer";
import { enqueueDueRuns } from "@/lib/competitorCron";
import { enqueueDueProductIntel } from "@/lib/productIntelCron";
import { wakeWorkerSafely } from "@/lib/wakeWorker";
import { runYoutubeSubscriberSnapshots } from "@/lib/youtubeSubscribers";
import { enqueueMonthlyReport } from "@/lib/socialReportCron";

export const dynamic = "force-dynamic";
export const revalidate = 0;

/**
 * V5 H4 — the single daily Vercel cron entry.
 *
 * Authentication is only `Authorization: Bearer $CRON_SECRET`; Vercel adds that
 * header automatically. Organic/ads and profiles are independent slots, so one tick
 * can enqueue both; each is skipped if a matching run is already queued/running.
 */
export async function GET(request) {
  const secret = process.env.CRON_SECRET;
  if (!isCronAuthorized(request.headers.get("authorization"), secret)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    const supabase = getServerSupabase();
    const company = await checkCompany(supabase);
    if (!company.ok) {
      return NextResponse.json({ error: "Company mismatch" }, { status: 503 });
    }
    // Daily YouTube subscriber reading through the YouTube Data API. Runs every day,
    // independent of the weekly schedule, never wakes Fly and never throws.
    const youtubeSubscribers = await runYoutubeSubscriberSnapshots({ supabase });
    // On the 1st only: queue last month's Social Report. Never throws, never blocks the scan.
    const socialReport = await enqueueMonthlyReport({
      supabase,
      wake: ({ reportId }) => wakeWorkerSafely({ source: "social-report-monthly", runId: reportId }),
    });
    const loaded = await readCompetitorSchedule(supabase);
    if (loaded.error) {
      return internalError(new Error(loaded.error), { route: "cron/competitor-scan" });
    }

    const now = Date.now();
    let wakeResult = null;
    const result = await enqueueDueRuns({
      supabase,
      value: loaded.value,
      now,
      wake: async ({ runId }) => {
        wakeResult = await wakeWorkerSafely({ source: "competitor-schedule", runId });
      },
    });

    // The Product Intel slot is independent of the competitor runs. Best effort: a failure
    // here is reported, never thrown, so it cannot block the competitor scan.
    const productIntel = await enqueueDueProductIntel({ supabase, value: result.value || loaded.value, now })
      .catch((err) => {
        console.error("[cron/competitor-scan] product intel enqueue failed:", err);
        return { enqueued: 0, reason: "error" };
      });

    if (!result.enqueued) {
      return NextResponse.json({
        success: true,
        productIntel,
        youtubeSubscribers,
        socialReport,
        enqueued: 0,
        reason: result.reason,
        skipped: result.skipped,
        activeRunId: result.skipped[0]?.runId || null,
        activeRunType: result.skipped[0]?.runType || null,
      });
    }

    const first = result.runs[0];
    return NextResponse.json({
      success: true,
      productIntel,
      youtubeSubscribers,
      socialReport,
      enqueued: result.enqueued,
      runs: result.runs,
      runId: first.runId,
      runType: first.runType,
      includePosts: first.includePosts,
      skipped: result.skipped,
      wake: {
        started: Boolean(wakeResult?.started),
        provider: wakeResult?.provider || null,
        reason: wakeResult?.reason || null,
      },
    });
  } catch (err) {
    return internalError(err, { route: "cron/competitor-scan" });
  }
}

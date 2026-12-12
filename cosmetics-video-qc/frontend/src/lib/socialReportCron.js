import { REPORT_STATUS, cronReportMonth } from "./socialReports.js";

/**
 * Monthly auto-build, called from the daily cron. On the 1st (Sri Lanka time) it queues
 * last month's report unless one is already queued, running or completed. Never throws:
 * a report problem must not break the competitor scan that shares this cron.
 */
export async function enqueueMonthlyReport({ supabase, now = Date.now(), wake } = {}) {
  const month = cronReportMonth(now);
  if (!month) return { enqueued: false, reason: "not the first of the month" };
  try {
    const { data: existing, error } = await supabase
      .from("social_reports")
      .select("id,status")
      .eq("month", month)
      .in("status", [REPORT_STATUS.QUEUED, REPORT_STATUS.RUNNING, REPORT_STATUS.COMPLETED])
      .limit(1);
    if (error) return { enqueued: false, month, reason: "reports table unavailable" };
    if (existing?.length) return { enqueued: false, month, reason: `already ${existing[0].status}` };

    const reportId = crypto.randomUUID();
    const { error: insertError } = await supabase.from("social_reports").insert({
      id: reportId,
      month,
      status: REPORT_STATUS.QUEUED,
      requested_by: "cron",
    });
    if (insertError) return { enqueued: false, month, reason: "could not queue" };
    let woke = null;
    if (typeof wake === "function") woke = await wake({ reportId });
    return { enqueued: true, month, reportId, wake: woke };
  } catch (error) {
    console.warn("monthly social report enqueue failed:", error instanceof Error ? error.message : error);
    return { enqueued: false, month, reason: "error" };
  }
}

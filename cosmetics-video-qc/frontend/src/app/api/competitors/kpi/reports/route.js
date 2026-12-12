import { NextResponse } from "next/server";
import { internalError } from "@/lib/apiError";
import { getServerSupabase } from "@/lib/supabaseServer";
import { wakeWorkerSafely } from "@/lib/wakeWorker";
import {
  REPORT_STATUS,
  isActiveReport,
  isRequestableMonth,
  isValidReportMonth,
  toReportView,
} from "@/lib/socialReports";

export const dynamic = "force-dynamic";
export const revalidate = 0;

const COLUMNS = "id,month,status,requested_by,pdf_key,narrative_status,error_message,created_at,finished_at";

// Before migration 067 is applied the table does not exist: say so plainly, do not 500.
function tableMissing(error) {
  const text = `${error?.code || ""} ${error?.message || ""}`;
  return /42P01|PGRST205|does not exist|schema cache/i.test(text);
}

export async function GET() {
  try {
    const supabase = getServerSupabase();
    const { data, error } = await supabase
      .from("social_reports")
      .select(COLUMNS)
      .order("created_at", { ascending: false })
      .limit(60);
    if (error) {
      if (tableMissing(error)) return NextResponse.json({ reports: [], unavailable: true });
      throw new Error(`Failed to load social reports: ${error.message}`);
    }
    return NextResponse.json({ reports: (data || []).map(toReportView), unavailable: false });
  } catch (error) {
    return internalError(error, { route: "competitors/kpi/reports", extra: { reports: [] } });
  }
}

export async function POST(request) {
  try {
    const body = await request.json().catch(() => ({}));
    const month = body?.month;
    if (!isValidReportMonth(month)) {
      return NextResponse.json({ error: "Choose a month like 2026-11" }, { status: 400 });
    }
    if (!isRequestableMonth(month)) {
      return NextResponse.json({ error: "A report cannot be built for a month that has not started" }, { status: 400 });
    }
    const supabase = getServerSupabase();

    // One build at a time per month: a click while one is queued or running returns it.
    const { data: existing, error: existingError } = await supabase
      .from("social_reports")
      .select(COLUMNS)
      .eq("month", month)
      .in("status", [REPORT_STATUS.QUEUED, REPORT_STATUS.RUNNING])
      .order("created_at", { ascending: false })
      .limit(1);
    if (existingError) {
      if (tableMissing(existingError)) {
        return NextResponse.json({ error: "Reports are not set up yet. Apply migration 067 first.", unavailable: true }, { status: 503 });
      }
      throw new Error(`Failed to check existing reports: ${existingError.message}`);
    }
    if (existing?.length && isActiveReport(existing[0])) {
      return NextResponse.json({ report: toReportView(existing[0]), alreadyActive: true });
    }

    const reportId = crypto.randomUUID();
    const { error: insertError } = await supabase.from("social_reports").insert({
      id: reportId,
      month,
      status: REPORT_STATUS.QUEUED,
      requested_by: "ui",
    });
    if (insertError) throw new Error(`Failed to queue the report: ${insertError.message}`);

    const wake = await wakeWorkerSafely({
      source: "social-report",
      runId: reportId,
      wakeErrorWriter: async ({ message }) => {
        await supabase
          .from("social_reports")
          .update({ error_message: `wake failed: ${message}` })
          .eq("id", reportId)
          .eq("status", REPORT_STATUS.QUEUED);
      },
    });
    const wakeHealthy = Boolean(wake.started) || wake.reason === "a worker wake is already in progress";
    if (!wakeHealthy) {
      await supabase
        .from("social_reports")
        .update({ status: REPORT_STATUS.FAILED, finished_at: new Date().toISOString(), error_message: "worker unavailable" })
        .eq("id", reportId)
        .eq("status", REPORT_STATUS.QUEUED);
      return NextResponse.json(
        { error: "The report could not start because the worker is unavailable. Please try again in a minute.", reportId, wakeFailed: true },
        { status: 503 },
      );
    }

    const { data: created } = await supabase.from("social_reports").select(COLUMNS).eq("id", reportId).maybeSingle();
    return NextResponse.json({
      report: created ? toReportView(created) : { id: reportId, month, status: REPORT_STATUS.QUEUED },
      wake: { started: Boolean(wake.started), provider: wake.provider || null },
    });
  } catch (error) {
    return internalError(error, { route: "competitors/kpi/reports" });
  }
}

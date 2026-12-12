import { NextResponse } from "next/server";
import { getServerSupabase } from "@/lib/supabaseServer";
import { isUuid } from "@/lib/ids";
import { buildStoredPdfExportTarget } from "@/lib/reportExport";
import { socialReportDownloadName } from "@/lib/socialReports";

export const dynamic = "force-dynamic";
export const revalidate = 0;

export async function GET(_request, { params }) {
  const { reportId } = await params;
  if (!isUuid(reportId)) {
    return NextResponse.json({ error: "Invalid report id" }, { status: 400 });
  }
  const result = await buildStoredPdfExportTarget({
    id: reportId,
    idField: "reportId",
    missingIdError: "Invalid report id",
    loadReportRow: async (id) => {
      const supabase = getServerSupabase();
      const { data, error } = await supabase
        .from("social_reports")
        .select("id,month,status,pdf_key")
        .eq("id", id)
        .maybeSingle();
      if (error) throw new Error(`social report pdf lookup failed (${error.code || "unknown"})`);
      return data || null;
    },
    downloadNameFor: (row) => socialReportDownloadName(row?.month),
    notGeneratedError: "This report has no PDF yet",
    routeLabel: "competitors/kpi/reports/[reportId]/pdf",
  });
  return NextResponse.json(result.body, { status: result.status, headers: { "Cache-Control": "no-store" } });
}

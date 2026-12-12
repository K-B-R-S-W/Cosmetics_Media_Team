import { NextResponse } from "next/server";
import { internalError } from "@/lib/apiError";
import { getServerSupabase } from "@/lib/supabaseServer";
import { isUuid } from "@/lib/ids";
import { isStorageConfigured, readObjectBytes } from "@/lib/s3Server";
import { REPORT_STATUS, socialReportDownloadName } from "@/lib/socialReports";

export const dynamic = "force-dynamic";
export const revalidate = 0;

const KEY_PREFIX = "social-reports/";

/**
 * The report PDF as a same-origin attachment. The signed storage URL is another domain and
 * serves the file inline, so the browser ignores the download attribute and nothing visibly
 * happens. Streaming it from here makes the download reliable and lets the page show an error.
 */
export async function GET(_request, { params }) {
  const { reportId } = await params;
  if (!isUuid(reportId)) return NextResponse.json({ error: "Invalid report id" }, { status: 400 });
  if (!isStorageConfigured()) return NextResponse.json({ error: "Object storage is not configured" }, { status: 503 });
  try {
    const supabase = getServerSupabase();
    const { data: row, error } = await supabase
      .from("social_reports")
      .select("id,month,status,pdf_key")
      .eq("id", reportId)
      .maybeSingle();
    if (error) throw new Error(`social report lookup failed (${error.code || "unknown"})`);
    if (!row) return NextResponse.json({ error: "Report not found" }, { status: 404 });
    const key = typeof row.pdf_key === "string" ? row.pdf_key.trim() : "";
    if (row.status !== REPORT_STATUS.COMPLETED || !key.startsWith(KEY_PREFIX) || key.includes("..")) {
      return NextResponse.json({ error: "This report has no PDF yet" }, { status: 409 });
    }
    const bytes = await readObjectBytes(key);
    if (!bytes) {
      return NextResponse.json({ error: "This PDF has expired and is no longer stored. Generate the report again." }, { status: 409 });
    }
    return new NextResponse(bytes, {
      status: 200,
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": `attachment; filename="${socialReportDownloadName(row.month)}"`,
        "Content-Length": String(bytes.length),
        "Cache-Control": "no-store",
      },
    });
  } catch (err) {
    return internalError(err, { route: "competitors/kpi/reports/[reportId]/file" });
  }
}

import { NextResponse } from "next/server";
import { internalError } from "@/lib/apiError";
import { getServerSupabase } from "@/lib/supabaseServer";
import { isUuid } from "@/lib/ids";
import {
  COMPETITOR_PDF_UNAVAILABLE_TEXT,
  competitorReportPdfAvailable,
} from "@/lib/competitorReportPdf";

export const dynamic = "force-dynamic";
export const revalidate = 0;

export async function GET(_request, { params }) {
  try {
    const { reportId } = await params;
    if (!isUuid(reportId)) {
      return NextResponse.json({ error: "Invalid report id" }, { status: 400 });
    }
    const supabase = getServerSupabase();
    const { data, error } = await supabase
      .from("competitor_reports")
      .select("id,created_at,status,model,facts_json,verdict_json,facts_hash,check_run_id,pdf_key")
      .eq("id", reportId)
      .maybeSingle();
    // RUN 11 / F-03 pattern: the PostgREST text stays server-side.
    if (error) throw new Error(`competitor report lookup failed (${error.code || "unknown"})`);
    if (!data) return NextResponse.json({ error: "Report not found" }, { status: 404 });

    // RUN 11 / F-09: the UI must know whether this deployment can render a PDF at all.
    const pdfAvailable = competitorReportPdfAvailable();
    return NextResponse.json({
      id: data.id,
      createdAt: data.created_at,
      status: data.status,
      model: data.model,
      factsHash: data.facts_hash,
      checkRunId: data.check_run_id,
      hasPdf: Boolean(data.pdf_key),
      pdfAvailable,
      pdfUnavailableReason: pdfAvailable ? null : COMPETITOR_PDF_UNAVAILABLE_TEXT,
      facts: data.facts_json,
      verdict: data.verdict_json,
    });
  } catch (error) {
    return internalError(error, { route: "competitors/reports/reportId" });
  }
}
